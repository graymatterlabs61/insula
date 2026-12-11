#!/usr/bin/env node
/**
 * Development runner that works the same in PowerShell, cmd, bash and zsh: no shell syntax, no extra packages.
 * Starts the API server (llama.cpp and stable-diffusion.cpp) with file watching, and the Vite UI with hot reload.
 *   npm run dev            UI at http://localhost:5173
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const web = join(root, 'apps', 'web');
const require = createRequire(join(root, 'package.json'));
const UI_PORT = 5173;

const tsx = join(dirname(require.resolve('tsx/package.json')), 'dist', 'cli.mjs');
const vite = join(dirname(require.resolve('vite/package.json', { paths: [web] })), 'bin', 'vite.js');

const kids = [
  spawn(process.execPath, [tsx, 'watch', join('apps', 'server', 'src', 'main.ts')], {
    cwd: root,
    stdio: 'inherit',
    // The online list would replace catalog/*.yaml edits with GitHub main's copy; set INSULA_CATALOG_FEED to test it.
    env: { INSULA_CATALOG_FEED: 'off', ...process.env, INSULA_DEV_ORIGIN: `http://localhost:${UI_PORT}` },
  }),
  spawn(process.execPath, [vite, '--port', String(UI_PORT), '--strictPort'], { cwd: web, stdio: 'inherit' }),
];

setTimeout(() => console.log(`\n  Open http://localhost:${UI_PORT}  (Ctrl+C stops both)\n`), 2500);

let stopping = false;
const stop = (code = 0) => {
  if (stopping) return;
  stopping = true;
  for (const k of kids) if (k.exitCode === null) k.kill();
  setTimeout(() => process.exit(code), 300);
};
for (const k of kids) k.on('exit', (code) => stop(code ?? 0));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => stop(0));
