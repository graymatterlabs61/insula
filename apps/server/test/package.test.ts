import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync, execSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { APP_VERSION } from '@graymatterlabs/core';

const repo = resolve(import.meta.dirname, '../../..');
// Each run packs into its own folder, so concurrent test runs never rebuild one shared dist-pkg/ under each other.
// Inside the repo (gitignored .insula-test-*) so the packed server finds its dependencies in the repo's node_modules.
const pkg = mkdtempSync(join(repo, '.insula-test-pkg-'));
const bin = join(pkg, 'bin', 'insula.mjs');
const home = mkdtempSync(join(tmpdir(), 'insula-pkg-'));
const elsewhere = mkdtempSync(join(tmpdir(), 'insula-cwd-'));

beforeAll(() => {
  if (!existsSync(join(repo, 'apps/web/dist/index.html'))) execSync('npm run build -w @graymatterlabs/insula-web', { cwd: repo, stdio: 'ignore' }); // shell: npm is npm.cmd on Windows
  execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', 'scripts/package.ts', pkg], { cwd: repo, stdio: 'ignore' });
}, 120_000);
afterAll(() => {
  // ponytail: Windows keeps a dir busy for a moment after a process that used it as cwd exits; Node retries EPERM/EBUSY.
  for (const d of [pkg, home, elsewhere]) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe('npx package', () => {
  it('ships third-party notices and points at the real repo', () => {
    const meta = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'));
    expect(meta.files).toContain('THIRD_PARTY_NOTICES.txt');
    expect(meta.name).toBe('insula-studio'); // what users type: npx insula-studio
    expect(meta.bin).toEqual({ insula: 'bin/insula.mjs' }); // the installed command stays `insula`
    expect(meta.repository.url).toBe('git+https://github.com/graymatterlabs61/insula.git');
    expect(meta.homepage).toBe('https://github.com/graymatterlabs61/insula');
    expect(meta.bugs.url).toBe('https://github.com/graymatterlabs61/insula/issues');
    const notices = readFileSync(join(pkg, 'THIRD_PARTY_NOTICES.txt'), 'utf8');
    expect(notices).toMatch(/^react@\d/m); // web bundle
    expect(notices).toMatch(/^zod@\d/m); // bundled into web through packages/core, which apps/web does not declare
    expect(notices).toMatch(/^fastify@\d/m); // server runtime dependency
    expect(notices).toMatch(/SIL OPEN FONT LICENSE/); // bundled fonts
    expect(notices).not.toMatch(/^(tsx|vite|date-fns|immer)@/m); // not shipped, or an uninstalled optional peer
  });

  it('CLI prints its version', () => {
    const out = execFileSync(process.execPath, [bin, '--version'], { cwd: elsewhere }).toString().trim();
    expect(out).toBe(APP_VERSION);
  });

  it('packed server serves health from another working directory', async () => {
    const child = spawn(process.execPath, [bin, '--port', '0', '--home', home], { cwd: elsewhere, stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      const port = await new Promise<number>((res, rej) => {
        let buf = '';
        const t = setTimeout(() => rej(new Error(`no start line: ${buf}`)), 20_000);
        child.stdout.on('data', (d) => {
          buf += d;
          const m = buf.match(/http:\/\/localhost:(\d+)/);
          if (m) {
            clearTimeout(t);
            res(Number(m[1]));
          }
        });
        child.stderr.on('data', (d) => (buf += d));
      });
      const host = `localhost:${port}`;
      const page = await fetch(`http://127.0.0.1:${port}/`, { headers: { host } });
      expect(page.status).toBe(200);
      expect(await page.text()).toMatch(/<div id="root">/);
      const cookie = String(page.headers.get('set-cookie')).split(';')[0];
      const cat = await (await fetch(`http://127.0.0.1:${port}/api/catalog`, { headers: { host, cookie } })).json();
      expect(cat.models.length).toBeGreaterThanOrEqual(25);
    } finally {
      // Wait for the server to exit so its SQLite file is closed before afterAll deletes home (Windows refuses open files).
      // A child that already crashed never emits 'exit' again; don't trade its error for a 30 s timeout.
      const exited = child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise((r) => child.once('exit', r));
      child.kill('SIGTERM');
      await exited;
    }
  }, 30_000);
});
