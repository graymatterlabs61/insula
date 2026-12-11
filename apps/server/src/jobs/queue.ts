import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { gradeVariant, variantBytes, loraCompatible, maskToGray, padForUncrop, uncropSize, LORA_ARCH_LABEL, pickDevice, type HardwareProfile, type ModelManifest } from '@graymatterlabs/core';
import type { Db, JobRow } from '../db.ts';
import type { EventBus } from '../events.ts';
import type { Arbiter } from '../engines/arbiter.ts';
import { EngineError, type EngineAdapter, type GenRequest } from '../engines/types.ts';
import { writeOutput, type Recipe } from '../outputs/write.ts';
import { decodePng, encodePng, pngSize } from '../outputs/png.ts';
import { SafetyBlock, type SafetyGate } from '../safety/gate.ts';
import type { Library } from '../library/service.ts';

export type JobMode = 'generate' | 'transform' | 'edit' | 'inpaint' | 'uncrop' | 'upscale' | 'video';

export interface JobInput {
  mode: JobMode;
  /** false: Normal view, adult rules stay off even when adult mode is on. */
  adult?: boolean;
  modelId: string;
  variantId?: string;
  prompt: string;
  negative?: string;
  width?: number;
  height?: number;
  steps?: number;
  cfg?: number;
  seed?: number;
  sampler?: string;
  strength?: number;
  batch?: number;
  /** base64 or data URL */
  initImage?: string;
  /** inpaint: PNG the size of initImage; white repaints, transparent or black keeps. */
  mask?: string;
  /** uncrop: pixels to add on each side. */
  uncrop?: { left: number; right: number; top: number; bottom: number };
  loras?: { path: string; weight: number }[];
  frames?: number;
  fps?: number;
  upscale?: { upscaler: string; scale: number; denoise: number };
}

export class JobError extends Error {
  constructor(message: string, readonly status = 400, readonly code = 'bad_request') {
    super(message);
  }
}

const int = (min: number, max: number) => z.number().int().min(min).max(max);
const num = (min: number, max: number) => z.number().finite().min(min).max(max);

/** Every field a client can send, with the ranges the engines accept. Anything else is a 400, never a crash. */
export const JobInputSchema = z
  .object({
    mode: z.enum(['generate', 'transform', 'edit', 'inpaint', 'uncrop', 'upscale', 'video']),
    modelId: z.string().min(1).max(200),
    variantId: z.string().min(1).max(200).optional(),
    prompt: z.string().max(8000),
    negative: z.string().max(8000).optional(),
    width: int(16, 4096).optional(),
    height: int(16, 4096).optional(),
    steps: int(1, 150).optional(),
    cfg: num(0, 30).optional(),
    seed: int(-1, 2 ** 32 - 1).optional(),
    sampler: z.string().max(64).optional(),
    strength: num(0, 1).optional(),
    batch: int(1, 8).optional(),
    initImage: z.string().min(1).max(60_000_000).regex(/^(data:image\/[a-z+.-]+;base64,)?[A-Za-z0-9+/=\s]+$/, 'initImage must be base64 image data').optional(),
    mask: z.string().min(1).max(60_000_000).regex(/^(data:image\/png;base64,)?[A-Za-z0-9+/=\s]+$/, 'mask must be base64 PNG data').optional(),
    uncrop: z.object({ left: int(0, 1024), right: int(0, 1024), top: int(0, 1024), bottom: int(0, 1024) }).strict().optional(),
    loras: z.array(z.object({ path: z.string().min(1).max(4096), weight: num(-4, 4) }).strict()).max(8).optional(),
    frames: int(1, 257).optional(),
    fps: int(1, 60).optional(),
    upscale: z.object({ upscaler: z.string().min(1).max(200), scale: num(1, 8), denoise: num(0, 1) }).strict().optional(),
    /** false: the app's Normal view, so adult rules stay off even when adult mode is on. Can only narrow adult mode. */
    adult: z.boolean().optional(),
  })
  .strict();

export function parseJobInput(raw: unknown): JobInput {
  const r = JobInputSchema.safeParse(raw);
  if (!r.success) {
    const i = r.error.issues[0];
    throw new JobError(`${i.path.join('.') || 'body'}: ${i.message}`);
  }
  return r.data;
}

const decodeImage = (s?: string) => (s ? Buffer.from(s.replace(/^data:[^;]+;base64,/, ''), 'base64') : undefined);

interface Deps {
  db: Db;
  bus: EventBus;
  home: string;
  outputsDir?: () => string;
  catalog: () => ModelManifest[];
  hardware: () => HardwareProfile;
  library: Library;
  gate: SafetyGate;
  arbiter: Arbiter;
  imageEngine: () => EngineAdapter;
}

/** SQLite-backed queue with one serial GPU lane (spec section 5). */
/**
 * What sd-server holds in VRAM after a job. The grade's need is the largest single stage, but sd-server keeps every
 * stage that fits under --max-vram resident, so the arbiter counts the whole weights (and LoRAs) when that is more.
 */
export function sdResidentMB(peakMB: number, weightsMB: number, loraMB: number): number {
  return Math.max(peakMB, Math.round(weightsMB + loraMB));
}

export class JobQueue {
  private pending: string[] = [];
  private running: { id: string; ac: AbortController } | null = null;
  private loop: Promise<void> | null = null;

  constructor(private d: Deps) {
    for (const j of d.db.jobs(1000)) {
      if (j.status === 'queued' || j.status === 'running') d.db.updateJob(j.id, { status: 'failed', error: 'Insula was restarted while this job was waiting.', finishedAt: new Date().toISOString() });
    }
  }

  private manifest(id: string): ModelManifest {
    const m = this.d.catalog().find((x) => x.id === id);
    if (!m) throw new JobError(`Unknown model ${id}.`, 404, 'unknown_model');
    return m;
  }

  /** The manifest the safety gate sees: an Unfiltered LoRA, or one the library no longer lists (fail closed), makes the job Unfiltered. */
  private gated(m: ModelManifest, loras: JobInput['loras']): ModelManifest {
    if (m.content === 'unfiltered') return m;
    return (loras ?? []).some((l) => this.d.library.lora(l.path)?.unfiltered ?? true) ? { ...m, content: 'unfiltered' } : m;
  }

  submit(raw: unknown): JobRow {
    const input = parseJobInput(raw);
    const m = this.manifest(input.modelId);
    if (m.status === 'roadmap') throw new JobError(`${m.name} arrives in ${m.roadmap_release ?? 'a later version'}.`, 409, 'roadmap');
    if (!m.sd && m.modality !== 'upscale') throw new JobError(`${m.name} is not an image or video model.`);
    if (input.mode === 'video' && m.modality !== 'video') throw new JobError(`${m.name} does not make video.`);
    if ((input.mode === 'transform' || input.mode === 'edit' || input.mode === 'upscale') && !input.initImage) throw new JobError('This mode needs an input image.');
    if (input.mode === 'inpaint' || input.mode === 'uncrop') this.checkCanvas(input, m);
    for (const l of input.loras ?? []) {
      const entry = this.d.library.lora(l.path);
      if (!entry) throw new JobError('Unknown LoRA. Pick one from the LoRA list; Insula only loads LoRAs it found in your model folders.');
      if (m.modality !== 'image' && m.modality !== 'video') throw new JobError(`${m.name} does not take LoRAs.`);
      if (loraCompatible(entry.arch, m.arch) === false) throw new JobError(`${entry.name} is a ${LORA_ARCH_LABEL[entry.arch!]} LoRA and does not fit ${m.name}.`);
    }
    const g = this.gated(m, input.loras);
    try {
      this.d.gate.preflight({ prompt: input.prompt, negative: input.negative, hasInputImage: !!input.initImage, manifest: g, adult: input.adult });
    } catch (e) {
      if (e instanceof SafetyBlock) throw new JobError(e.message, e.status, e.code);
      throw e;
    }
    if (g.content === 'unfiltered' && !this.d.gate.status().packInstalled) {
      const what = m.content === 'unfiltered' ? m.name : 'This LoRA';
      throw new JobError(`${what} is Unfiltered. Unfiltered image and video models and LoRAs need the Safety Pack. Install it in Settings.`, 409, 'needs_safety_pack');
    }
    const variantId = input.variantId ?? m.variants[0].id;
    if (!m.variants.some((v) => v.id === variantId)) throw new JobError(`Unknown variant ${variantId}.`);
    const installed = this.d.library.variant(m.id, variantId);
    if (!installed?.complete) throw new JobError(`${m.name} (${variantId}) is not installed yet. Download it from Library.`, 409, 'not_installed');
    const id = randomUUID();
    const row = { id, kind: input.mode, status: 'queued', input: { ...input, variantId }, createdAt: new Date().toISOString() };
    this.d.db.insertJob(row);
    this.pending.push(id);
    this.d.bus.emit('job.queued', { id, mode: input.mode, modelId: m.id, position: this.pending.length });
    this.kick();
    return this.d.db.job(id)!;
  }

  /** Inpaint and uncrop: an image model, a PNG input, a mask that matches it or extents that stay within 4096 px. */
  private checkCanvas(input: JobInput, m: ModelManifest) {
    if (m.modality !== 'image' || !(m.tasks ?? []).some((t) => t === 't2i' || t === 'i2i')) {
      throw new JobError(`${m.name} cannot inpaint or uncrop. Use an image model such as Z-Image Turbo or SDXL.`);
    }
    if (!input.initImage) throw new JobError('This mode needs an input image.');
    const img = decodeImage(input.initImage)!;
    const size = pngSize(img);
    if (!size) throw new JobError('Inpaint and uncrop need the input image as PNG.');
    if (size.width > 4096 || size.height > 4096) throw new JobError(`The image is ${size.width} x ${size.height} px. Keep both sides at 4096 px or less.`);
    if (input.mode === 'uncrop') {
      const e = input.uncrop;
      if (!e || e.left + e.right + e.top + e.bottom === 0) throw new JobError('Choose how far to extend the image.');
      const out = uncropSize(size.width, size.height, e);
      if (out.width > 4096 || out.height > 4096) throw new JobError(`The extended image would be ${out.width} x ${out.height} px. Keep both sides at 4096 px or less.`);
      try {
        decodePng(img);
      } catch (err) {
        throw new JobError(`Input image: ${(err as Error).message}`);
      }
      return;
    }
    if (!input.mask) throw new JobError('Paint over the part to change first.');
    let mk;
    try {
      mk = decodePng(decodeImage(input.mask)!);
    } catch (err) {
      throw new JobError(`Mask: ${(err as Error).message}`);
    }
    if (mk.width !== size.width || mk.height !== size.height) throw new JobError(`The mask must be the same size as the image (${size.width} x ${size.height} px).`);
    if (!maskToGray(mk.rgba, mk.width, mk.height).some((v) => v > 8)) throw new JobError('Paint over the part to change first. The mask is empty.');
  }

  cancel(id: string): boolean {
    const i = this.pending.indexOf(id);
    if (i >= 0) {
      this.pending.splice(i, 1);
      this.d.db.updateJob(id, { status: 'cancelled', finishedAt: new Date().toISOString() });
      this.d.bus.emit('job.cancelled', { id });
      return true;
    }
    if (this.running?.id === id) {
      this.running.ac.abort();
      return true;
    }
    return false;
  }

  /** Resolves when the lane is idle (tests). */
  async idle(): Promise<void> {
    while (this.loop) await this.loop;
  }

  private kick() {
    if (this.loop) return;
    this.loop = (async () => {
      while (this.pending.length) {
        const id = this.pending.shift()!;
        await this.runOne(id).catch((e) => this.fail(id, e));
      }
    })()
      .catch(() => {})
      .finally(() => (this.loop = null));
  }

  /** Last line of defence: a job that throws outside the guarded block still ends as failed, and the lane keeps going. */
  private fail(id: string, e: unknown) {
    const msg = (e as Error)?.message || 'Generation failed.';
    try {
      this.d.db.updateJob(id, { status: 'failed', error: msg, finishedAt: new Date().toISOString() });
      this.d.bus.emit('job.failed', { id, error: msg, code: 'failed' });
    } catch {
      /* the database itself is failing; nothing more to record */
    }
    this.running = null;
  }

  private async runOne(id: string) {
    const job = this.d.db.job(id);
    if (!job) return;
    const input = job.input as JobInput & { variantId: string };
    const m = this.manifest(input.modelId);
    const v = m.variants.find((x) => x.id === input.variantId)!;
    const hw = this.d.hardware();
    const defaults = m.sd?.defaults ?? { steps: 1, cfg: 1, width: 1024, height: 1024 };
    let width = input.width ?? defaults.width;
    let height = input.height ?? defaults.height;
    let initImage: Buffer | undefined = decodeImage(input.initImage);
    let maskImage: Buffer | undefined;
    if (input.mode === 'inpaint' && initImage && input.mask) {
      const im = decodePng(initImage);
      const mk = decodePng(decodeImage(input.mask)!);
      maskImage = encodePng(mk.width, mk.height, maskToGray(mk.rgba, mk.width, mk.height), 1);
      [width, height] = [im.width, im.height];
    }
    if (input.mode === 'uncrop' && initImage && input.uncrop) {
      const im = decodePng(initImage);
      const padded = padForUncrop(im, uncropSize(im.width, im.height, input.uncrop).ext);
      initImage = encodePng(padded.width, padded.height, padded.rgba);
      maskImage = encodePng(padded.width, padded.height, padded.mask, 1);
      [width, height] = [padded.width, padded.height];
    }
    const loraMB = (input.loras ?? []).reduce((sum, l) => sum + (this.d.library.lora(l.path)?.sizeBytes ?? 0), 0) / (1024 * 1024);
    const grade = gradeVariant(m, v, hw, { width, height, frames: input.frames, extraMB: Math.round(loraMB) });
    const ac = new AbortController();
    this.running = { id, ac };
    const startedAt = new Date().toISOString();
    this.d.db.updateJob(id, { status: 'running', startedAt });
    const engine = this.d.imageEngine();
    const files: Record<string, string> = {};
    const status = this.d.library.variant(m.id, v.id);
    for (const f of status?.files ?? []) if (f.local) files[f.role] = f.local.path;
    const seed = input.seed == null || input.seed < 0 ? Math.floor(Math.random() * 2 ** 31) : input.seed;
    const req: GenRequest = {
      kind: input.mode === 'video' ? 'vid' : 'img',
      manifestId: m.id, variantId: v.id, recipe: m.sd?.recipe ?? 'upscale', files,
      prompt: input.prompt, negative: input.negative, width, height,
      steps: input.steps ?? defaults.steps, cfg: input.cfg ?? defaults.cfg, seed, sampler: input.sampler ?? m.sd?.defaults.sampler,
      strength: input.strength ?? (input.mode === 'upscale' ? 0.25 : input.mode === 'edit' || maskImage ? 1 : 0.65),
      initImage, maskImage, loras: input.loras, frames: input.frames ?? m.sd?.defaults.frames, fps: input.fps ?? m.sd?.defaults.fps,
      batch: Math.min(Math.max(input.batch ?? 1, 1), 8),
      upscale: input.mode === 'upscale' ? (input.upscale ?? { upscaler: 'Lanczos', scale: 2, denoise: 0.25 }) : input.upscale,
      lowMemory: { vaeTiling: grade.plan.some((p) => /VAE tiling/.test(p)) },
    };
    const device = pickDevice(hw);
    let release: (() => void) | null = null;
    const t0 = Date.now();
    try {
      release = await this.d.arbiter.acquire('sd', engine, sdResidentMB(grade.needMB, variantBytes(m, v) / 2 ** 20, loraMB), ac.signal);
      if (ac.signal.aborted) throw new EngineError('Cancelled', 'cancelled');
      await engine.start();
      if (ac.signal.aborted) throw new EngineError('Cancelled', 'cancelled');
      const result = await engine.generate!(
        req,
        (p) => {
          this.d.db.updateJob(id, { progress: p });
          this.d.bus.emit('job.progress', { id, ...p });
        },
        ac.signal,
      );
      if (ac.signal.aborted) throw new EngineError('Cancelled', 'cancelled');
      const kept = result.video ? [] : await this.d.gate.postflight(result.images, { inputImage: req.initImage, manifest: this.gated(m, input.loras), adult: input.adult });
      const recipe: Recipe = {
        mode: input.mode, modelId: m.id, modelName: m.name, variantId: v.id, license: m.license.id,
        prompt: req.prompt, negative: req.negative, width: req.width, height: req.height, steps: req.steps, cfg: req.cfg, seed: req.seed,
        sampler: req.sampler, strength: req.initImage ? req.strength : undefined, loras: req.loras, frames: req.kind === 'vid' ? req.frames : undefined,
        fps: req.kind === 'vid' ? req.fps : undefined, engine: engine.id, seconds: result.seconds,
        // Made under adult rules or by an Unfiltered model (or LoRA): the app shows it in the 18+ view only.
        // Always a boolean, so tagOldOutputs can tell new outputs from ones made before the tag existed.
        adult: this.d.gate.adultFor(input) || this.gated(m, input.loras).content === 'unfiltered',
      };
      const outs = result.video
        ? [writeOutput(this.d.home, this.d.db, { buf: result.video, mime: result.mime, jobId: id, kind: 'video', recipe, outputsDir: this.d.outputsDir?.() })]
        : kept.map((buf, i) => writeOutput(this.d.home, this.d.db, { buf, mime: 'image/png', jobId: id, kind: 'image', recipe: { ...recipe, seed: recipe.seed + i }, outputsDir: this.d.outputsDir?.() }));
      const seconds = (Date.now() - t0) / 1000;
      this.d.db.addMeasurement({ modelId: m.id, variantId: v.id, deviceId: device?.id ?? null, backend: device?.backend ?? 'cpu', settingsKey: `${width}x${height}`, peakMB: null, seconds, oom: false, at: new Date().toISOString() });
      this.d.db.updateJob(id, { status: 'completed', outputIds: outs.map((o) => o.id), finishedAt: new Date().toISOString() });
      this.d.bus.emit('job.done', { id, outputs: outs });
    } catch (e) {
      const cancelled = (e instanceof EngineError && e.code === 'cancelled') || ac.signal.aborted;
      const msg = e instanceof SafetyBlock ? e.message : (e as Error).message || 'Generation failed.';
      if (e instanceof EngineError && e.code === 'oom') {
        this.d.db.addMeasurement({ modelId: m.id, variantId: v.id, deviceId: device?.id ?? null, backend: device?.backend ?? 'cpu', settingsKey: `${width}x${height}`, peakMB: null, seconds: null, oom: true, at: new Date().toISOString() });
      }
      this.d.db.updateJob(id, { status: cancelled ? 'cancelled' : 'failed', error: cancelled ? null : msg, finishedAt: new Date().toISOString() });
      this.d.bus.emit(cancelled ? 'job.cancelled' : 'job.failed', { id, error: cancelled ? null : msg, code: e instanceof EngineError || e instanceof SafetyBlock ? e.code : 'failed' });
    } finally {
      release?.();
      this.running = null;
    }
  }
}
