import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ModelManifest } from '@graymatterlabs/core';
import { openDb } from '../src/db.ts';
import { SafetyGate, type Classifier } from '../src/safety/gate.ts';
import { PACK_FILES } from '../src/safety/onnx.ts';

type Scores = { nsfw: number; minor: number; face: boolean };
function setup(scores: Scores, o: { pack?: boolean; load?: (dir: string) => Promise<Classifier> } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'insula-gate-'));
  const models = join(home, 'models');
  if (o.pack ?? true) {
    for (const f of PACK_FILES) {
      mkdirSync(dirname(join(models, 'safety', f.path)), { recursive: true });
      writeFileSync(join(models, 'safety', f.path), '');
    }
  }
  const c: Classifier = { nsfw: async () => scores.nsfw, apparentMinor: async () => scores.minor, hasPhotographicFace: async () => scores.face };
  return new SafetyGate({ modelsDir: () => models, db: openDb(join(home, 'g.db')), classifier: o.load ? null : c, load: o.load, released: true });
}
const img = Buffer.from('png');
const unfiltered = { content: 'unfiltered', modality: 'image' } as ModelManifest;

describe('SafetyGate postflight', () => {
  it('discards explicit output with an apparent minor', async () => {
    const g = setup({ nsfw: 0.95, minor: 0.6, face: false });
    g.setAdult(true, true);
    await expect(g.postflight([img], {})).rejects.toMatchObject({ code: 'minor_sexual' });
  });
  it('discards explicit edits of a photo with a real face', async () => {
    const g = setup({ nsfw: 0.9, minor: 0, face: true });
    g.setAdult(true, true);
    await expect(g.postflight([img], { inputImage: img })).rejects.toMatchObject({ code: 'explicit_photo_edit' });
  });
  it('keeps lawful adult output', async () => {
    const g = setup({ nsfw: 0.9, minor: 0.01, face: false });
    g.setAdult(true, true);
    expect(await g.postflight([img], {})).toHaveLength(1);
  });
  it('checks Unfiltered model output even with adult mode off', async () => {
    const g = setup({ nsfw: 0.95, minor: 0.6, face: false });
    await expect(g.postflight([img], { manifest: unfiltered })).rejects.toMatchObject({ code: 'minor_sexual' });
    expect(await g.postflight([img], {})).toHaveLength(1);
  });
  it('fails closed: no pack means adult mode cannot be enabled', () => {
    const g = setup({ nsfw: 0, minor: 0, face: false }, { pack: false });
    expect(() => g.setAdult(true, true)).toThrow(/Safety Pack/);
    expect(g.status().missing).toEqual(['content classifier', 'apparent-age model', 'face detector']);
  });
  it('fails closed: a pack that does not load keeps adult mode off and discards Unfiltered output', async () => {
    const g = setup({ nsfw: 0, minor: 0, face: false }, { load: async () => { throw new Error('onnxruntime-node is not installed'); } });
    await g.ready();
    expect(g.status()).toMatchObject({ packInstalled: false, adultAvailable: false, reason: expect.stringMatching(/did not load: onnxruntime/) });
    expect(() => g.setAdult(true, true)).toThrow(/did not load/);
    await expect(g.postflight([img], { manifest: unfiltered })).rejects.toMatchObject({ code: 'safety_unavailable' });
  });
  it('loads the pack from the models folder it is given', async () => {
    let from = '';
    const ok: Classifier = { nsfw: async () => 0, apparentMinor: async () => 0, hasPhotographicFace: async () => false };
    const g = setup({ nsfw: 0, minor: 0, face: false }, { load: async (dir) => ((from = dir), ok) });
    await g.ready();
    expect(from).toMatch(/models[\\/]safety$/);
    expect(g.status().adultAvailable).toBe(true);
  });
  it('requires the 18+ confirmation', () => {
    const g = setup({ nsfw: 0, minor: 0, face: false });
    expect(() => g.setAdult(true, false)).toThrow(/18/);
  });
});

describe('SafetyGate per-job Normal view', () => {
  const video = { content: 'filtered', modality: 'video' } as ModelManifest;
  const unfilteredVideo = { content: 'unfiltered', modality: 'video' } as ModelManifest;
  it('a Normal job (adult: false) runs under normal rules while adult mode is on', async () => {
    const g = setup({ nsfw: 0.95, minor: 0.6, face: false });
    g.setAdult(true, true);
    expect(() => g.preflight({ prompt: 'waves on a beach', hasInputImage: false, manifest: video, adult: false })).not.toThrow();
    expect(() => g.preflight({ prompt: 'nude', hasInputImage: true, manifest: null, adult: false })).toThrow();
    expect(await g.postflight([img], { adult: false })).toHaveLength(1);
    expect(g.adultFor({ adult: false })).toBe(false);
  });
  it('an 18+ job cannot make video, and a job cannot widen adult mode', () => {
    const g = setup({ nsfw: 0, minor: 0, face: false });
    expect(g.adultFor({ adult: true })).toBe(false);
    g.setAdult(true, true);
    expect(g.adultFor({})).toBe(true);
    expect(() => g.preflight({ prompt: 'waves', hasInputImage: false, manifest: video, adult: true })).toThrow(/18\+ video/);
  });
  it('Unfiltered video models are blocked: their frames cannot be checked', () => {
    const g = setup({ nsfw: 0, minor: 0, face: false });
    expect(() => g.preflight({ prompt: 'waves', hasInputImage: false, manifest: unfilteredVideo })).toThrow(/Unfiltered video/);
  });
});
