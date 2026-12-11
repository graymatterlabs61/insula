import { SIMULATED_MACHINES } from './machines.ts';
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { ManifestSchema, SD_RECIPES, gradeModel } from '../src/index.ts';

const dir = join(import.meta.dirname, '../../../catalog');
const files = readdirSync(dir).filter((f) => f.endsWith('.yaml'));
const manifests = files.map((f) => ({ f, m: ManifestSchema.parse(parse(readFileSync(join(dir, f), 'utf8'))) }));

describe('catalog', () => {
  it('has at least 20 valid manifests named after their id', () => {
    expect(manifests.length).toBeGreaterThanOrEqual(20);
    for (const { f, m } of manifests) expect(f).toBe(`${m.id}.yaml`);
  });
  it('has unique ids', () => {
    const ids = manifests.map(({ m }) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it('references only recipes the pinned sd-server ships', () => {
    for (const { m } of manifests) if (m.sd) expect(SD_RECIPES, m.id).toContain(m.sd.recipe);
  });
  it('is fully synced with real sizes and hashes', () => {
    for (const { m } of manifests) {
      expect(m.verified, m.id).toBe(true);
      for (const v of m.variants) for (const file of [...m.common_files, ...v.files]) {
        expect(file.bytes, `${m.id}/${file.path}`).toBeGreaterThan(1000);
        expect(file.sha256, `${m.id}/${file.path}`).toMatch(/^[a-f0-9]{64}$/);
      }
    }
  });
  it('only lists downloadable formats (safetensors, gguf, onnx; tokenizer.json into a tokenizers folder)', () => {
    for (const { m } of manifests) for (const v of m.variants) for (const file of [...m.common_files, ...v.files]) {
      if (file.role === 'tokenizer' && file.dest.startsWith('tokenizers')) expect(file.path, m.id).toMatch(/(^|\/)tokenizer\.json$/);
      else expect(file.path, m.id).toMatch(/\.(safetensors|gguf|onnx)$/);
    }
  });
  it('offers at least one Best or Good chat model and image model on every simulated GPU machine', () => {
    for (const mach of SIMULATED_MACHINES.filter((x) => x.profile.devices.length)) {
      for (const mod of ['llm', 'image'] as const) {
        const ok = manifests.filter(({ m }) => m.modality === mod).some(({ m }) => {
          const g = gradeModel(m, mach.profile);
          return ['best', 'good'].includes(g.grades[g.recommended].tier);
        });
        expect(ok, `${mach.id} ${mod}`).toBe(true);
      }
    }
  });
});
