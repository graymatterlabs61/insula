import { simulatedMachine } from './machines.ts';
import { describe, it, expect } from 'vitest';
import { ManifestSchema, gradeModel, gradeVariant, pickDevice, kvBytesPerToken, type ModelManifest } from '../src/index.ts';

const GB = 1024 ** 3;
const lic = { id: 'apache-2.0', url: 'https://www.apache.org/licenses/LICENSE-2.0', commercial_use: 'yes', outputs_commercial: 'yes' } as const;
const file = (role: string, gb: number, dest = 'x') => ({ role, repo: 'r/r', path: `${role}.gguf`, bytes: Math.round(gb * GB), dest });

const m = (x: object): ModelManifest => ManifestSchema.parse({ publisher: 'p', license: lic, gated: false, source: 'https://huggingface.co/x', content: 'filtered', ...x });

const qwen8b = m({
  id: 'qwen3-8b', name: 'Qwen3 8B', modality: 'llm', tasks: ['chat'], engine: 'llama', params_b: 8.2,
  llm: { n_layers: 36, n_kv_heads: 8, head_dim: 128, ctx_default: 16384, ctx_max: 131072 },
  variants: [{ id: 'q4_k_m', quality: 70, files: [file('model', 4.68)] }, { id: 'q8_0', quality: 95, files: [file('model', 8.11)] }],
});
const qwen30 = m({
  id: 'qwen3-30b-a3b', name: 'Qwen3 30B A3B', modality: 'llm', tasks: ['chat'], engine: 'llama', params_b: 30.5,
  llm: { n_layers: 48, n_kv_heads: 4, head_dim: 128, ctx_default: 16384, ctx_max: 131072, active_params_b: 3.3 },
  variants: [{ id: 'q4_k_m', quality: 70, files: [file('model', 17.3)] }],
});
const fluxDev = m({
  id: 'flux1-dev', name: 'FLUX.1 dev', modality: 'image', tasks: ['t2i'], engine: 'sd', arch: 'flux', params_b: 12,
  sd: { recipe: 'flux1-dev', defaults: { steps: 20, cfg: 1, width: 1024, height: 1024 } },
  common_files: [file('t5xxl', 9.1), file('clip_l', 0.23), file('vae', 0.31)],
  variants: [{ id: 'q8_0', quality: 95, files: [file('diffusion_model', 11.8)] }],
});
const zimage = m({
  id: 'z-image-turbo', name: 'Z-Image Turbo', modality: 'image', tasks: ['t2i'], engine: 'sd', arch: 'zimage', params_b: 6.15,
  sd: { recipe: 'z-image-turbo', defaults: { steps: 9, cfg: 1, width: 1024, height: 1024 } },
  common_files: [file('vae', 0.31)],
  variants: [
    { id: 'bf16', quality: 100, files: [file('diffusion_model', 11.46), file('llm', 7.49)] },
    { id: 'q8_0', quality: 92, files: [file('diffusion_model', 6.2), file('llm', 4.0)] },
    { id: 'q4_k', quality: 75, files: [file('diffusion_model', 3.5), file('llm', 2.4)] },
  ],
});

describe('pickDevice', () => {
  it('uses the discrete GPU on a laptop that also has an integrated GPU', () => {
    expect(pickDevice(simulatedMachine('laptop-4060-8gb').profile)?.id).toBe('gpu0');
  });
  it('returns null without a usable accelerator', () => {
    expect(pickDevice(simulatedMachine('cpu-16gb').profile)).toBeNull();
  });
});

describe('kvBytesPerToken', () => {
  it('computes f16 K+V bytes per token', () => {
    expect(kvBytesPerToken(qwen8b.llm!)).toBe(2 * 36 * 8 * 128 * 2);
  });
});

describe('gradeVariant', () => {
  it('Qwen3 8B Q4_K_M runs on an 8 GB laptop with at least 8K context', () => {
    const g = gradeVariant(qwen8b, qwen8b.variants[0], simulatedMachine('laptop-4060-8gb').profile);
    expect(['best', 'good']).toContain(g.tier);
    expect(g.ctx!.usable).toBeGreaterThanOrEqual(8192);
    expect(g.deviceId).toBe('gpu0');
    expect(g.speed?.unit).toBe('tok/s');
    expect(g.basis).toBe('estimated');
  });
  it('Qwen3 30B-A3B needs offload on a 12 GB card and is graded slow', () => {
    const g = gradeVariant(qwen30, qwen30.variants[0], simulatedMachine('desk-3060-12gb').profile);
    expect(g.tier).toBe('slow');
    expect(g.plan.join(' ')).toMatch(/system RAM/);
  });
  it('FLUX.1 dev Q8 is not capable on a 16 GB CPU-only laptop', () => {
    expect(gradeVariant(fluxDev, fluxDev.variants[0], simulatedMachine('cpu-16gb').profile).tier).toBe('none');
  });
  it('Z-Image Turbo bf16 is Best on a 24 GB card: sd.cpp loads one stage at a time, so the peak stage counts, not the sum', () => {
    const g = gradeVariant(zimage, zimage.variants[0], simulatedMachine('desk-3090-24gb').profile);
    expect(g.tier).toBe('best');
    expect(g.speed?.unit).toBe('s/img');
    // diffusion weights + activations + overhead, without the 7.5 GB text encoder
    expect(g.needMB).toBeLessThan((11.46 + 2.5) * 1024);
  });
  it('a measured out-of-memory run drops the grade one tier and marks it measured', () => {
    const hw = simulatedMachine('desk-3090-24gb').profile;
    const v = zimage.variants[1];
    const before = gradeVariant(zimage, v, hw);
    const after = gradeVariant(zimage, v, hw, {
      measured: { modelId: zimage.id, variantId: v.id, deviceId: 'gpu0', backend: 'cuda', settingsKey: '', peakMB: null, seconds: null, oom: true, at: '' },
    });
    expect(before.tier).toBe('best');
    expect(after.tier).toBe('good');
    expect(after.basis).toBe('measured');
  });
  it('a measured successful run replaces the speed estimate', () => {
    const hw = simulatedMachine('desk-3090-24gb').profile;
    const g = gradeVariant(zimage, zimage.variants[1], hw, {
      measured: { modelId: zimage.id, variantId: 'q8_0', deviceId: 'gpu0', backend: 'cuda', settingsKey: '', peakMB: 12000, seconds: 7.5, oom: false, at: '' },
    });
    expect(g.basis).toBe('measured');
    expect(g.speed?.value).toBe(7.5);
    expect(g.needMB).toBe(12000);
  });
  it('experimental backends are capped at good and say so', () => {
    const g = gradeVariant(zimage, zimage.variants[2], simulatedMachine('rx7800xt-16gb').profile);
    expect(g.tier).toBe('good');
    expect(g.plan.join(' ')).toMatch(/experimental/i);
  });
});

describe('gradeModel', () => {
  it('recommends the highest-quality variant that is best or good', () => {
    const r = gradeModel(zimage, simulatedMachine('desk-3090-24gb').profile);
    expect(r.recommended).toBe('bf16');
    const laptop = gradeModel(zimage, simulatedMachine('laptop-4060-8gb').profile);
    expect(laptop.recommended).toBe('q4_k');
    expect(['best', 'good']).toContain(laptop.grades.q4_k.tier);
  });
  it('falls back to the best available tier when nothing is good', () => {
    const r = gradeModel(fluxDev, simulatedMachine('cpu-16gb').profile);
    expect(r.recommended).toBe('q8_0');
    expect(r.grades.q8_0.tier).toBe('none');
  });
});
