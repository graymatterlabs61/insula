import { describe, expect, it } from 'vitest';
import { HfLive } from '../src/library/hf-live.ts';
import type { HfModel } from '../src/library/hf-models.ts';

const API = 'https://huggingface.co/api/models';
const TEMPLATE = "{% for m in messages %}{{ m.content }}{% endfor %}";
const NOW = Date.parse('2026-12-11T00:00:00.000Z');
const DOWN = "Can't reach Hugging Face right now.";

const row = (id: string, o: Partial<HfModel> = {}, files = [`${id.split('/')[1].replace(/-GGUF$/, '')}-Q4_K_M.gguf`]): HfModel => ({
  id, gated: false, downloads: 1000, createdAt: '2026-12-01T00:00:00.000Z',
  gguf: { total: 7e9, architecture: 'qwen3', context_length: 40960, chat_template: TEMPLATE }, cardData: { license: 'apache-2.0' },
  siblings: files.map((rfilename) => ({ rfilename })), ...o,
});

const LISTING = [
  row('unsloth/Foo-7B-GGUF', {}, ['Foo-Q4_K_M.gguf']),
  row('a/Weird-GGUF', { gguf: { total: 7e9, architecture: 'weirdarch' } }),
  row('unsloth/Qwen3.5-2B-GGUF', { gguf: { total: 2e9, architecture: 'qwen35', chat_template: TEMPLATE } }),
  row('b/Gated-GGUF', { gated: 'auto' }),
  row('c/Old-GGUF', { createdAt: '2025-01-01T00:00:00.000Z' }),
];

function fake(route: (url: string) => { status?: number; body?: unknown } = () => ({ body: LISTING })) {
  const calls: string[] = [];
  const f = (async (u: string | URL) => {
    calls.push(String(u));
    const r = route(String(u));
    return new Response(JSON.stringify(r.body ?? null), { status: r.status ?? 200 });
  }) as unknown as typeof fetch;
  return { f, calls };
}

function live(fetchImpl: typeof fetch, o: { enabled?: boolean; now?: () => number } = {}) {
  return new HfLive({
    enabled: () => o.enabled ?? true,
    archs: new Set(['qwen3', 'qwen35']),
    catalogRepos: () => new Set(['unsloth/Qwen3.5-2B-GGUF']),
    fetchImpl,
    now: o.now ?? (() => NOW),
  });
}

describe('HfLive', () => {
  it('filters by arch, catalog and gating', async () => {
    const { f } = fake();
    const r = await live(f).trending();
    expect(r.error).toBeNull();
    // Old-GGUF is past the 60-day window for trending.
    expect(r.models.map((m) => m.id)).toEqual(['hf-unsloth--foo-7b-gguf']);
  });

  it('switch off makes no request', async () => {
    const { f, calls } = fake();
    const h = live(f, { enabled: false });
    expect(await h.trending()).toEqual({ models: [], error: null });
    expect(await h.search('qwen coder')).toEqual({ models: [], error: null });
    expect(calls).toHaveLength(0);
  });

  it('trending is cached for 6 hours', async () => {
    const { f, calls } = fake();
    let t = NOW;
    const h = live(f, { now: () => t });
    await h.trending();
    await h.trending();
    expect(calls).toHaveLength(1);
    t += 6 * 3600_000 + 1;
    await h.trending();
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain(`${API}?filter=gguf&sort=trendingScore&limit=50&expand[]=gguf`);
  });

  it('query is encoded and capped', async () => {
    const { f, calls } = fake();
    await live(f).search('c++ & "x"' + 'a'.repeat(300));
    expect(calls).toHaveLength(1);
    const q = new URL(calls[0]).searchParams.get('search')!;
    expect(q).toHaveLength(100);
    expect(q.startsWith('c++ & "x"')).toBe(true);
    expect(calls[0]).toContain('sort=downloads&limit=30');
  });

  it('short query makes no request', async () => {
    const { f, calls } = fake();
    expect(await live(f).search('  ab  ')).toEqual({ models: [], error: null });
    expect(calls).toHaveLength(0);
  });

  it('429 gives the error line', async () => {
    const { f } = fake(() => ({ status: 429, body: { error: 'rate limited' } }));
    expect(await live(f).search('qwen coder')).toEqual({ models: [], error: DOWN });
  });

  it('pin fills bytes, sha256 and revision', async () => {
    const oid = 'f'.repeat(64);
    const { f, calls } = fake((u) => {
      if (u === `${API}/unsloth/Foo-7B-GGUF/revision/main`) return { body: { sha: 'abc' } };
      if (u === `${API}/unsloth/Foo-7B-GGUF/tree/abc`) return { body: [{ type: 'file', path: 'Foo-Q4_K_M.gguf', size: 123, lfs: { oid, size: 123 } }] };
      return { body: LISTING };
    });
    const h = live(f);
    await h.trending();
    const m = await h.pin('hf-unsloth--foo-7b-gguf', 'q4_k_m');
    expect(m.variants.find((v) => v.id === 'q4_k_m')!.files[0]).toMatchObject({ path: 'Foo-Q4_K_M.gguf', bytes: 123, sha256: oid, revision: 'abc' });
    expect(h.pinned()).toContainEqual(m);
    expect(calls).toHaveLength(3);
  });

  it('pin of a missing file throws a plain message', async () => {
    const { f } = fake((u) => {
      if (u.endsWith('/revision/main')) return { body: { sha: 'abc' } };
      if (u.includes('/tree/')) return { body: [{ type: 'file', path: 'Other-Q8_0.gguf', size: 9, lfs: { oid: 'e'.repeat(64), size: 9 } }] };
      return { body: LISTING };
    });
    const h = live(f);
    await h.trending();
    await expect(h.pin('hf-unsloth--foo-7b-gguf', 'q4_k_m')).rejects.toThrow('Hugging Face no longer has this file. Refresh Library and try again.');
    expect(h.pinned()).toEqual([]);
  });
});
