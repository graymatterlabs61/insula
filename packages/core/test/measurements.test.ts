import { simulatedMachine } from './machines.ts';
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { MeasurementFileSchema, measurementsFor, gradeModel, ManifestSchema, pickDevice, type Measurement } from '../src/index.ts';

const file = (gpu: string, backend = 'cuda', seconds = 3.2) => ({
  version: 1, app: 'insula 0.2.0', gpu: { name: gpu, memTotalMB: 8188, backend }, os: 'linux',
  measurements: [{ modelId: 'z-image-turbo', variantId: 'q8_0', settingsKey: '1024x1024', peakMB: 7100, seconds, tokensPerSecond: null, oom: false, at: '2026-12-01T00:00:00Z' }],
});

describe('measurement files', () => {
  it('parses a version 1 file and rejects others', () => {
    expect(MeasurementFileSchema.safeParse(file('NVIDIA GeForce RTX 4060 Laptop GPU')).success).toBe(true);
    expect(MeasurementFileSchema.safeParse({ ...file('x'), version: 2 }).success).toBe(false);
    expect(MeasurementFileSchema.safeParse({ ...file('x'), extra: true }).success).toBe(false);
  });

  it('matches by GPU model and backend only', () => {
    const d = pickDevice(simulatedMachine('laptop-4060-8gb').profile)!;
    const files = [file('NVIDIA GeForce RTX 4060 Laptop GPU'), file('NVIDIA GeForce RTX 4060 Laptop GPU', 'vulkan'), file('NVIDIA GeForce RTX 3060')].map((f) => MeasurementFileSchema.parse(f));
    const ms = measurementsFor(files, d);
    expect(ms).toHaveLength(1);
    expect(ms[0].source).toBe('community');
    expect(ms[0].deviceId).toBe(d.id);
    expect(measurementsFor(files, null)).toEqual([]);
  });

  it('local beats community and the reason names the source', () => {
    const m = ManifestSchema.parse(parse(readFileSync(new URL('../../../catalog/z-image-turbo.yaml', import.meta.url), 'utf8')));
    const hw = simulatedMachine('laptop-4060-8gb').profile;
    const d = pickDevice(hw)!;
    const community: Measurement[] = measurementsFor([MeasurementFileSchema.parse(file(d.name, d.backend, 3.2))], d);
    const g1 = gradeModel(m, hw, community).grades.q8_0;
    expect(g1.basis).toBe('measured');
    expect(g1.reason).toMatch(/community/);
    expect(g1.speed?.value).toBe(3.2);
    const local: Measurement = { ...community[0], source: 'local', seconds: 5.5, at: '2026-11-01T00:00:00Z' };
    const g2 = gradeModel(m, hw, [...community, local]).grades.q8_0;
    expect(g2.speed?.value).toBe(5.5);
    expect(g2.reason).toMatch(/this machine/);
  });
});
