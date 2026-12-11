import { describe, it, expect, afterAll } from 'vitest';
import { mkdtempSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { STANDARD_DIRS } from '@graymatterlabs/core';
import { buildApp } from '../src/app.ts';
import { ensureHome } from '../src/config.ts';
import { openDb } from '../src/db.ts';

const home = mkdtempSync(join(tmpdir(), 'insula-test-'));
const apps: Array<Awaited<ReturnType<typeof buildApp>>> = [];
// Close every app (and its SQLite handle) first: Windows will not delete an open file.
afterAll(async () => {
  await Promise.all(apps.map((a) => a.close()));
  rmSync(home, { recursive: true, force: true });
});
const PORT = 7471;
const host = `localhost:${PORT}`;

async function app() {
  const a = await buildApp({ home, port: PORT, probe: false });
  apps.push(a);
  return a;
}

async function session(a: Awaited<ReturnType<typeof app>>) {
  const r = await a.inject({ method: 'GET', url: '/', headers: { host } });
  const c = String(r.headers['set-cookie'] ?? '');
  return c.split(';')[0];
}

describe('ensureHome', () => {
  it('creates every standard directory', () => {
    ensureHome(home);
    for (const d of STANDARD_DIRS) expect(existsSync(join(home, d)), d).toBe(true);
  });
});

describe('security', () => {
  it('rejects requests whose Host is not localhost on our port', async () => {
    const a = await app();
    const r = await a.inject({ method: 'GET', url: '/api/health', headers: { host: 'evil.com' } });
    expect(r.statusCode).toBe(403);
    const r2 = await a.inject({ method: 'GET', url: '/api/health', headers: { host: 'localhost:9999' } });
    expect(r2.statusCode).toBe(403);
  });
  it('sets an HttpOnly SameSite=Strict session cookie when the app shell loads', async () => {
    const a = await app();
    const r = await a.inject({ method: 'GET', url: '/', headers: { host } });
    const c = String(r.headers['set-cookie']);
    expect(c).toMatch(/^insula_session=[a-f0-9]{64}/);
    expect(c).toMatch(/HttpOnly/);
    expect(c).toMatch(/SameSite=Strict/);
  });
  it('requires the session cookie for API calls', async () => {
    const a = await app();
    const r = await a.inject({ method: 'POST', url: '/api/health', headers: { host } });
    expect(r.statusCode).toBe(401);
  });
  it('rejects cross-origin mutating requests even with the cookie', async () => {
    const a = await app();
    const cookie = await session(a);
    const r = await a.inject({ method: 'POST', url: '/api/health', headers: { host, cookie, origin: 'http://evil.com' } });
    expect(r.statusCode).toBe(403);
    const ok = await a.inject({ method: 'POST', url: '/api/health', headers: { host, cookie, origin: `http://${host}` } });
    expect(ok.statusCode).toBe(200);
  });
});

describe('db', () => {
  it('round-trips settings and records measurements', () => {
    const db = openDb(join(home, 'test.db'));
    db.setSetting('adult', { enabled: false });
    expect(db.getSetting('adult', null)).toEqual({ enabled: false });
    db.addMeasurement({ modelId: 'm', variantId: 'v', deviceId: 'gpu0', backend: 'cuda', settingsKey: 'k', peakMB: 1000, seconds: 3, oom: false, at: '2026-12-07T00:00:00Z' });
    expect(db.measurements()).toHaveLength(1);
    db.close();
  });
});
