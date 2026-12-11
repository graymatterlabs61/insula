import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Backend, HardwareProfile } from '@graymatterlabs/core';
import { pickDevice } from '@graymatterlabs/core';

export type LockedEngine = 'llama' | 'sd';

export interface LockAsset {
  url: string;
  sha256: string | null;
  name: string;
}

export interface EngineLock {
  version: string | null;
  repo: string;
  assets: Record<string, LockAsset>;
  /** Extra archives to unpack next to the binary (CUDA runtime DLLs on Windows). */
  extras?: Record<string, LockAsset[]>;
}

export interface Lockfile {
  generatedAt: string | null;
  engines: Record<LockedEngine, EngineLock>;
}

export const BIN_NAMES: Record<LockedEngine, string> = { llama: 'llama-server', sd: 'sd-server' };

/** Asset key for this machine, e.g. windows-x64-cuda, macos-arm64-metal, linux-x64-vulkan. */
export function assetKey(hw: HardwareProfile): string {
  const d = pickDevice(hw);
  const backend: Backend = d?.backend ?? 'cpu';
  const b = backend === 'rocm' ? 'vulkan' : backend;
  return `${hw.os}-${hw.arch === 'arm64' ? 'arm64' : 'x64'}-${b}`;
}

export function readLock(path: string): Lockfile {
  return JSON.parse(readFileSync(path, 'utf8')) as Lockfile;
}

function findFile(dir: string, name: string, depth = 4): string | null {
  if (depth < 0 || !existsSync(dir)) return null;
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (e === name || e === `${name}.exe`) return p;
    if (statSync(p).isDirectory()) {
      const f = findFile(p, name, depth - 1);
      if (f) return f;
    }
  }
  return null;
}

/** Custom path from settings wins; else the installed pinned build; else any build under engines/<engine>. */
export function resolveBinary(home: string, engine: LockedEngine, custom: string | null, lock: Lockfile | null, key: string): string | null {
  if (custom && existsSync(custom)) return custom;
  const v = lock?.engines[engine]?.version;
  if (v) {
    const f = findFile(join(home, 'engines', engine, `${v}-${key}`), BIN_NAMES[engine]);
    if (f) return f;
  }
  return findFile(join(home, 'engines', engine), BIN_NAMES[engine], 5);
}

function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => execFile(cmd, args, { windowsHide: true }, (e) => (e ? reject(e) : resolve())));
}

async function fetchVerified(a: LockAsset, file: string, onProgress?: (got: number, total: number) => void): Promise<void> {
  const r = await fetch(a.url);
  if (!r.ok || !r.body) throw new Error(`Download failed (${r.status}) for ${a.name}`);
  const total = Number(r.headers.get('content-length') ?? 0);
  const hash = createHash('sha256');
  let got = 0;
  const src = Readable.fromWeb(r.body as never);
  src.on('data', (c: Buffer) => {
    hash.update(c);
    got += c.length;
    onProgress?.(got, total);
  });
  await pipeline(src, createWriteStream(file));
  const digest = hash.digest('hex');
  if (a.sha256 && digest !== a.sha256) {
    rmSync(file, { force: true });
    throw new Error(`Checksum mismatch for ${a.name}. Expected ${a.sha256}, got ${digest}.`);
  }
}

async function extract(file: string, dir: string): Promise<void> {
  if (/\.zip$/i.test(file) && process.platform === 'linux') return run('unzip', ['-q', '-o', file, '-d', dir]);
  // Windows: the system bsdtar, not whatever "tar" is first on PATH. Git for Windows puts GNU tar there, which reads
  // "C:\..." as host "C" and cannot open zips.
  const tar = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  return run(tar, ['-xf', file, '-C', dir]);
}

/** Download, verify and unpack the pinned build of an engine for this machine. */
export async function installEngine(home: string, lock: Lockfile, engine: LockedEngine, key: string, onProgress?: (got: number, total: number) => void): Promise<string> {
  const e = lock.engines[engine];
  const a = e.assets[key];
  if (!e.version || !a) throw new Error(`No pinned ${engine} build for ${key}. Set a custom binary path in Settings.`);
  for (const x of [a, ...(e.extras?.[key] ?? [])]) {
    if (!x.sha256) throw new Error(`No checksum for ${x.name} in engines.lock.json, so Insula will not install it. Run npm run engines:lock, or set a custom binary path in Settings.`);
  }
  const dir = join(home, 'engines', engine, `${e.version}-${key}`);
  mkdirSync(dir, { recursive: true });
  for (const asset of [a, ...(e.extras?.[key] ?? [])]) {
    const file = join(dir, asset.name);
    await fetchVerified(asset, file, onProgress);
    await extract(file, dir);
    rmSync(file, { force: true });
  }
  const bin = findFile(dir, BIN_NAMES[engine]);
  if (!bin) throw new Error(`Unpacked ${engine} but could not find ${BIN_NAMES[engine]}.`);
  if (process.platform !== 'win32') await run('chmod', ['+x', bin]);
  return bin;
}
