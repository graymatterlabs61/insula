import { posix } from 'node:path';
import type { ModelManifest } from '@graymatterlabs/core';
import { HF_EXPAND, hfManifest, type HfModel } from './hf-models.ts';

export type HfResult = { models: ModelManifest[]; error: string | null };

const API = 'https://huggingface.co/api/models';
const EXPAND = HF_EXPAND.map((f) => `expand[]=${f}`).join('&');
const DOWN = "Can't reach Hugging Face right now.";
const GONE = 'Hugging Face no longer has this file. Refresh Library and try again.';
const HOUR = 3600_000;
const EMPTY: HfResult = { models: [], error: null };

/**
 * Chat models straight from Hugging Face for Library's Untested shelf: what's trending now, and search. Only repos the
 * pinned llama.cpp can run and the catalog doesn't already list. Nothing is fetched while the online switch is off.
 */
export class HfLive {
  private cache = new Map<string, { until: number; result: HfResult }>();
  /** Manifests from recent listings, so a download click can find what the card showed. */
  private seen = new Map<string, ModelManifest>();
  private pins = new Map<string, ModelManifest>();

  constructor(private o: { enabled: () => boolean; archs: Set<string>; catalogRepos: () => Set<string>; fetchImpl?: typeof fetch; now?: () => number }) {}

  private now() {
    return (this.o.now ?? Date.now)();
  }

  private get(url: string) {
    return (this.o.fetchImpl ?? fetch)(url, { signal: AbortSignal.timeout(15_000) });
  }

  /** New GGUF repos people are trying this week: created in the last 60 days. */
  trending(): Promise<HfResult> {
    return this.list(`${API}?filter=gguf&sort=trendingScore&limit=50&${EXPAND}`, 6 * HOUR, 60);
  }

  async search(q: string): Promise<HfResult> {
    const text = q.trim().slice(0, 100);
    if (text.length < 3) return EMPTY;
    return this.list(`${API}?search=${encodeURIComponent(text)}&filter=gguf&sort=downloads&limit=30&${EXPAND}`, HOUR / 6);
  }

  private async list(url: string, ttl: number, maxAgeDays?: number): Promise<HfResult> {
    if (!this.o.enabled()) return EMPTY;
    const now = this.now();
    const hit = this.cache.get(url);
    if (hit && now < hit.until) return hit.result;
    for (const [k, v] of this.cache) if (v.until <= now) this.cache.delete(k);
    let rows: HfModel[];
    try {
      const r = await this.get(url);
      if (!r.ok) throw new Error(String(r.status));
      rows = await r.json();
    } catch {
      // ponytail: a failure is remembered for a minute, so a rate limit isn't hammered by every Library visit.
      const result = { models: [], error: DOWN };
      this.cache.set(url, { until: now + 60_000, result });
      return result;
    }
    const taken = this.o.catalogRepos();
    const cutoff = maxAgeDays ? now - maxAgeDays * 24 * HOUR : null;
    const models = (Array.isArray(rows) ? rows : []).flatMap((m) => {
      if (!this.o.archs.has(m.gguf?.architecture ?? '') || taken.has(m.id)) return [];
      if (cutoff !== null && !(Date.parse(m.createdAt ?? '') >= cutoff)) return [];
      const man = hfManifest(m);
      return man ? [man] : [];
    });
    for (const m of models) this.seen.set(m.id, m);
    const result = { models, error: null };
    this.cache.set(url, { until: now + ttl, result });
    return result;
  }

  /** Fixes a shelf model's file to today's revision, size and hash, so the download is checked like a catalog one. */
  async pin(modelId: string, variantId: string): Promise<ModelManifest> {
    const base = this.pins.get(modelId) ?? this.seen.get(modelId);
    const v = base?.variants.find((x) => x.id === variantId);
    const file = v?.files[0];
    if (!base || !v || !file) throw new Error(GONE);
    const json = async (url: string) => {
      const r = await this.get(url).catch(() => null);
      if (r?.status === 404) throw new Error(GONE);
      if (!r?.ok) throw new Error(DOWN);
      return r.json();
    };
    const { sha } = (await json(`${API}/${file.repo}/revision/main`)) as { sha?: string };
    const dir = posix.dirname(file.path);
    const tree = (await json(`${API}/${file.repo}/tree/${sha}${dir === '.' ? '' : `/${dir.split('/').map(encodeURIComponent).join('/')}`}`)) as { type: string; path: string; size: number; lfs?: { oid: string } }[];
    const entry = Array.isArray(tree) ? tree.find((e) => e.type === 'file' && e.path === file.path) : undefined;
    if (!sha || !entry?.lfs?.oid) throw new Error(GONE);
    const pinned = { ...file, bytes: entry.size, sha256: entry.lfs.oid, revision: sha };
    const m = { ...base, variants: base.variants.map((x) => (x.id === variantId ? { ...x, files: [pinned] } : x)) };
    this.pins.set(modelId, m);
    return m;
  }

  /** Shelf models fixed for download, for the Downloader's catalog. */
  pinned(): ModelManifest[] {
    return [...this.pins.values()];
  }
}
