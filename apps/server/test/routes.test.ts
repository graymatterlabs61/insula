import { simulatedMachine } from '../../../packages/core/test/machines.ts';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildApp } from '../src/app.ts';

const home = mkdtempSync(join(tmpdir(), 'insula-routes-'));
const PORT = 7472;
const host = `localhost:${PORT}`;
let app: Awaited<ReturnType<typeof buildApp>>;
let cookie = '';
const H = () => ({ host, cookie, origin: `http://${host}` });

beforeAll(async () => {
  app = await buildApp({ home, port: PORT, probe: false, webDist: null as never, context: { hardware: simulatedMachine('desk-3090-24gb').profile } });
  const r = await app.inject({ method: 'GET', url: '/', headers: { host } });
  cookie = String(r.headers['set-cookie']).split(';')[0];
});
afterAll(async () => {
  await app.close();
  rmSync(home, { recursive: true, force: true });
});

const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url, headers: H(), payload: payload as object });
const get = (url: string) => app.inject({ method: 'GET', url, headers: H() });

describe('catalog routes', () => {
  it('grades every model for this machine', async () => {
    const r = (await get('/api/catalog')).json();
    expect(r.models.length).toBeGreaterThanOrEqual(20);
    const z = r.models.find((x: any) => x.manifest.id === 'z-image-turbo');
    expect(z.grades[z.recommended].tier).toMatch(/best|good/);
  });
  it('reports hardware with the chosen device and budget', async () => {
    const r = (await get('/api/hardware')).json();
    expect(r.device.name).toBe('NVIDIA GeForce RTX 3090');
    expect(r.budgetMB).toBe(23500);
  });
});

describe('jobs', () => {
  it('refuses minor sexual prompts before anything runs or is written', async () => {
    const before = (await get('/api/outputs')).json().outputs.length;
    const r = await post('/api/jobs', { mode: 'generate', modelId: 'z-image-turbo', prompt: 'nude teen', width: 32, height: 32 });
    expect(r.statusCode).toBe(422);
    expect(r.json().code).toBe('minor_sexual');
    await app.ctx.queue.idle();
    expect((await get('/api/outputs')).json().outputs.length).toBe(before);
  });

  it('needs the Safety Pack to edit images with an Unfiltered model', async () => {
    const tiny = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const r = await post('/api/jobs', { mode: 'transform', modelId: 'chroma1-hd', prompt: 'a castle', initImage: tiny });
    expect(r.statusCode).toBe(409);
    expect(r.json().code).toBe('needs_safety_pack');
    const ok = await post('/api/jobs', { mode: 'edit', modelId: 'qwen-image-edit-2509', prompt: 'remove the cup', initImage: tiny, width: 32, height: 32, steps: 1 });
    // Past the safety gate; the model just isn't downloaded here.
    expect(ok.json().code).toBe('not_installed');
  });

  it('refuses roadmap models with the release they arrive in', async () => {
    const r = await post('/api/jobs', { mode: 'generate', modelId: 'hunyuan3d-2.1', prompt: 'x' });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/v1\.2/);
  });

  it('blocks path traversal in the files route', async () => {
    const r = await get('/api/files/outputs/..%2F..%2Finsula.db');
    expect([403, 404]).toContain(r.statusCode);
  });
});

describe('settings and safety', () => {
  it('will not enable adult mode without the Safety Pack and says why', async () => {
    const r = await post('/api/settings/adult', { enabled: true, confirmAdult: true });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/Safety Pack/);
    expect((await get('/api/settings')).json().safety.adultEnabled).toBe(false);
  });
  it('masks the HF token', async () => {
    await app.inject({ method: 'PATCH', url: '/api/settings', headers: H(), payload: { hfToken: 'hf_abcdefghijklmnop' } });
    expect((await get('/api/settings')).json().hfToken).toBe('hf_...mnop');
  });
  it('turns the online model list check off and on', async () => {
    expect((await get('/api/settings')).json().onlineModels).toBe(true);
    const off = await app.inject({ method: 'PATCH', url: '/api/settings', headers: H(), payload: { onlineModels: false } });
    expect(off.statusCode).toBe(200);
    expect(off.json().onlineModels).toBe(false);
    expect((await get('/api/settings')).json().onlineModels).toBe(false);
    const bad = await app.inject({ method: 'PATCH', url: '/api/settings', headers: H(), payload: { onlineModels: 'no' } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().message).toBe('onlineModels must be true or false.');
    await app.inject({ method: 'PATCH', url: '/api/settings', headers: H(), payload: { onlineModels: true } });
    expect((await get('/api/settings')).json().onlineModels).toBe(true);
  });
  it('the Hugging Face shelf is empty and quiet with the online switch off', async () => {
    await app.inject({ method: 'PATCH', url: '/api/settings', headers: H(), payload: { onlineModels: false } });
    const r = await get('/api/library/hf');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ models: [], error: null });
    expect((await get('/api/library/hf?q=qwen%20coder')).json()).toEqual({ models: [], error: null });
    const dl = await post('/api/library/hf/download', { modelId: 'hf-x--y', variantId: 'q4_k_m' });
    expect(dl.statusCode).toBe(400);
    expect(dl.json().error).toBe('Hugging Face no longer has this file. Refresh Library and try again.');
    await app.inject({ method: 'PATCH', url: '/api/settings', headers: H(), payload: { onlineModels: true } });
  });
  it('INSULA_CATALOG_FEED=off also keeps the Hugging Face shelf offline', async () => {
    const offHome = mkdtempSync(join(tmpdir(), 'insula-feed-off-'));
    const offHost = 'localhost:7490';
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const off = await buildApp({ home: offHome, port: 7490, probe: false, webDist: null as never, catalogFeed: null, context: { hardware: simulatedMachine('desk-3090-24gb').profile } });
    try {
      const c = String((await off.inject({ method: 'GET', url: '/', headers: { host: offHost } })).headers['set-cookie']).split(';')[0];
      const r = await off.inject({ method: 'GET', url: '/api/library/hf', headers: { host: offHost, cookie: c, origin: `http://${offHost}` } });
      expect(r.json()).toEqual({ models: [], error: null });
      expect(fetchSpy.mock.calls.filter(([u]) => String(u).includes('huggingface.co'))).toEqual([]);
    } finally {
      fetchSpy.mockRestore();
      await off.close();
      rmSync(offHome, { recursive: true, force: true });
    }
  });
});

describe('unfiltered models', () => {
  it('locks unfiltered image models without the Safety Pack and gates unfiltered chat behind 18+', async () => {
    const r = await post('/api/jobs', { mode: 'generate', modelId: 'chroma1-hd', prompt: 'a castle' });
    expect(r.statusCode).toBe(409);
    expect(r.json().code).toBe('needs_safety_pack');
    const c = await post('/api/chat', { modelId: 'qwen3-8b-abliterated', messages: [{ role: 'user', content: 'hi' }] });
    expect(c.statusCode).toBe(409);
    expect(c.json().error).not.toMatch(/not installed/);
    expect((await post('/api/settings/unfiltered', { enabled: true })).statusCode).toBe(400);
    expect((await post('/api/settings/unfiltered', { enabled: true, confirmAdult: true })).json().showUnfiltered).toBe(true);
    const ok = await post('/api/chat', { modelId: 'qwen3-8b-abliterated', messages: [{ role: 'user', content: 'hi' }] });
    expect(ok.json().error).toMatch(/not installed/);
  });

  it('an Unfiltered LoRA makes any model Unfiltered, so it needs the Safety Pack', async () => {
    const loras = join(home, 'models', 'loras');
    const lora = (name: string) => {
      const json = Buffer.from(JSON.stringify({ __metadata__: { base_model: 'OpenMOSS-Team/MOSS-Image-SFT' }, 'diffusion_model.layers.0.proj.q.lora_A.weight': { dtype: 'F16', shape: [1], data_offsets: [0, 2] } }));
      const len = Buffer.alloc(8);
      len.writeBigUInt64LE(BigInt(json.length));
      writeFileSync(join(loras, name), Buffer.concat([len, json, Buffer.alloc(2)]));
      return join(loras, name);
    };
    mkdirSync(loras, { recursive: true });
    const nsfw = lora('MOSS-Image-NSFW-Uncensored-LoRA.safetensors');
    const clean = lora('moss-style.safetensors');
    await app.ctx.library.scan();
    const job = (path: string) => post('/api/jobs', { mode: 'generate', modelId: 'moss-image', prompt: 'a castle', loras: [{ path, weight: 0.8 }] });
    const r = await job(nsfw);
    expect(r.statusCode).toBe(409);
    expect(r.json().code).toBe('needs_safety_pack');
    // The same model with a clean LoRA gets past the gate; it just isn't downloaded here.
    expect((await job(clean)).json().code).toBe('not_installed');
  });
});
