import { simulatedMachine } from '../../../packages/core/test/machines.ts';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ManifestSchema } from '@graymatterlabs/core';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { buildApp } from '../src/app.ts';
import { openDb } from '../src/db.ts';
import { EventBus } from '../src/events.ts';
import { Downloader } from '../src/downloads/download.ts';

const tmp: string[] = [];
const mk = (p = 'insula-v03-') => {
  const d = mkdtempSync(join(tmpdir(), p));
  tmp.push(d);
  return d;
};
const home = mk();
const PORT = 7480;
const host = `localhost:${PORT}`;
let app: Awaited<ReturnType<typeof buildApp>>;
let cookie = '';
const H = () => ({ host, cookie, origin: `http://${host}` });
beforeAll(async () => {
  app = await buildApp({ home, port: PORT, probe: false, webDist: null as never, context: { hardware: simulatedMachine('desk-3090-24gb').profile } });
  cookie = String((await app.inject({ method: 'GET', url: '/', headers: { host } })).headers['set-cookie']).split(';')[0];
});
const dbs: Array<ReturnType<typeof openDb>> = [];
const db = (file: string) => {
  const d = openDb(file);
  dbs.push(d);
  return d;
};
// Close the app and every SQLite handle first: Windows will not delete an open file.
afterAll(async () => {
  await app.close();
  dbs.forEach((d) => d.close());
  tmp.forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const patch = (payload: Record<string, unknown>) => app.inject({ method: 'PATCH', url: '/api/settings', headers: H(), payload });

describe('folder locations', () => {
  it('moves new downloads and outputs to chosen folders', async () => {
    const models = join(mk(), 'My Models');
    const outputs = join(mk(), 'Renders');
    const r = await patch({ modelsDir: models, outputsDir: outputs });
    expect(r.statusCode, r.body).toBe(200);
    const s = (await app.inject({ method: 'GET', url: '/api/settings', headers: H() })).json();
    expect(s.modelsDir).toBe(models);
    expect(s.outputsDir).toBe(outputs);
    expect(existsSync(join(models, 'loras'))).toBe(true);
    const roots = (await app.inject({ method: 'GET', url: '/api/folders', headers: H() })).json().roots as Array<{ path: string; source: string }>;
    expect(roots[0]).toMatchObject({ path: models, source: 'Insula' });
    await patch({ modelsDir: null, outputsDir: null });
  });

  it('refuses relative, file and unwritable folder paths', async () => {
    const file = join(mk(), 'a.txt');
    writeFileSync(file, 'x');
    for (const bad of ['relative/models', file, join(file, 'inside')]) {
      const r = await patch({ modelsDir: bad });
      expect(r.statusCode, bad).toBe(400);
    }
    expect((await app.inject({ method: 'GET', url: '/api/settings', headers: H() })).json().modelsDir).toBe(join(home, 'models'));
  });

  it('lists only directories and needs a session', async () => {
    const d = mk();
    mkdirSync(join(d, 'sub'));
    mkdirSync(join(d, '.hidden'));
    writeFileSync(join(d, 'f.txt'), 'x');
    const r = await app.inject({ method: 'GET', url: `/api/fs/dirs?path=${encodeURIComponent(d)}`, headers: H() });
    expect(r.statusCode).toBe(200);
    expect(r.json().dirs.map((x: { name: string }) => x.name)).toEqual(['sub']);
    expect(r.json().roots.length).toBeGreaterThan(0);
    expect((await app.inject({ method: 'GET', url: `/api/fs/dirs?path=${encodeURIComponent(d)}`, headers: { host } })).statusCode).toBe(401);
  });

  it('a download started before a folder change finishes where it started', async () => {
    const body = Buffer.from('x'.repeat(256));
    const base = ManifestSchema.parse(parse(readFileSync(new URL('../../../catalog/realesrgan-x4plus.yaml', import.meta.url), 'utf8')));
    const m = ManifestSchema.parse({ ...base, id: 'tiny', gated: false, common_files: [], variants: [{ ...base.variants[0], id: 'v', files: [{ ...base.variants[0].files[0], path: 'tiny.bin', bytes: body.length, sha256: undefined, dest: 'upscale_models' }] }] });
    let dir = mk();
    const first = dir;
    const h2 = mk();
    const dl = new Downloader({ home: h2, modelsDir: () => dir, db: db(join(h2, 'd.db')), bus: new EventBus(), catalog: () => [m], onDone: async () => {}, fetchImpl: (async () => {
      dir = mk();
      await new Promise((r) => setTimeout(r, 20));
      return new Response(body);
    }) as typeof fetch });
    dl.start('tiny', 'v');
    for (let i = 0; i < 100 && dl.list()[0].status !== 'done'; i++) await new Promise((r) => setTimeout(r, 10));
    expect(existsSync(join(first, 'upscale_models', 'tiny.bin'))).toBe(true);
  });
});

describe('bots', () => {
  it('stores bots and refuses bad ones', async () => {
    expect((await patch({ bots: [{ id: 'b1', name: 'Editor', instructions: 'Tighten my writing.' }] })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/settings', headers: H() })).json().bots).toEqual([{ id: 'b1', name: 'Editor', instructions: 'Tighten my writing.' }]);
    expect((await patch({ bots: [{ id: 'b2', name: '', instructions: 'x' }] })).statusCode).toBe(400);
    expect((await patch({ bots: [{ id: 'b3', name: 'Long', instructions: 'x'.repeat(9000) }] })).statusCode).toBe(400);
  });
});

