import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import type { ModelManifest } from '@graymatterlabs/core';
import { draftYaml, missingRecipes, openRouterSearches, pickCandidates, runDraft, runFinish, type OpenRouterModel } from '../src/catalog-watch.ts';
import { hfManifest, type HfModel } from '../src/library/hf-models.ts';
import type { GgufModel } from '../src/library/gguf.ts';

const root = join(import.meta.dirname, '..', '..', '..');
const NOW = Date.parse('2026-12-11T00:00:00.000Z');
const TEMPLATE = '{% for m in messages %}{{ m.content }}{% endfor %}';

// Shaped like the real unsloth/Qwen4-35B-A3B-GGUF trending listing, 2026-12-11.
const listing = (id: string, o: Partial<HfModel> = {}): HfModel => ({
  id, gated: false, downloads: 5000, createdAt: '2026-12-03T04:11:31.000Z',
  gguf: { total: 7e9, architecture: 'qwen3', context_length: 40960, chat_template: TEMPLATE }, cardData: { license: 'apache-2.0' },
  siblings: [{ rfilename: '.gitattributes' }, ...['Q4_K_M', 'Q6_K', 'Q8_0'].map((q) => ({ rfilename: `${id.split('/')[1].replace(/-GGUF$/, '')}-${q}.gguf` }))],
  ...o,
});
const pick = (listings: HfModel[], ignore: string[] = []) =>
  pickCandidates({ listings, archs: new Set(['qwen3']), catalogRepos: new Set(['unsloth/Qwen3.5-2B-GGUF']), ignore: new Set(ignore), now: NOW });

describe('pickCandidates', () => {
  it('picks only new, supported, unknown repos', () => {
    const got = pick([
      listing('someone/NotQuantizer-GGUF'),
      listing('unsloth/Old-GGUF', { createdAt: '2026-10-01T00:00:00.000Z' }),
      listing('bartowski/Gated-GGUF', { gated: 'auto' }),
      listing('ggml-org/Weird-GGUF', { gguf: { total: 7e9, architecture: 'weirdarch', chat_template: TEMPLATE } }),
      listing('unsloth/Huge-GGUF', { gguf: { total: 56e9, architecture: 'qwen3', chat_template: TEMPLATE } }),
      listing('unsloth/Qwen3.5-2B-GGUF'),
      listing('lmstudio-community/Good-7B-GGUF'),
    ]);
    expect(got.map((m) => m.id)).toEqual(['lmstudio-community/Good-7B-GGUF']);
  });

  it('respects ignore list and cap', () => {
    const got = pick(Array.from({ length: 8 }, (_, i) => listing(`unsloth/M${i}-GGUF`)), ['unsloth/M2-GGUF']);
    expect(got).toHaveLength(5);
    expect(got.map((m) => m.id)).not.toContain('unsloth/M2-GGUF');
  });

  it('dedups quantizers of the same model', () => {
    expect(pick([listing('unsloth/Foo-GGUF'), listing('bartowski/Foo-GGUF')]).map((m) => m.id)).toEqual(['unsloth/Foo-GGUF']);
  });

  it('reads bartowski Org_Model names as the model name', () => {
    // Real bartowski naming: bartowski/Qwen_Qwen3-8B-GGUF holds Qwen_Qwen3-8B-Q4_K_M.gguf.
    expect(pick([listing('unsloth/Qwen3-8B-GGUF'), listing('bartowski/Qwen_Qwen3-8B-GGUF')]).map((m) => m.id)).toEqual(['unsloth/Qwen3-8B-GGUF']);
    expect(hfManifest(listing('bartowski/Qwen_Qwen3-8B-GGUF'))!.name).toBe('Qwen3-8B');
  });

  it('skips models the catalog already has without using up the cap', () => {
    const got = pickCandidates({
      listings: [listing('unsloth/Have-7B-GGUF'), ...Array.from({ length: 5 }, (_, i) => listing(`unsloth/M${i}-GGUF`))],
      archs: new Set(['qwen3']), catalogRepos: new Set(), taken: new Set(['have-7b']), ignore: new Set(), now: NOW,
    });
    expect(got.map((m) => m.id)).toEqual(['unsloth/M0-GGUF', 'unsloth/M1-GGUF', 'unsloth/M2-GGUF', 'unsloth/M3-GGUF', 'unsloth/M4-GGUF']);
  });
});

describe('openRouterSearches', () => {
  it('OpenRouter gives search names for recent open models', () => {
    // Real shapes from GET https://openrouter.ai/api/v1/models, 2026-12-11.
    const models: OpenRouterModel[] = [
      { id: 'qwen/qwen4-35b-a3b', created: 1796350868, hugging_face_id: 'Qwen/Qwen4-35B-A3B' },
      { id: 'qwen/qwen4-35b-a3b:tee', created: 1796350868, hugging_face_id: 'Qwen/Qwen4-35B-A3B' },
      { id: 'google/gemini-nano-banana-3', created: 1796749366, hugging_face_id: null },
      { id: 'meta/old', created: NOW / 1000 - 40 * 86400, hugging_face_id: 'meta/Old-Model' },
    ];
    expect(openRouterSearches(models, NOW)).toEqual(['Qwen4-35B-A3B']);
  });
});

describe('draftYaml', () => {
  it('draft YAML parses and keeps pins out', () => {
    const m = hfManifest(listing('unsloth/Foo-7B-GGUF'))!;
    const shape = { kind: 'llm', arch: 'qwen3', layers: 36, headsKv: 4, headDim: 128, ctxMax: 32768, tools: true, thinking: false } as GgufModel;
    const y = parse(draftYaml(m, shape));
    expect(y.id).toBe('foo-7b');
    expect(JSON.stringify(y)).not.toMatch(/"(bytes|sha256|revision)"/);
    expect(y.llm).toMatchObject({ n_layers: 36, n_kv_heads: 4, head_dim: 128, ctx_max: 32768, ctx_default: 16384 });
    expect(y.variants.map((v: { id: string }) => v.id)).toEqual(['q8_0', 'q4_k_m']);
    expect(y.variants[1].files[0].dest).toBe('llm/foo-7b');
    expect(y.tags).toEqual([]);
    expect(y.description).toBe('Drafted by catalog-watch from https://huggingface.co/unsloth/Foo-7B-GGUF. Check before merging.');
  });
});

describe('missingRecipes', () => {
  it('missing recipes', () => {
    const catalog = [{ id: 'z-image-turbo', sd: { recipe: 'z-image-turbo' } }] as unknown as ModelManifest[];
    expect(missingRecipes(['z-image-turbo', 'flux3-klein', 'sd1-checkpoint'], catalog)).toEqual(['flux3-klein']);
  });
});

describe('runDraft', () => {
  it('nothing new writes nothing', async () => {
    const writes: [string, string][] = [];
    const fetchImpl = (async () => new Response('[]')) as unknown as typeof fetch;
    const r = await runDraft({ root, fetchImpl, writeFile: async (p, t) => void writes.push([p, t]), now: NOW });
    expect(r).toEqual({ drafted: [] });
    expect(writes.map(([p]) => relative(root, p).replace(/\\/g, '/')).sort()).toEqual(['.catalog-watch/drafted.json', '.catalog-watch/issue.md']);
    expect(JSON.parse(writes.find(([p]) => p.endsWith('drafted.json'))![1])).toEqual([]);
  });
});

describe('runFinish', () => {
  it('finish drops unverified drafts and lists the rest', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'insula-watch-'));
    try {
      mkdirSync(join(dir, 'catalog'));
      const good = readFileSync(join(root, 'catalog', 'qwen3.5-2b.yaml'), 'utf8');
      writeFileSync(join(dir, 'catalog', 'good-2b.yaml'), good.replace('id: qwen3.5-2b', 'id: good-2b'));
      writeFileSync(join(dir, 'catalog', 'bad-2b.yaml'), good.replace('id: qwen3.5-2b', 'id: bad-2b').replace('verified: true', 'verified: false'));
      const removed: string[] = [];
      const writes: [string, string][] = [];
      const r = await runFinish({
        root: dir, drafted: [{ id: 'good-2b', downloads: 1234 }, { id: 'bad-2b', downloads: 5 }],
        rm: async (p) => void removed.push(relative(dir, p).replace(/\\/g, '/')), writeFile: async (p, t) => void writes.push([p, t]),
      });
      expect(r.added).toEqual(['good-2b']);
      expect(r.dropped.map((d) => d.id)).toEqual(['bad-2b']);
      expect(removed).toEqual(['catalog/bad-2b.yaml']);
      const pr = writes.find(([p]) => p.endsWith('pr.md'))![1];
      expect(pr).toContain('| Model | Size (Q4_K_M) | Params | Downloads | Licence | Link |');
      expect(pr).toContain('Qwen3.5 2B');
      expect(pr).toContain('1,234');
      expect(pr).toContain('bad-2b');
      // The workflow stages only these files, so a transient catalog:sync failure on other YAMLs never lands in the PR.
      expect(writes.find(([p]) => p.endsWith('kept.txt'))![1]).toBe('catalog/good-2b.yaml\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
