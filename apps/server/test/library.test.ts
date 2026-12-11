import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ManifestSchema } from '@graymatterlabs/core';
import { scanRoots, matchCatalog, findDuplicates } from '../src/library/scan.ts';

const root = mkdtempSync(join(tmpdir(), 'insula-lib-'));
const a = join(root, 'ComfyUI', 'models');
const b = join(root, 'lm studio models');

const manifest = ManifestSchema.parse({
  id: 'toy', name: 'Toy', publisher: 'p', modality: 'image', tasks: ['t2i'], engine: 'sd', arch: 'sdxl', params_b: 1,
  sd: { recipe: 'sdxl-checkpoint', defaults: { steps: 1, cfg: 1, width: 64, height: 64 } }, content: 'filtered',
  license: { id: 'mit', url: 'https://opensource.org/license/mit', commercial_use: 'yes', outputs_commercial: 'yes' }, gated: false,
  source: 'https://example.com', common_files: [{ role: 'vae', repo: 'r/r', path: 'vae/tiny vae.safetensors', bytes: 7, dest: 'vae' }],
  variants: [{ id: 'fp16', quality: 100, files: [{ role: 'model', repo: 'r/r', path: 'Toy-Model.safetensors', bytes: 11, dest: 'checkpoints' }] }],
});

beforeAll(() => {
  mkdirSync(join(a, 'checkpoints', 'sub dir'), { recursive: true });
  mkdirSync(join(a, 'vae'), { recursive: true });
  mkdirSync(join(a, 'loras', 'ünïcode'), { recursive: true });
  mkdirSync(join(b, 'publisher', 'repo'), { recursive: true });
  writeFileSync(join(a, 'checkpoints', 'sub dir', 'toy-model.safetensors'), 'x'.repeat(11));
  writeFileSync(join(a, 'vae', 'tiny vae.safetensors'), 'x'.repeat(7));
  writeFileSync(join(a, 'loras', 'ünïcode', 'style.safetensors'), 'x'.repeat(5));
  writeFileSync(join(a, 'checkpoints', 'notes.txt'), 'not a model');
  writeFileSync(join(b, 'publisher', 'repo', 'm.gguf'), 'x'.repeat(9));
  mkdirSync(join(b, 'dupe'), { recursive: true });
  writeFileSync(join(b, 'dupe', 'm.gguf'), 'x'.repeat(9));
  symlinkSync(a, join(a, 'loras', 'loop'), 'dir');
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('scanRoots', () => {
  it('finds model files with spaces and unicode, classifies them, and survives symlink loops', async () => {
    const r = await scanRoots([a, b]);
    const rels = r.files.map((f) => f.rel.replace(/\\/g, '/')).sort();
    expect(rels).toContain('checkpoints/sub dir/toy-model.safetensors');
    expect(rels).toContain('loras/ünïcode/style.safetensors');
    expect(rels).not.toContain('checkpoints/notes.txt');
    expect(r.files.find((f) => f.name === 'style.safetensors')?.category).toBe('loras');
    expect(r.files.find((f) => f.rel.replace(/\\/g, '/').endsWith('repo/m.gguf'))?.category).toBe('llm');
    expect(r.skipped.some((s) => s.reason === 'loop')).toBe(true);
  });
  it('honors the file cap and reports it', async () => {
    const r = await scanRoots([a, b], { maxFiles: 2 });
    expect(r.files).toHaveLength(2);
    expect(r.skipped.some((s) => s.reason === 'limit')).toBe(true);
  });
  it('reports a missing root instead of throwing', async () => {
    const r = await scanRoots([join(root, 'nope')]);
    expect(r.files).toHaveLength(0);
    expect(r.skipped[0].reason).toBe('unreadable');
  });
});

describe('matchCatalog', () => {
  it('matches files by case-insensitive name and exact size, and marks complete variants', async () => {
    const r = await scanRoots([a, b]);
    const m = matchCatalog(r.files, [manifest]);
    const v = m.variants.find((x) => x.modelId === 'toy' && x.variantId === 'fp16')!;
    expect(v.complete).toBe(true);
    expect(v.files.every((f) => f.local)).toBe(true);
    expect(m.unmatched.map((f) => f.name)).toContain('style.safetensors');
  });
});

describe('findDuplicates', () => {
  it('groups same-name same-size files in different places', async () => {
    const r = await scanRoots([a, b]);
    const d = findDuplicates(r.files);
    expect(d).toHaveLength(1);
    expect(d[0].map((f) => f.name)).toEqual(['m.gguf', 'm.gguf']);
  });
});
