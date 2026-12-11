import { simulatedMachine } from '../../../packages/core/test/machines.ts';
import { describe, it, expect, afterAll } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../src/app.ts';

const homes: string[] = [];
const mkHome = () => {
  const h = mkdtempSync(join(tmpdir(), 'insula-bench-'));
  homes.push(h);
  return h;
};
afterAll(() => homes.forEach((h) => rmSync(h, { recursive: true, force: true })));
const hw = simulatedMachine('desk-3090-24gb').profile;

describe('community measurements', () => {
  it('skips a malformed measurement file with a warning', async () => {
    const home = mkHome();
    const dir = join(home, 'measurements', 'community');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'broken.json'), '{not json');
    writeFileSync(join(dir, 'wrong.json'), JSON.stringify({ version: 1, app: 'x', gpu: { name: 'NVIDIA GeForce RTX 3090', memTotalMB: 24576, backend: 'cuda' }, measurements: [{ modelId: 'z-image-turbo', variantId: 'q8_0', seconds: -5 }] }));
    writeFileSync(join(dir, 'good.json'), JSON.stringify({ version: 1, app: 'insula 0.2.0', gpu: { name: 'NVIDIA GeForce RTX 3090', memTotalMB: 24576, backend: 'cuda' }, measurements: [{ modelId: 'z-image-turbo', variantId: 'q8_0', settingsKey: '1024x1024', peakMB: 9000, seconds: 1.5, tokensPerSecond: null, oom: false, at: '2026-12-01T00:00:00Z' }] }));
    const port = 7476;
    const app = await buildApp({ home, port, probe: false, webDist: null as never, context: { hardware: hw } });
    const host = `localhost:${port}`;
    const cookie = String((await app.inject({ method: 'GET', url: '/', headers: { host } })).headers['set-cookie']).split(';')[0];
    const h = (await app.inject({ method: 'GET', url: '/api/hardware', headers: { host, cookie } })).json();
    expect(h.measurementWarnings).toHaveLength(2);
    const cat = (await app.inject({ method: 'GET', url: '/api/catalog', headers: { host, cookie } })).json();
    const z = cat.models.find((m: { manifest: { id: string } }) => m.manifest.id === 'z-image-turbo');
    expect(z.grades.q8_0.basis).toBe('measured');
    expect(z.grades.q8_0.reason).toMatch(/community on a NVIDIA GeForce RTX 3090/);
    await app.close();
  });
});

import { parseArgs } from '../src/cli.ts';

describe('CLI arguments', () => {
  it('parses commands and flags', () => {
    expect(parseArgs([])).toEqual({ cmd: 'serve' });
    expect(parseArgs(['--port', '8000', '--home', '/tmp/x'])).toEqual({ cmd: 'serve', port: 8000, home: '/tmp/x' });
    expect(parseArgs(['bench', '--models', 'a,b'])).toEqual({ cmd: 'bench', models: ['a', 'b'] });
    expect(parseArgs(['--version']).cmd).toBe('version');
    expect(parseArgs(['-h']).cmd).toBe('help');
    expect(() => parseArgs(['--port', 'abc'])).toThrow(/port/);
    expect(() => parseArgs(['--nope'])).toThrow(/Unknown option/);
  });
});
