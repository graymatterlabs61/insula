import { simulatedMachine } from '../../../packages/core/test/machines.ts';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.ts';
import type { FoundFolder } from '../src/library/sources.ts';
import { ggufBytes } from './gguf-fixture.ts';

const tmp = mkdtempSync(join(tmpdir(), 'insula-v04-'));
const home = join(tmp, 'home');
const lms = join(tmp, 'lmstudio', 'models');
const comfy = join(tmp, 'ComfyUI', 'models');
const PORT = 7481;
const host = `localhost:${PORT}`;
let app: Awaited<ReturnType<typeof buildApp>>;
let cookie = '';
const H = () => ({ host, cookie, origin: `http://${host}` });
const found: FoundFolder[] = [
  { app: 'LM Studio', path: lms, kind: 'folder', category: 'llm', only: ['gguf'], llmOnly: true, via: 'default folder' },
  { app: 'ComfyUI', path: comfy, kind: 'folder', via: 'default folder' },
];

beforeAll(async () => {
  mkdirSync(join(lms, 'pub', 'repo'), { recursive: true });
  writeFileSync(join(lms, 'pub', 'repo', 'Tiny-Q4_K_M.gguf'), ggufBytes({
    meta: {
      'general.architecture': 'llama', 'general.name': 'Tiny Llama', 'general.size_label': '1B', 'general.file_type': { u32: 15 },
      'llama.block_count': { u32: 16 }, 'llama.context_length': { u32: 8192 }, 'llama.embedding_length': { u32: 2048 },
      'llama.attention.head_count': { u32: 32 }, 'llama.attention.head_count_kv': { u32: 8 }, 'tokenizer.ggml.model': 'gpt2', 'tokenizer.chat_template': 'x',
    },
    tensors: [],
  }));
  mkdirSync(join(comfy, 'loras'), { recursive: true });
  app = await buildApp({ home, port: PORT, probe: false, webDist: null as never, context: { hardware: simulatedMachine('laptop-4060-8gb').profile }, findApps: () => found });
  cookie = String((await app.inject({ method: 'GET', url: '/', headers: { host } })).headers['set-cookie']).split(';')[0];
  await app.ctx.library.scan();
});
afterAll(async () => {
  await app.close();
  rmSync(tmp, { recursive: true, force: true });
});

const catalog = async () => (await app.inject({ method: 'GET', url: '/api/catalog', headers: H() })).json().models as Array<{ manifest: { id: string; name: string }; installed: Record<string, boolean>; local?: { app: string; path: string }; grades: Record<string, { tier: string }> }>;

describe('models from other apps over the API', () => {
  it('lists them in the catalog with their app and path, installed and graded', async () => {
    const tiny = (await catalog()).find((m) => m.manifest.name === 'Tiny Llama')!;
    expect(tiny.local).toEqual({ app: 'LM Studio', path: join(lms, 'pub', 'repo', 'Tiny-Q4_K_M.gguf') });
    expect(tiny.installed).toEqual({ local: true });
    expect(tiny.grades.local.tier).toBe('best');
  });

  it('routes a chat to its file on disk', async () => {
    const id = (await catalog()).find((m) => m.manifest.name === 'Tiny Llama')!.manifest.id;
    const r = await app.inject({ method: 'POST', url: '/api/chat', headers: H(), payload: { modelId: id, messages: [{ role: 'user', content: 'hi' }] } });
    // Resolved and handed to llama-server; no engine binary in tests, so it stops there.
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('"code":"missing"');
  });


  it('reports the apps it found in the library summary', async () => {
    const lib = (await app.inject({ method: 'GET', url: '/api/library', headers: H() })).json();
    expect(lib.summary.found.map((f: { app: string; models: number }) => [f.app, f.models])).toEqual([['LM Studio', 1], ['ComfyUI', 0]]);
    expect(lib.notUsable).toEqual([]);
  });

  it('turns one app off and back on from Settings', async () => {
    let r = await app.inject({ method: 'PATCH', url: '/api/settings', headers: H(), payload: { hiddenApps: ['LM Studio'] } });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().hiddenApps).toEqual(['LM Studio']);
    await app.ctx.library.scan();
    expect((await catalog()).some((m) => m.manifest.name === 'Tiny Llama')).toBe(false);
    r = await app.inject({ method: 'PATCH', url: '/api/settings', headers: H(), payload: { hiddenApps: [] } });
    await app.ctx.library.scan();
    expect((await catalog()).some((m) => m.manifest.name === 'Tiny Llama')).toBe(true);
  });

  it('turns the whole search off, and refuses bad values', async () => {
    expect((await app.inject({ method: 'PATCH', url: '/api/settings', headers: H(), payload: { findOtherApps: 'yes' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PATCH', url: '/api/settings', headers: H(), payload: { hiddenApps: [1] } })).statusCode).toBe(400);
    const r = await app.inject({ method: 'PATCH', url: '/api/settings', headers: H(), payload: { findOtherApps: false } });
    expect(r.json().findOtherApps).toBe(false);
    await app.ctx.library.scan();
    expect((await app.inject({ method: 'GET', url: '/api/settings', headers: H() })).json()).toMatchObject({ findOtherApps: false, hiddenApps: [] });
    expect((await catalog()).some((m) => m.manifest.name === 'Tiny Llama')).toBe(false);
    await app.inject({ method: 'PATCH', url: '/api/settings', headers: H(), payload: { findOtherApps: true } });
  });

  it('hands the image engine the ComfyUI folder but not the LM Studio one', () => {
    expect(app.ctx.library.sdDirs()).toEqual([join(home, 'models'), comfy]);
  });
});
