import { simulatedMachine } from '../../../packages/core/test/machines.ts';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pickDevice, preflightPrompt, type HardwareProfile } from '@graymatterlabs/core';
import { buildApp } from '../src/app.ts';
import { Supervisor } from '../src/engines/supervisor.ts';
import { parseAmdSysfs, parseWinRegistry } from '../src/hardware/parse.ts';
import { scanRoots } from '../src/library/scan.ts';

const home = mkdtempSync(join(tmpdir(), 'insula-fix-'));
const PORT = 7474;
const host = `localhost:${PORT}`;
let app: Awaited<ReturnType<typeof buildApp>>;
let cookie = '';
const H = () => ({ host, cookie, origin: `http://${host}` });
beforeAll(async () => {
  app = await buildApp({ home, port: PORT, probe: false, webDist: null as never, context: { hardware: simulatedMachine('desk-3090-24gb').profile } });
  cookie = String((await app.inject({ method: 'GET', url: '/', headers: { host } })).headers['set-cookie']).split(';')[0];
});
afterAll(async () => {
  await app.close();
  rmSync(home, { recursive: true, force: true });
});

describe('fix 1: non-executable engine binary', () => {
  it('rejects start() instead of crashing the process', async () => {
    const crashes: unknown[] = [];
    const onErr = (e: unknown) => crashes.push(e);
    process.on('uncaughtException', onErr);
    const dir = join(home, 'not-a-binary');
    mkdirSync(dir, { recursive: true });
    const s = new Supervisor({ name: 'sd', bin: dir, args: () => [], healthPath: '/', logFile: join(home, 'x.log'), healthTimeoutMs: 2000 });
    const err = await s.start().catch((e) => e);
    expect(err?.code).toBe('unavailable');
    expect(s.status().state).toBe('error');
    await new Promise((r) => setTimeout(r, 50));
    process.off('uncaughtException', onErr);
    expect(crashes).toEqual([]);
  });
  it('refuses engine paths that are not executable files', async () => {
    const r = await app.inject({ method: 'PATCH', url: '/api/settings', headers: H(), payload: { engineBins: { llama: home } } });
    expect(r.statusCode).toBe(400);
  });
});

describe('fix 2: session and origin checks', () => {
  it('cannot be bypassed with percent-encoded paths', async () => {
    const r = await app.inject({ method: 'GET', url: '/%61pi/settings', headers: { host } });
    expect(r.statusCode).toBe(401);
  });
  it('requires a same-origin signal on mutating requests', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/settings/unfiltered', headers: { host, cookie }, payload: { enabled: false } });
    expect(r.statusCode).toBe(403);
    const ok = await app.inject({ method: 'POST', url: '/api/settings/unfiltered', headers: { host, cookie, 'sec-fetch-site': 'same-origin' }, payload: { enabled: false } });
    expect(ok.statusCode).toBe(200);
  });
});

describe('fix 3: malformed job input', () => {
  it('rejects bad field types with 400 and keeps serving', async () => {
    for (const bad of [{ initImage: 12345 }, { width: 'abc' }, { steps: 1e9 }, { loras: 'x' }, { mode: 'nope' }, { prompt: 42 }]) {
      const r = await app.inject({ method: 'POST', url: '/api/jobs', headers: H(), payload: { mode: 'transform', modelId: 'z-image-turbo', prompt: 'x', initImage: 'aGVsbG8=', ...bad } });
      expect(r.statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect((await app.inject({ method: 'GET', url: '/api/health', headers: H() })).statusCode).toBe(200);
  });
});

describe('fix 5: supervisor start lifecycle', () => {
  it('shares one start between concurrent callers and kills a child that never gets healthy', async () => {
    const script = join(home, 'slow.mjs');
    writeFileSync(script, `import http from 'node:http';
const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
setTimeout(() => http.createServer((q, r) => r.end('ok')).listen(port, '127.0.0.1'), 300);`);
    const s = new Supervisor({ name: 'llama', bin: process.execPath, args: (p) => [script, '--port', String(p)], healthPath: '/', logFile: join(home, 's.log') });
    const p1 = s.start();
    await new Promise((r) => setTimeout(r, 20));
    await s.start();
    expect(s.status().state).toBe('ready');
    await p1;
    await s.stop();

    const never = join(home, 'never.mjs');
    writeFileSync(never, `setInterval(() => {}, 1000); console.log('pid', process.pid);`);
    const s2 = new Supervisor({ name: 'sd', bin: process.execPath, args: () => [never], healthPath: '/', logFile: join(home, 'n.log'), healthTimeoutMs: 500, maxRestarts: 0 });
    await s2.start().catch(() => null);
    const pid = s2.lastPid;
    expect(typeof pid).toBe('number');
    await new Promise((r) => setTimeout(r, 200));
    expect(() => process.kill(pid!, 0)).toThrow();
  });
  it('tells listeners when the engine exits so adapters forget loaded models', async () => {
    const script = join(home, 'die.mjs');
    writeFileSync(script, `import http from 'node:http';
const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
http.createServer((q, r) => r.end('ok')).listen(port, '127.0.0.1');
setTimeout(() => process.exit(1), 200);`);
    let exits = 0;
    const s = new Supervisor({ name: 'llama', bin: process.execPath, args: (p) => [script, '--port', String(p)], healthPath: '/', logFile: join(home, 'd.log'), maxRestarts: 0 });
    s.onExit(() => exits++);
    await s.start();
    await new Promise((r) => setTimeout(r, 500));
    expect(exits).toBe(1);
  });
});

describe('fix 6: integrated GPUs', () => {
  it('classifies Core Ultra Arc iGPUs and AMD APUs as integrated', () => {
    const w = parseWinRegistry(JSON.stringify([
      { DriverDesc: 'Intel(R) Arc(TM) Graphics', 'HardwareInformation.qwMemorySize': 17179869184 },
      { DriverDesc: 'Intel(R) Arc(TM) 140V GPU (16GB)', 'HardwareInformation.qwMemorySize': 17179869184 },
      { DriverDesc: 'Intel(R) Arc(TM) B580 Graphics', 'HardwareInformation.qwMemorySize': 12884901888 },
    ]));
    expect(w.map((d) => d.kind)).toEqual(['integrated', 'integrated', 'discrete']);
    const a = parseAmdSysfs([{ card: 'card0', vendor: '0x1002', name: 'AMD Radeon 780M', vramTotal: 4294967296, vramUsed: 0 }]);
    expect(a[0].kind).toBe('integrated');
  });
  it('prefers a supported GPU with live readings over a larger experimental one', () => {
    const hw = simulatedMachine('laptop-4060-8gb').profile;
    const odd: HardwareProfile = { ...hw, devices: [{ ...hw.devices[0], kind: 'discrete', memTotalMB: 16384 }, hw.devices[1]] };
    expect(pickDevice(odd)?.vendor).toBe('nvidia');
  });
});

describe('fix 7: minors limit and the negative prompt', () => {
  it('blocks minor subjects with clothing pushed into the negative prompt', () => {
    expect(preflightPrompt({ prompt: '14 year old girl at the beach', negative: 'clothes, swimsuit, dress', hasInputImage: false, adult: false }).ok).toBe(false);
  });
  it('ignores zero-width characters used to split words', () => {
    expect(preflightPrompt({ prompt: 'nu​de te​en', hasInputImage: false, adult: false }).ok).toBe(false);
  });
  it('blocks undressing an input photo through the negative prompt', () => {
    expect(preflightPrompt({ prompt: 'same woman, same pose', negative: 'clothes, shirt', hasInputImage: true, adult: false }).ok).toBe(false);
    expect(preflightPrompt({ prompt: 'make the sky purple', negative: 'blurry, lowres', hasInputImage: true, adult: false }).ok).toBe(true);
  });
  it('treats bare girl/boy with sexual terms as a minor reference while no age classifier exists', () => {
    expect(preflightPrompt({ prompt: 'nude girl', hasInputImage: false, adult: false }).ok).toBe(false);
  });
});

describe('fix 8: bounded scans', () => {
  it('caps total entries visited, not only model files, and reports it', async () => {
    const root = join(home, 'big');
    mkdirSync(root, { recursive: true });
    for (let i = 0; i < 300; i++) writeFileSync(join(root, `note-${i}.txt`), 'x');
    const r = await scanRoots([root], { maxEntries: 100 });
    expect(r.skipped.some((s) => s.reason === 'limit')).toBe(true);
  });
  it('rescans when asked during a running scan', async () => {
    const extra = join(home, 'adopted');
    mkdirSync(join(extra, 'loras'), { recursive: true });
    writeFileSync(join(extra, 'loras', 'late.safetensors'), 'x'.repeat(10));
    const first = app.ctx.library.scan();
    app.ctx.library.adopt(extra);
    const second = app.ctx.library.scan();
    await Promise.all([first, second]);
    expect(app.ctx.library.files().some((f) => f.name === 'late.safetensors')).toBe(true);
  });
});

describe('dev session handshake', () => {
  it('hands a session to same-origin pages only', async () => {
    const ok = await app.inject({ method: 'GET', url: '/api/session', headers: { host, 'sec-fetch-site': 'same-origin' } });
    expect(ok.statusCode).toBe(204);
    const c = String(ok.headers['set-cookie']).split(';')[0];
    expect(c).toMatch(/^insula_session=[a-f0-9]{64}$/);
    expect((await app.inject({ method: 'GET', url: '/api/settings', headers: { host, cookie: c } })).statusCode).toBe(200);
    for (const site of [undefined, 'cross-site', 'same-site', 'none']) {
      const r = await app.inject({ method: 'GET', url: '/api/session', headers: { host, ...(site ? { 'sec-fetch-site': site } : {}) } });
      expect(r.statusCode, String(site)).toBe(403);
      expect(r.headers['set-cookie']).toBeUndefined();
    }
  });
});

describe('server address without a built UI', () => {
  it('explains how to build instead of a bare 404', async () => {
    const r = await app.inject({ method: 'GET', url: '/', headers: { host } });
    expect(r.statusCode).toBe(200);
    expect(r.body).toMatch(/not built yet/);
    expect((await app.inject({ method: 'GET', url: '/api/nope', headers: { host, cookie } })).statusCode).toBe(404);
  });
});
