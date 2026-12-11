import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { describe, it, expect } from 'vitest';
import { GPU_TABLE, GRADE, ManifestSchema, cpuBudgetMB, gradeModel, gradeVariant, type Backend, type HardwareProfile, type ModelManifest } from '../src/index.ts';
import { SIMULATED_MACHINES, simulatedMachine } from './machines.ts';

const dir = join(import.meta.dirname, '../../../catalog');
const catalog = readdirSync(dir).filter((f) => f.endsWith('.yaml')).map((f) => ManifestSchema.parse(parse(readFileSync(join(dir, f), 'utf8'))));
const model = (id: string) => catalog.find((m) => m.id === id)!;
const variant = (m: ModelManifest, id: string) => m.variants.find((v) => v.id === id)!;
const zimage = model('z-image-turbo');
const zbf16 = variant(zimage, 'bf16');

const real = simulatedMachine('laptop-5070ti-12gb').profile;
const withBackend = (hw: HardwareProfile, backend: Backend): HardwareProfile => ({
  ...hw,
  devices: hw.devices.map((d) => ({ ...d, backend, backendStatus: backend === 'cuda' ? 'supported' : 'experimental' })),
});
/** Matches apps/server/src/jobs/queue.ts, which turns VAE tiling on from the plan text. */
const tilingPlanned = (plan: string[]) => plan.some((p) => /VAE tiling/.test(p));

describe('real profile: RTX 5070 Ti Laptop 12 GB, 31.4 GB RAM', () => {
  it('grades Z-Image bf16 Slow: the diffusion stage overflows 12 GB and the rest streams from RAM, as it ran', () => {
    const g = gradeVariant(zimage, zbf16, real);
    expect(g.tier).toBe('slow');
    expect(g.reason).toMatch(/about \d+\.\d GB of the model streams from system RAM/);
    expect(g.plan).toContain('VAE tiling on');
    expect(tilingPlanned(g.plan)).toBe(true);
    // peak of one stage: diffusion weights 11.7 GB + activations, not + the 7.7 GB text encoder
    expect(g.needMB).toBeLessThan(15 * 1024);
  });
  it('stays Not capable on a 16 GB RAM laptop with 8 GB of VRAM, where more than half the weights would stream', () => {
    const g = gradeVariant(zimage, zbf16, simulatedMachine('laptop-4060-8gb').profile);
    expect(g.tier).toBe('none');
    expect(g.reason).toMatch(/Needs at least .* GB of GPU memory/);
  });
  it('is Not capable when RAM cannot hold the streamed weights plus a margin, and the reason says how much RAM', () => {
    const small = { ...real, ramTotalMB: 8192, ramFreeMB: 4000 };
    const g = gradeVariant(zimage, zbf16, small);
    expect(g.tier).toBe('none');
    expect(g.reason).toMatch(/GB of system RAM to stream/);
  });
});

describe('staged peak on discrete GPUs', () => {
  it('needs the largest single stage, so dropping the text encoder size changes nothing while diffusion is the peak', () => {
    const hw = simulatedMachine('desk-3090-24gb').profile;
    const g = gradeVariant(zimage, zbf16, hw);
    const noEnc = { ...zimage, variants: [{ ...zbf16, files: zbf16.files.filter((f) => f.role !== 'llm') }] };
    expect(gradeVariant(noEnc, noEnc.variants[0], hw).needMB).toBe(g.needMB);
  });
  it('unified memory still sums the stages', () => {
    const g = gradeVariant(zimage, zbf16, simulatedMachine('m4max-64gb').profile);
    expect(g.needMB).toBeGreaterThan(20 * 1024);
  });
});

describe('streaming outside CUDA', () => {
  for (const backend of ['vulkan', 'rocm'] as const) {
    it(`${backend}: keeps the old rule and says streaming is untested there`, () => {
      const g = gradeVariant(zimage, zbf16, withBackend(real, backend));
      expect(g.tier).toBe('slow');
      expect(g.plan.join(' ')).toMatch(/untested on this backend/);
      expect(g.reason).not.toMatch(/about \d+\.\d GB of the model streams/);
    });
  }
  it('metal: a model past the GPU share of unified memory is slow, untested, and never mentions separate system RAM', () => {
    const big = ManifestSchema.parse({
      ...zimage, id: 'big', common_files: [],
      variants: [{ id: 'x', quality: 1, files: [{ ...zbf16.files[0], bytes: 10 * 1024 ** 3 }] }],
    });
    const g = gradeVariant(big, big.variants[0], simulatedMachine('m3pro-18gb').profile);
    expect(g.tier).toBe('slow');
    expect(g.plan.join(' ')).toMatch(/untested on this backend/);
    expect(`${g.plan.join(' ')} ${g.reason}`).not.toMatch(/system RAM/);
  });
});

describe('measured runs', () => {
  const ok = { modelId: zimage.id, variantId: 'bf16', deviceId: 'gpu0', backend: 'cuda' as const, settingsKey: '', peakMB: 11000, seconds: 111, oom: false, at: '2026-12-08' };
  const hw = simulatedMachine('laptop-4060-8gb').profile;
  it('a successful run on this machine is never Not capable', () => {
    expect(gradeVariant(zimage, zbf16, hw).tier).toBe('none');
    const g = gradeVariant(zimage, zbf16, hw, { measured: ok });
    expect(g.tier).toBe('slow');
    expect(g.basis).toBe('measured');
    expect(g.speed).toEqual({ value: 111, low: 111, high: 111, unit: 's/img' });
  });
  it('a successful run on a CPU-only machine becomes CPU only', () => {
    const cpu = simulatedMachine('cpu-16gb').profile;
    expect(gradeVariant(zimage, zbf16, cpu).tier).toBe('none');
    expect(gradeVariant(zimage, zbf16, cpu, { measured: { ...ok, deviceId: null, backend: 'cpu' } }).tier).toBe('cpu');
  });
  it('a community run does not lift Not capable', () => {
    expect(gradeVariant(zimage, zbf16, hw, { measured: { ...ok, source: 'community', gpu: 'RTX 4060 Laptop' } }).tier).toBe('none');
  });
});

describe('Not capable', () => {
  it('states what it needs above what the machine has, for every catalog model on every profile', () => {
    let seen = 0;
    for (const m of catalog)
      for (const { id, profile } of SIMULATED_MACHINES)
        for (const v of m.variants) {
          const g = gradeVariant(m, v, profile);
          if (g.tier !== 'none') continue;
          seen++;
          const [need, have] = [...g.reason.matchAll(/(\d+\.\d) GB/g)].map((x) => Number(x[1]));
          expect(need, `${m.id}/${v.id} on ${id}: ${g.reason}`).toBeGreaterThan(have);
        }
    expect(seen).toBeGreaterThan(10);
  });
  it('recommends the smallest variant when none can run', () => {
    const r = gradeModel(model('qwen-image-edit-2509'), simulatedMachine('laptop-4060-8gb').profile);
    expect(Object.values(r.grades).every((g) => g.tier === 'none')).toBe(true);
    const smallest = Object.entries(r.grades).sort((a, b) => a[1].needMB - b[1].needMB)[0][0];
    expect(r.recommended).toBe(smallest);
  });
});

describe('usable RAM', () => {
  it('comes from total RAM minus a reserve, not the free-RAM snapshot taken at startup', () => {
    expect(cpuBudgetMB(real)).toBe(Math.round(real.ramTotalMB - Math.max(GRADE.ramReserveMB, real.ramTotalMB * GRADE.ramReserveFraction)));
    const busy = { ...real, ramFreeMB: 2000 };
    for (const m of catalog) for (const v of m.variants) expect(gradeVariant(m, v, busy).tier).toBe(gradeVariant(m, v, real).tier);
  });
});

describe('VAE tiling plan text', () => {
  it('is planned as "VAE tiling on" when streaming and absent when the model fits', () => {
    expect(gradeVariant(zimage, zbf16, real).plan).toContain('VAE tiling on');
    const fits = gradeVariant(zimage, variant(zimage, 'q4_k'), real);
    expect(fits.tier).toBe('best');
    expect(tilingPlanned(fits.plan)).toBe(false);
  });
});

describe('T-016 leftovers', () => {
  it('MoE speeds sit in the range people measure (Qwen3 30B-A3B Q4_K_M on an RTX 3090: about 100-160 tok/s)', () => {
    const g = gradeVariant(model('qwen3-30b-a3b-instruct-2507'), variant(model('qwen3-30b-a3b-instruct-2507'), 'q4_k_m'), simulatedMachine('desk-3090-24gb').profile);
    expect(g.speed!.value).toBeGreaterThan(100);
    expect(g.speed!.value).toBeLessThan(200);
  });
  it('the GPU table has no duplicate keys', () => {
    const keys = GPU_TABLE.map((g) => g.key);
    expect(keys.length).toBe(new Set(keys).size);
  });
  it('an LLM too big for the GPU share of a Mac runs partly on the CPU, not "from system RAM"', () => {
    const g = gradeVariant(model('gpt-oss-20b'), model('gpt-oss-20b').variants[0], simulatedMachine('m3pro-18gb').profile);
    expect(g.tier).toBe('slow');
    expect(`${g.plan.join(' ')} ${g.reason}`).not.toMatch(/system RAM/);
    expect(g.plan.join(' ')).toMatch(/CPU/);
  });
});
