import { describe, it, expect, afterAll } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SdAdapter } from '../src/engines/sd.ts';
import { LlamaAdapter } from '../src/engines/llama.ts';
import { Supervisor } from '../src/engines/supervisor.ts';
import { Arbiter } from '../src/engines/arbiter.ts';
import { EngineError, type GenRequest } from '../src/engines/types.ts';
import { fakeLlamaServer, fakeSdServer } from './fakes.ts';

const tmp = mkdtempSync(join(tmpdir(), 'insula-eng-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const req = (o: Partial<GenRequest> = {}): GenRequest => ({
  kind: 'img', manifestId: 'z', variantId: 'q8', recipe: 'z-image-turbo', prompt: 'a lighthouse', width: 512, height: 512, steps: 3, cfg: 1, seed: 7,
  files: { diffusion_model: 'C:\\Users\\nil\\My Models\\diffusion_models\\z image.gguf', vae: '/home/nil/ComfyUI/models/vae/ae.safetensors' },
  ...o,
});

describe('SdAdapter', () => {
  const files = [
    { id: 'diffusion_models/z image.gguf', name: 'z image', category: 'diffusion_models', root: 'r0', relative_path: 'diffusion_models/z image.gguf' },
    { id: '@abc/vae/ae.safetensors', name: '/home/nil/ComfyUI/models/vae/ae.safetensors', category: 'vae', root: 'r1', relative_path: 'vae/ae.safetensors' },
    { id: '@def/vae/ae.safetensors', name: '/other/vae/ae.safetensors', category: 'vae', root: 'r2', relative_path: 'vae/ae.safetensors' },
  ];

  it('resolves file IDs (Windows paths, spaces, duplicates by absolute name) and returns decoded images', async () => {
    const f = await fakeSdServer(files);
    const sd = new SdAdapter({ url: f.url, pollMs: 5 });
    const stages: string[] = [];
    const r = await sd.generate(req(), (p) => stages.push(p.stage), new AbortController().signal);
    expect(f.received[0].model).toEqual({ recipe: 'z-image-turbo', models: { diffusion_model: 'diffusion_models/z image.gguf', vae: '@abc/vae/ae.safetensors' } });
    expect(f.received[0].sample_params.sample_steps).toBe(3);
    expect(r.images).toHaveLength(1);
    expect(r.images[0].subarray(1, 4).toString()).toBe('PNG');
    expect(stages).toContain('sampling');
    await f.close();
  });

  it('maps a failed job to an EngineError and recognizes out-of-memory', async () => {
    const f = await fakeSdServer(files);
    const sd = new SdAdapter({ url: f.url, pollMs: 5 });
    const err = await sd.generate(req({ prompt: 'fail' }), () => {}, new AbortController().signal).catch((e) => e);
    expect(err).toBeInstanceOf(EngineError);
    expect(err.code).toBe('oom');
    expect(err.message).toMatch(/out of memory/);
    await f.close();
  });

  it('cancels the upstream job when aborted', async () => {
    const f = await fakeSdServer(files);
    const sd = new SdAdapter({ url: f.url, pollMs: 5 });
    const ac = new AbortController();
    const p = sd.generate(req({ prompt: 'slow' }), () => {}, ac.signal);
    setTimeout(() => ac.abort(), 40);
    const err = await p.catch((e) => e);
    expect(err.code).toBe('cancelled');
    expect(f.cancelled).toHaveLength(1);
    await f.close();
  });

  it('returns video containers from vid_gen', async () => {
    const f = await fakeSdServer(files);
    const sd = new SdAdapter({ url: f.url, pollMs: 5 });
    const r = await sd.generate(req({ kind: 'vid', frames: 33, fps: 16 }), () => {}, new AbortController().signal);
    expect(r.mime).toBe('video/webm');
    expect(r.video?.toString()).toBe('WEBMDATA');
    expect(f.received[0].video_frames).toBe(33);
    expect(f.received[0].output_format).toBe('webm');
    await f.close();
  });

  it('reports a file it cannot resolve as a bad request', async () => {
    const f = await fakeSdServer(files);
    const sd = new SdAdapter({ url: f.url, pollMs: 5 });
    const err = await sd.generate(req({ files: { diffusion_model: '/nowhere/x.gguf' } }), () => {}, new AbortController().signal).catch((e) => e);
    expect(err.code).toBe('bad_request');
    await f.close();
  });
});

describe('LlamaAdapter', () => {
  it('writes a preset, loads the model and streams deltas', async () => {
    const f = await fakeLlamaServer();
    const llama = new LlamaAdapter({ url: f.url, presetPath: join(tmp, 'presets.ini') });
    const out: string[] = [];
    let last: any;
    for await (const d of llama.chat({ modelId: 'qwen3-8b', files: { model: join(tmp, 'Qwen3 8B.gguf') }, messages: [{ role: 'user', content: 'hi' }], ctx: 8192 }, new AbortController().signal)) {
      if (d.content) out.push(d.content);
      last = d;
    }
    expect(out.join('')).toBe('Hello!');
    expect(last.done).toBe(true);
    expect(last.tokensPerSecond).toBe(42.5);
    expect(f.loads).toEqual(['qwen3-8b']);
    const ini = readFileSync(join(tmp, 'presets.ini'), 'utf8');
    expect(ini).toMatch(/\[qwen3-8b\]/);
    expect(ini).toMatch(/model = .*Qwen3 8B\.gguf/);
    expect(ini).toMatch(/c = 8192/);
    expect(llama.holdsMemory()).toBe(true);
    await llama.unload();
    expect(f.unloads).toEqual(['qwen3-8b']);
    await f.close();
  });

  it('aborts the upstream stream when the caller goes away', async () => {
    const f = await fakeLlamaServer();
    const llama = new LlamaAdapter({ url: f.url, presetPath: join(tmp, 'p2.ini') });
    const ac = new AbortController();
    let n = 0;
    const err = await (async () => {
      for await (const d of llama.chat({ modelId: 'm', files: { model: '/m.gguf' }, messages: [{ role: 'user', content: 'slow' }], ctx: 4096 }, ac.signal)) {
        if (d.content && ++n === 3) ac.abort();
      }
    })().catch((e) => e);
    expect(err?.code).toBe('cancelled');
    await new Promise((r) => setTimeout(r, 100));
    expect(f.state.aborted).toBe(true);
    await f.close();
  });
});

describe('Supervisor', () => {
  it('reports a missing binary as stopped with a readable reason', async () => {
    const s = new Supervisor({ name: 'sd', bin: join(tmp, 'nope', 'sd-server'), args: () => [], healthPath: '/', logFile: join(tmp, 'sd.log') });
    const err = await s.start().catch((e) => e);
    expect(err.code).toBe('missing');
    expect(s.status().state).toBe('stopped');
    expect(s.status().message).toMatch(/not found/i);
  });

  it('starts a healthy child, restarts it after a crash, and stops it', async () => {
    const script = join(tmp, 'child.mjs');
    writeFileSync(script, `import http from 'node:http';
const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
http.createServer((q, r) => r.end('ok')).listen(port, '127.0.0.1');
if (process.env.CRASH_AFTER) setTimeout(() => process.exit(1), Number(process.env.CRASH_AFTER));`);
    const s = new Supervisor({ name: 'llama', bin: process.execPath, args: (port) => [script, '--port', String(port)], healthPath: '/', logFile: join(tmp, 'l.log'), env: { CRASH_AFTER: '150' }, backoffMs: 50, healthTimeoutMs: 5000 });
    await s.start();
    expect(s.status().state).toBe('ready');
    await new Promise((r) => setTimeout(r, 700));
    expect(s.restarts).toBeGreaterThanOrEqual(1);
    await s.stop();
    expect(s.status().state).toBe('stopped');
  });
});

describe('Supervisor arguments', () => {
  it('restarts a running engine on the next start when its arguments changed, and not otherwise', async () => {
    const script = join(tmp, 'child2.mjs');
    writeFileSync(script, `import http from 'node:http';
const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
http.createServer((q, r) => r.end('ok')).listen(port, '127.0.0.1');`);
    let dirs = ['a'];
    const s = new Supervisor({ name: 'sd', bin: process.execPath, args: (port) => [script, '--port', String(port), ...dirs], argsKey: () => dirs.join('|'), healthPath: '/', logFile: join(tmp, 's2.log'), healthTimeoutMs: 5000 });
    await s.start();
    const first = s.lastPid;
    await s.start();
    expect(s.lastPid).toBe(first);
    dirs = ['a', 'b'];
    await s.start();
    expect(s.lastPid).not.toBe(first);
    expect(s.status().state).toBe('ready');
    await s.stop();
  });
});

describe('engine lock', () => {
  it('maps machines to asset keys and resolves a custom binary first', async () => {
    const { assetKey, resolveBinary } = await import('../src/engines/lock.ts');
    const { simulatedMachine } = await import('../../../packages/core/test/machines.ts');
    expect(assetKey(simulatedMachine('laptop-4060-8gb').profile)).toBe('windows-x64-cuda');
    expect(assetKey(simulatedMachine('m3pro-18gb').profile)).toBe('macos-arm64-metal');
    expect(assetKey(simulatedMachine('rx7800xt-16gb').profile)).toBe('linux-x64-vulkan');
    expect(assetKey(simulatedMachine('cpu-16gb').profile)).toBe('linux-x64-cpu');
    const custom = join(tmp, 'my-llama-server');
    writeFileSync(custom, '');
    expect(resolveBinary(tmp, 'llama', custom, null, 'linux-x64-cpu')).toBe(custom);
    expect(resolveBinary(tmp, 'sd', null, null, 'linux-x64-cpu')).toBeNull();
  });
});
