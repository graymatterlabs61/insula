import { simulatedMachine } from '../../../packages/core/test/machines.ts';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ManifestSchema, gradeModel } from '@graymatterlabs/core';
import { buildApp } from '../src/app.ts';

const tmp = mkdtempSync(join(tmpdir(), 'insula-voice-'));
const PORT = 7483;
const host = `localhost:${PORT}`;
let app: Awaited<ReturnType<typeof buildApp>>;
let cookie = '';
const H = () => ({ host, cookie, origin: `http://${host}` });
const hw = simulatedMachine('laptop-4060-8gb').profile;

beforeAll(async () => {
  app = await buildApp({ home: join(tmp, 'home'), port: PORT, probe: false, webDist: null as never, context: { hardware: hw } });
  cookie = String((await app.inject({ method: 'GET', url: '/', headers: { host } })).headers['set-cookie']).split(';')[0];
});
afterAll(async () => {
  await app.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe('speech to text', () => {
  it('ASR manifests are audio models graded like LLMs', () => {
    for (const id of ['qwen3-asr-1.7b', 'qwen3-asr-0.6b']) {
      const m = ManifestSchema.parse(parse(readFileSync(new URL(`../../../catalog/${id}.yaml`, import.meta.url), 'utf8')));
      expect(m.modality).toBe('audio');
      expect(m.tasks).toEqual(['asr']);
      const g = gradeModel(m, hw, []);
      expect(g.grades.q8_0.needMB).toBeGreaterThan(1000);
      expect(g.grades.q8_0.tier).not.toBe('none');
    }
  });

  it('rejects a body that is not base64 audio', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/transcribe', headers: H(), payload: { audio: 'not base64!' } });
    expect(r.statusCode).toBe(400);
  });

  it('chat never picks an ASR model', async () => {
    const c = await app.inject({ method: 'POST', url: '/api/chat', headers: H(), payload: { modelId: 'qwen3-asr-1.7b', messages: [{ role: 'user', content: 'hi' }] } });
    expect(c.statusCode).toBe(409);
  });
});
