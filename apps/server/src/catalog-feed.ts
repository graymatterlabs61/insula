import { createPublicKey, sign, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ManifestSchema, type ModelManifest } from '@graymatterlabs/core';

/** The online model list: catalog/feed/models.json on GitHub main, with its Ed25519 signature at the same URL + '.sig'. */
export const FEED_URL = 'https://raw.githubusercontent.com/graymatterlabs61/insula/main/catalog/feed/models.json';
/** Base64 SPKI DER. Made by npm run catalog:keygen; the private half never leaves the owner's PC. */
export const FEED_PUBLIC_KEY = 'MCowBQYDK2VwAyEAiLd9Qy/PaHJKoYlgpI3gnVLUbWs+fKH4Qfn/lgEkZmU=';
export const SIGNATURE_FAILED = 'The online model list failed its signature check and was ignored.';

/** Compact JSON on one line: no newlines, so git line-ending conversion cannot change the signed bytes. */
export function buildFeed(models: ModelManifest[], publishedAt: Date): string {
  const bad = models.find((m) => m.verified !== true);
  if (bad) throw new Error(`${bad.id} is not verified. Run npm run catalog:sync first.`);
  return JSON.stringify({ format: 1, published_at: publishedAt.toISOString(), models });
}

export function signFeed(text: string, privateKeyPem: string): string {
  return sign(null, Buffer.from(text), privateKeyPem).toString('base64');
}

export class FeedRejected extends Error {
  reason: 'signature' | 'stale' | 'format';
  constructor(reason: 'signature' | 'stale' | 'format') {
    super(`Online model list rejected: ${reason}`);
    this.reason = reason;
  }
}

/** Checks the whole file first (signature, format, newer than `after`), then each entry on its own. */
export function readFeed(text: string, sig: string, o: { publicKey: string; after?: string }): { publishedAt: string; models: ModelManifest[]; errors: string[] } {
  let ok = false;
  try {
    const key = createPublicKey({ key: Buffer.from(o.publicKey, 'base64'), format: 'der', type: 'spki' });
    ok = verify(null, Buffer.from(text), key, Buffer.from(sig, 'base64'));
  } catch {
    ok = false;
  }
  if (!ok) throw new FeedRejected('signature');
  let doc: { format?: unknown; published_at?: unknown; models?: unknown };
  try {
    doc = JSON.parse(text);
  } catch {
    throw new FeedRejected('format');
  }
  const at = typeof doc?.published_at === 'string' ? Date.parse(doc.published_at) : NaN;
  if (doc?.format !== 1 || Number.isNaN(at) || !Array.isArray(doc.models)) throw new FeedRejected('format');
  if (o.after !== undefined && !(at > Date.parse(o.after))) throw new FeedRejected('stale');
  const models: ModelManifest[] = [];
  const errors: string[] = [];
  doc.models.forEach((m: unknown, i) => {
    const r = ManifestSchema.safeParse(m);
    if (r.success) models.push(r.data);
    else {
      const id = (m as { id?: unknown } | null)?.id;
      errors.push(`${typeof id === 'string' ? id : 'entry ' + i}: ${r.error.issues.map((x) => x.message).join('; ')}`);
    }
  });
  return { publishedAt: doc.published_at as string, models, errors };
}

/** Feed entries replace bundled ones by id or are added at the end. The feed never removes a model. */
export function mergeCatalog(bundled: ModelManifest[], feed: ModelManifest[]): ModelManifest[] {
  const byId = new Map(feed.map((m) => [m.id, m]));
  const have = new Set(bundled.map((m) => m.id));
  return [...bundled.map((m) => byId.get(m.id) ?? m), ...[...byId.values()].filter((m) => !have.has(m.id))];
}

/** published_at of catalog/feed/models.json shipped inside the app, or undefined when there is none. */
export function bundledFeedDate(catalogDir: string): string | undefined {
  try {
    const at = JSON.parse(readFileSync(join(catalogDir, 'feed', 'models.json'), 'utf8'))?.published_at;
    return typeof at === 'string' && !Number.isNaN(Date.parse(at)) ? at : undefined;
  } catch {
    return undefined;
  }
}

const UNREADABLE = 'Insula could not read the online model list, so it was ignored.';

export type FeedState = { models: ModelManifest[]; errors: string[] };

/**
 * Keeps the last good online list: a verified copy cached in `dir`, re-checked against `url` in the background.
 * Nothing here throws to the caller or shows a dialog; a list that is not there or not trusted leaves things as they are.
 */
export class CatalogFeed {
  /** `floor`: published_at of the list shipped with the app (bundledFeedDate). Cached and fetched lists must be newer. */
  private o: { dir: string; url: string | null; publicKey: string; enabled: () => boolean; onChange: (s: FeedState) => void; fetchImpl?: typeof fetch; floor?: string };
  private state: FeedState = { models: [], errors: [] };
  private publishedAt: string | undefined;
  private timer: NodeJS.Timeout | null = null;

  constructor(o: CatalogFeed['o']) {
    this.o = o;
    // An older signed list (replayed from git history, or cached before an app update) never overrides the app's own.
    this.publishedAt = o.floor;
  }

  /** The cached copy is checked again, so a file changed on disk is never trusted. True when it was applied. */
  async loadCached(): Promise<boolean> {
    if (this.o.url === null) return false; // feed off (INSULA_CATALOG_FEED=off): bundled catalog only
    try {
      const [text, sig] = await Promise.all([readFile(join(this.o.dir, 'models.json'), 'utf8'), readFile(join(this.o.dir, 'models.json.sig'), 'utf8')]);
      this.apply(readFeed(text, sig, { publicKey: this.o.publicKey, after: this.publishedAt }));
      return true;
    } catch {
      return false;
    }
  }

  async check(): Promise<'applied' | 'unchanged' | 'unavailable' | 'rejected' | 'off'> {
    const { url, enabled, publicKey, dir } = this.o;
    if (url === null || !enabled()) return 'off';
    const get = async (u: string) => {
      const r = await (this.o.fetchImpl ?? fetch)(u, { signal: AbortSignal.timeout(15_000) });
      if (!r.ok) throw new Error(`${r.status}`);
      return r.text();
    };
    let text: string, sig: string;
    try {
      [text, sig] = await Promise.all([get(url), get(url + '.sig')]);
    } catch {
      return 'unavailable';
    }
    // A Wi-Fi sign-in page or proxy error served as 200 is not the list at all, so it is not reported as tampering.
    if (!text.trimStart().startsWith('{')) return 'unavailable';
    let r: ReturnType<typeof readFeed>;
    try {
      r = readFeed(text, sig, { publicKey, after: this.publishedAt });
    } catch (e) {
      if (!(e instanceof FeedRejected)) throw e;
      if (e.reason === 'stale') return 'unchanged';
      const msg = e.reason === 'signature' ? SIGNATURE_FAILED : UNREADABLE;
      if (!this.state.errors.includes(msg)) {
        this.state = { models: this.state.models, errors: [...this.state.errors, msg] };
        this.o.onChange(this.state);
      }
      return 'rejected';
    }
    try {
      await mkdir(dir, { recursive: true });
      // Each file lands whole or not at all; a crash between the two renames leaves a pair that fails loadCached.
      for (const [name, body] of [['models.json', text], ['models.json.sig', sig]]) {
        await writeFile(join(dir, `${name}.tmp`), body);
        await rename(join(dir, `${name}.tmp`), join(dir, name));
      }
    } catch {
      /* the list still applies now; only the offline copy is missing */
    }
    this.apply(r);
    return 'applied';
  }

  /** Checks now, in the background, and again every `intervalMs`. Never holds the process open. */
  start(intervalMs = 86_400_000): void {
    const run = () => void this.check().catch(() => {});
    run();
    this.timer = setInterval(run, intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private apply(r: ReturnType<typeof readFeed>): void {
    this.publishedAt = r.publishedAt;
    this.state = { models: r.models, errors: r.errors };
    this.o.onChange(this.state);
  }
}
