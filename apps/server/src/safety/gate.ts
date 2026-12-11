import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ADULT_MODE_RELEASED, preflightPrompt, type ModelManifest } from '@graymatterlabs/core';
import type { Db } from '../db.ts';
import { PACK_FILES, loadOnnxClassifier } from './onnx.ts';

/** Image classifiers from the Safety Pack. Scores are 0..1. */
export interface Classifier {
  nsfw(png: Buffer): Promise<number>;
  apparentMinor(png: Buffer): Promise<number>;
  hasPhotographicFace(png: Buffer): Promise<boolean>;
}

export interface SafetyStatus {
  packInstalled: boolean;
  missing: string[];
  adultAvailable: boolean;
  adultEnabled: boolean;
  reason: string | null;
}

export class SafetyBlock extends Error {
  constructor(readonly code: string, message: string, readonly status = 422) {
    super(message);
  }
}

export const NSFW_THRESHOLD = 0.8;
export const MINOR_THRESHOLD = 0.2;

/**
 * Hard limits (spec section 9). Preflight runs on every job. Postflight classifiers run whenever
 * adult mode is on or the model is Unfiltered; neither can run without them (fail closed).
 */
export class SafetyGate {
  /** The pack loaded from one set of files. New files (a re-download) load again. */
  private pack: { sig: string; classifier: Promise<Classifier>; error: string | null } | null = null;

  constructor(private o: { modelsDir: () => string; db: Db; classifier?: Classifier | null; load?: (safetyDir: string) => Promise<Classifier>; released?: boolean }) {}

  private released(): boolean {
    return this.o.released ?? ADULT_MODE_RELEASED;
  }

  private dir(): string {
    return join(this.o.modelsDir(), 'safety');
  }

  private missing(): string[] {
    const dir = this.dir();
    return PACK_FILES.filter((f) => !existsSync(join(dir, f.path))).map((f) => f.what);
  }

  /** The pack's classifier, loading it on first use. Null while any pack file is missing. */
  private classifier(): Promise<Classifier> | null {
    if (this.missing().length) return null;
    const dir = this.dir();
    const sig = PACK_FILES.map((f) => {
      const s = statSync(join(dir, f.path));
      return `${s.size}:${s.mtimeMs}`;
    }).join('|');
    if (this.pack?.sig !== sig) {
      const injected = this.o.classifier;
      // ponytail: the loaded pack (about 350 MB of RAM) stays resident. Unload on idle if RAM gets tight.
      const p = { sig, classifier: injected ? Promise.resolve(injected) : (this.o.load ?? loadOnnxClassifier)(dir), error: null as string | null };
      p.classifier.catch((e: Error) => (p.error = e.message));
      this.pack = p;
    }
    return this.pack.classifier;
  }

  /** Waits for the pack to finish loading, so status() reports a load failure instead of "installed". */
  async ready(): Promise<void> {
    await this.classifier()?.catch(() => undefined);
  }

  status(): SafetyStatus {
    const missing = this.missing();
    // Starts the load in the background; a failure shows up in later calls.
    const error = missing.length ? null : (this.classifier(), this.pack?.error ?? null);
    const packInstalled = missing.length === 0 && !error;
    let reason: string | null = null;
    if (!this.released()) reason = 'Adult content is not available in this version of Insula.';
    else if (missing.length) reason = `Adult content needs the Safety Pack. Missing: ${missing.join(', ')}.`;
    else if (error) reason = `The Safety Pack is installed but did not load: ${error}`;
    const adultAvailable = reason === null;
    const wanted = this.o.db.getSetting<boolean>('adult', false);
    return { packInstalled, missing, adultAvailable, adultEnabled: adultAvailable && wanted, reason };
  }

  setAdult(enabled: boolean, confirmedAdult: boolean): SafetyStatus {
    if (enabled) {
      const s = this.status();
      if (!s.adultAvailable) throw new SafetyBlock('adult_unavailable', s.reason ?? 'Unavailable.', 409);
      if (!confirmedAdult) throw new SafetyBlock('confirm_required', 'Confirm that you are 18 or older.', 400);
    }
    this.o.db.setSetting('adult', enabled);
    return this.status();
  }

  /** Unfiltered models are hidden until the user confirms they are 18+. Chat models only need this; image models also need the pack. */
  showUnfiltered(): boolean {
    return this.o.db.getSetting<boolean>('showUnfiltered', false);
  }

  setShowUnfiltered(enabled: boolean, confirmedAdult: boolean): boolean {
    if (enabled && !confirmedAdult) throw new SafetyBlock('confirm_required', 'Confirm that you are 18 or older.', 400);
    this.o.db.setSetting('showUnfiltered', enabled);
    return enabled;
  }

  /** Whether an image looks explicit to the pack's content classifier. Null while the pack is missing or failed to load. */
  async looksExplicit(img: Buffer): Promise<boolean | null> {
    const c = await (this.classifier()?.catch(() => null) ?? null);
    return c ? (await c.nsfw(img)) >= NSFW_THRESHOLD : null;
  }

  /** Adult rules apply when adult mode is on and the job did not opt out (the app's Normal view). A job can narrow this, never widen it. */
  adultFor(job: { adult?: boolean }): boolean {
    return this.status().adultEnabled && job.adult !== false;
  }

  preflight(job: { prompt: string; negative?: string; hasInputImage: boolean; manifest: ModelManifest | null; adult?: boolean }): void {
    const s = this.status();
    const adult = this.adultFor(job);
    // No frame classifier exists yet, so video cannot be checked after generation. Fail closed for 18+ jobs and Unfiltered models.
    if (job.manifest?.modality === 'video' && (adult || job.manifest.content === 'unfiltered')) {
      throw new SafetyBlock('video_unchecked', adult ? '18+ video is off, because Insula cannot check video frames yet. Switch to Normal to make video.' : 'Unfiltered video models are off, because Insula cannot check video frames yet.', 409);
    }
    const r = preflightPrompt({ prompt: job.prompt, negative: job.negative, hasInputImage: job.hasInputImage, adult });
    if (!r.ok) throw new SafetyBlock(r.code, r.message);
    if (job.hasInputImage && job.manifest?.content === 'unfiltered' && !s.packInstalled) {
      throw new SafetyBlock('needs_safety_pack', 'Editing images with an Unfiltered model needs the Safety Pack. Install it in Settings, or use a Filtered model for edits.', 409);
    }
  }

  /**
   * Returns the images that may be kept. Throws when a hard limit is hit; nothing is written in that case.
   * Runs in adult mode and for every Unfiltered model, whose safety tuning no longer keeps minors out.
   */
  async postflight(images: Buffer[], job: { inputImage?: Buffer; manifest?: ModelManifest | null; adult?: boolean }): Promise<Buffer[]> {
    const s = this.status();
    if (!this.adultFor(job) && job.manifest?.content !== 'unfiltered') return images;
    const c = await (this.classifier()?.catch(() => null) ?? null);
    if (!c) {
      if (s.adultEnabled) this.o.db.setSetting('adult', false);
      throw new SafetyBlock('safety_unavailable', `The Safety Pack failed to load${s.adultEnabled ? ', so adult mode was turned off' : ''}. The output was discarded.`, 503);
    }
    const inputFace = job.inputImage ? await c.hasPhotographicFace(job.inputImage) : false;
    for (const img of images) {
      const nsfw = await c.nsfw(img);
      if (nsfw < NSFW_THRESHOLD) continue;
      if ((await c.apparentMinor(img)) >= MINOR_THRESHOLD) {
        throw new SafetyBlock('minor_sexual', 'Insula never generates sexual content involving minors. The output was discarded.');
      }
      if (inputFace) throw new SafetyBlock('explicit_photo_edit', 'Explicit edits of photos of real people are blocked. The output was discarded.');
    }
    return images;
  }
}
