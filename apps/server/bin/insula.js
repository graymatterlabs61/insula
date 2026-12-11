#!/usr/bin/env node
// Launcher: runs the TypeScript entry with tsx so no build step is needed.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`Insula needs Node 22.13 or newer. You have ${process.versions.node}.`);
  process.exit(1);
}
const require = createRequire(import.meta.url);
const tsx = join(dirname(require.resolve('tsx/package.json')), 'dist/cli.mjs');
const entry = join(dirname(fileURLToPath(import.meta.url)), '../src/main.ts');
const child = spawn(process.execPath, [tsx, entry, ...process.argv.slice(2)], { stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 0));
