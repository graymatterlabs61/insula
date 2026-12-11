import { simulatedMachine } from '../../../packages/core/test/machines.ts';
import { describe, it, expect, afterAll } from 'vitest';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { ManifestSchema } from '@graymatterlabs/core';
import { buildApp } from '../src/app.ts';
import { openDb } from '../src/db.ts';
import { EventBus } from '../src/events.ts';
import { SafetyGate, type Classifier } from '../src/safety/gate.ts';
import { Supervisor } from '../src/engines/supervisor.ts';
import { SdAdapter, matchFileId } from '../src/engines/sd.ts';
import { Downloader } from '../src/downloads/download.ts';
import { installEngine, type Lockfile } from '../src/engines/lock.ts';
import { Library } from '../src/library/service.ts';

const tmp: string[] = [];
const mk = (p = 'insula-minor-') => {
  const d = mkdtempSync(join(tmpdir(), p));
  tmp.push(d);
  return d;
};
const dbs: Array<ReturnType<typeof openDb>> = [];
const db = (file: string) => {
  const d = openDb(file);
  dbs.push(d);
  return d;
};
// Close SQLite handles first: Windows will not delete an open file.
afterAll(() => {
  dbs.forEach((d) => d.close());
  tmp.forEach((d) => rmSync(d, { recursive: true, force: true }));
});
const manifest = (id: string) => ManifestSchema.parse(parse(readFileSync(new URL(`../../../catalog/${id}.yaml`, import.meta.url), 'utf8')));
const clean: Classifier = { nsfw: async () => 0, apparentMinor: async () => 0, hasPhotographicFace: async () => false };

describe('v0.1 deferred minors', () => {
  it('1. video in adult mode fails closed without a frame classifier', () => {
    const home = mk();
    for (const f of ['model_fp16.onnx', 'age/model_fp16.onnx', 'face/version-RFB-320.onnx']) {
      mkdirSync(dirname(join(home, 'models', 'safety', f)), { recursive: true });
      writeFileSync(join(home, 'models', 'safety', f), '');
    }
    const g = new SafetyGate({ modelsDir: () => join(home, 'models'), db: db(join(home, 'g.db')), classifier: clean, released: true });
    g.setAdult(true, true);
    expect(() => g.preflight({ prompt: 'waves on a beach', hasInputImage: false, manifest: manifest('wan2.2-ti2v-5b') })).toThrow(/video/i);
    expect(() => g.preflight({ prompt: 'waves on a beach', hasInputImage: false, manifest: manifest('z-image-turbo') })).not.toThrow();
  });

  it('2. engine crash message includes the log tail and an OOM crash is recorded as OOM', async () => {
    const home = mk();
    const script = join(home, 'crash.mjs');
    writeFileSync(script, `console.error('ggml_cuda_init: found 1 CUDA device'); console.error('CUDA error: out of memory'); process.exit(3);`);
    const s = new Supervisor({ name: 'sd', bin: process.execPath, args: () => [script], healthPath: '/', logFile: join(home, 'sd.log'), maxRestarts: 0, healthTimeoutMs: 3000 });
    await expect(s.start()).rejects.toThrow();
    expect(s.status().message).toMatch(/out of memory/);
    const stub = { onExit: () => () => {}, logTail: () => 'CUDA error: out of memory', start: async () => {} } as unknown as Supervisor;
    const sd = new SdAdapter({ url: 'http://127.0.0.1:9', supervisor: stub, pollMs: 5 });
    const err = await sd.generate({ kind: 'img', manifestId: 'z', variantId: 'q8', recipe: 'z', prompt: 'x', width: 64, height: 64, steps: 1, cfg: 1, seed: 1, files: {} }, () => {}, new AbortController().signal).catch((e) => e);
    expect(err.code).toBe('oom');
  });

  it('2b. an out-of-memory job runs once more with VAE tiling, like ComfyUI', async () => {
    const tiling: boolean[] = [];
    const srv = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        if (req.url === '/sdcpp/v1/model-files') return res.end(JSON.stringify({ files: [] }));
        if (req.url === '/sdcpp/v1/img_gen') {
          tiling.push(JSON.parse(body).vae_tiling_params.enabled);
          return res.end(JSON.stringify({ id: String(tiling.length) }));
        }
        const first = req.url === '/sdcpp/v1/jobs/1';
        res.end(JSON.stringify(first ? { status: 'failed', error: { message: 'CUDA error: out of memory' } } : { status: 'completed', result: { images: [{ b64_json: 'aGk=' }] } }));
      });
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const sd = new SdAdapter({ url: `http://127.0.0.1:${(srv.address() as { port: number }).port}`, pollMs: 5 });
    const req = { kind: 'img' as const, manifestId: 'z', variantId: 'q8', recipe: 'z', prompt: 'x', width: 64, height: 64, steps: 1, cfg: 1, seed: 1, files: {} };
    const out = await sd.generate(req, () => {}, new AbortController().signal).finally(() => srv.close());
    expect(tiling).toEqual([false, true]);
    expect(out.images[0].toString()).toBe('hi');
  });

  it('3. ambiguous file names resolve by root, or fail with a clear message', () => {
    const files = [
      { id: '@a/vae/ae.safetensors', name: 'ae.safetensors', category: 'vae', root: '/home/n/Insula/models', relative_path: 'vae/ae.safetensors' },
      { id: '@b/vae/ae.safetensors', name: 'ae.safetensors', category: 'vae', root: '/home/n/ComfyUI/models', relative_path: 'vae/ae.safetensors' },
    ];
    expect(matchFileId('/home/n/ComfyUI/models/vae/ae.safetensors', files)).toBe('@b/vae/ae.safetensors');
    expect(() => matchFileId('/mnt/other/vae/ae.safetensors', files)).toThrow(/more than one/);
  });

  describe('4. downloads', () => {
    const body = Buffer.from('0123456789abcdef'.repeat(64));
    const sha = createHash('sha256').update(body).digest('hex');
    const setup = (fetchImpl: typeof fetch) => {
      const home = mk();
      const base = manifest('realesrgan-x4plus');
      const m = ManifestSchema.parse({
        ...base, id: 'tiny', name: 'Tiny', gated: false, common_files: [],
        variants: [{ ...base.variants[0], id: 'fp16', files: [{ ...base.variants[0].files[0], role: 'model', repo: 'o/r', revision: 'abc123', path: 'tiny.safetensors', bytes: body.length, sha256: sha, dest: 'upscale_models' }] }],
      });
      const dl = new Downloader({ home, db: db(join(home, 'd.db')), bus: new EventBus(), catalog: () => [m], onDone: async () => {}, fetchImpl });
      return { home, dl, dir: join(home, 'models', 'upscale_models') };
    };
    const until = async (dl: Downloader) => {
      for (let i = 0; i < 200 && dl.list().some((d) => d.status === 'running' || d.status === 'queued'); i++) await new Promise((r) => setTimeout(r, 10));
      return dl.list()[0];
    };

    it('a complete .part is verified and renamed without a request', async () => {
      let calls = 0;
      const { dl, dir } = setup((async () => (calls++, new Response(body))) as typeof fetch);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'tiny.safetensors.part'), body);
      dl.start('tiny', 'fp16');
      expect((await until(dl)).status).toBe('done');
      expect(calls).toBe(0);
      expect(existsSync(join(dir, 'tiny.safetensors'))).toBe(true);
    });

    it('HTTP 416 restarts the download once, and revision pins the URL', async () => {
      const urls: string[] = [];
      const { dl, dir } = setup((async (u: string, init: RequestInit) => {
        urls.push(u);
        return (init.headers as Record<string, string>).range ? new Response('', { status: 416 }) : new Response(body);
      }) as typeof fetch);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'tiny.safetensors.part'), Buffer.from('junk'));
      dl.start('tiny', 'fp16');
      expect((await until(dl)).status).toBe('done');
      expect(urls).toHaveLength(2);
      expect(urls[0]).toContain('/resolve/abc123/');
      expect(readFileSync(join(dir, 'tiny.safetensors')).equals(body)).toBe(true);
    });

    it('manifest dest cannot leave the models folder', () => {
      const base = manifest('realesrgan-x4plus');
      for (const dest of ['../../outside', '/etc', 'upscale_models/../../x', 'C:\\\\Windows']) {
        const bad = { ...base, variants: base.variants.map((v) => ({ ...v, files: v.files.map((f) => ({ ...f, dest })) })) };
        expect(ManifestSchema.safeParse(bad).success, dest).toBe(false);
      }
    });

    it('every catalog file is pinned to a commit', () => {
      const dir = new URL('../../../catalog/', import.meta.url);
      for (const n of readdirSync(dir).filter((x) => x.endsWith('.yaml'))) {
        const m = ManifestSchema.parse(parse(readFileSync(new URL(n, dir), 'utf8')));
        for (const v of m.variants) for (const f of [...(m.common_files ?? []), ...v.files]) expect(f.revision, `${n} ${f.path}`).toMatch(/^[0-9a-f]{40}$/);
      }
    });
  });

  it('5. engine assets without a checksum are refused', async () => {
    const lock: Lockfile = { generatedAt: null, engines: { llama: { version: 'b1', repo: 'x/y', assets: { 'linux-x64-cpu': { url: 'https://example.com/a.zip', sha256: null, name: 'a.zip' } } } as never, sd: { version: null, repo: 'x/z', assets: {} } as never } };
    await expect(installEngine(mk(), lock, 'llama', 'linux-x64-cpu')).rejects.toThrow(/checksum/i);
  });

  it('6. files route answers 404 for a directory', async () => {
    const home = mk();
    mkdirSync(join(home, 'outputs', '2026-12-07'), { recursive: true });
    const app = await buildApp({ home, port: 7479, probe: false, webDist: null as never, context: { hardware: simulatedMachine('desk-3090-24gb').profile } });
    const host = 'localhost:7479';
    const cookie = String((await app.inject({ method: 'GET', url: '/', headers: { host } })).headers['set-cookie']).split(';')[0];
    expect((await app.inject({ method: 'GET', url: '/api/files/outputs/2026-12-07', headers: { host, cookie } })).statusCode).toBe(404);
    await app.close();
  });

  it('7. adopt stores a normalized real path and ignores duplicates', async () => {
    const home = mk();
    const dir = mk('insula-adopt-');
    mkdirSync(join(dir, 'sub'), { recursive: true });
    const store = db(join(home, 'l.db'));
    const lib = new Library({ home, db: store, bus: new EventBus(), catalog: () => [] });
    lib.adopt(join(dir, 'sub', '..'));
    lib.adopt(dir + '/');
    const roots = store.roots().map((r) => r.path);
    expect(roots).toEqual([realpathSync(dir)]);
  });

  it('8. adopting a category folder classifies its files', async () => {
    const home = mk();
    const loras = join(mk('insula-cat-'), 'loras');
    mkdirSync(loras, { recursive: true });
    writeFileSync(join(loras, 'style.safetensors'), 'x');
    const lib = new Library({ home, db: db(join(home, 'l.db')), bus: new EventBus(), catalog: () => [] });
    lib.adopt(loras);
    await lib.scan();
    expect(lib.files().find((f) => f.name === 'style.safetensors')?.category).toBe('loras');
  });

});
void createServer;
