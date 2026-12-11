import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { arch, cpus, freemem, platform, totalmem } from 'node:os';
import { join } from 'node:path';
import type { Device, HardwareProfile } from '@graymatterlabs/core';
import { mergeDevices, parseAmdSysfs, parseMacProfiler, parseMemAvailable, parseNvidiaSmi, parseVmStat, parseWinRegistry, type SysfsEntry } from './parse.ts';

/** Run a command without a shell. Resolves '' on any failure; the probe never throws. */
function run(cmd: string, args: string[], timeout = 5000): Promise<string> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => resolve(err ? '' : String(stdout)));
  });
}

const read = (p: string) => readFile(p, 'utf8').then((s) => s.trim(), () => '');

const osName = (): HardwareProfile['os'] => (platform() === 'win32' ? 'windows' : platform() === 'darwin' ? 'macos' : 'linux');

export function cpuOnlyProfile(): HardwareProfile {
  const c = cpus();
  const apple = platform() === 'darwin' && arch() === 'arm64';
  return {
    os: osName(),
    arch: arch(),
    cpu: { model: c[0]?.model?.trim() ?? 'Unknown CPU', cores: apple ? c.length : Math.max(1, Math.round(c.length / 2)), threads: c.length, ghz: c[0]?.speed ? c[0].speed / 1000 : Number(c[0]?.model.match(/([\d.]+)\s*GHz/i)?.[1] ?? 2), avx2: null },
    ramTotalMB: Math.round(totalmem() / 1048576),
    ramFreeMB: Math.round(freemem() / 1048576),
    devices: [],
    probedAt: new Date().toISOString(),
    notes: [],
  };
}

export const NVIDIA_QUERY = ['--query-gpu=index,name,memory.total,memory.free,driver_version', '--format=csv,noheader,nounits'];

async function linuxSysfs(): Promise<SysfsEntry[]> {
  const base = '/sys/class/drm';
  const cards = (await readdir(base).catch(() => [] as string[])).filter((c) => /^card\d+$/.test(c));
  const lspci = await run('lspci', ['-mm']);
  const out: SysfsEntry[] = [];
  for (const card of cards) {
    const dev = join(base, card, 'device');
    const vendor = await read(join(dev, 'vendor'));
    const total = Number(await read(join(dev, 'mem_info_vram_total')));
    if (!vendor || !total) continue;
    const used = Number(await read(join(dev, 'mem_info_vram_used')));
    const slot = (await read(join(dev, 'uevent'))).match(/PCI_SLOT_NAME=0000:(\S+)/)?.[1];
    const line = slot ? lspci.split('\n').find((l) => l.startsWith(slot)) : undefined;
    const name = line?.split('"').filter((_, i) => i % 2 === 1)[2] ?? '';
    out.push({ card, vendor, name: name ? `AMD ${name}` : '', vramTotal: total, vramUsed: Number.isFinite(used) ? used : null });
  }
  return out;
}

async function windowsRegistry(): Promise<Device[]> {
  const script =
    "Get-ItemProperty 'HKLM:\\SYSTEM\\ControlSet001\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' -ErrorAction SilentlyContinue | " +
    "Select-Object DriverDesc,'HardwareInformation.qwMemorySize','HardwareInformation.MemorySize' | ConvertTo-Json -Compress";
  return parseWinRegistry(await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], 8000));
}

export async function probeHardware(): Promise<HardwareProfile> {
  const base = cpuOnlyProfile();
  const notes: string[] = [];
  let devices: Device[] = [];
  const smi = parseNvidiaSmi(await run('nvidia-smi', NVIDIA_QUERY));
  if (base.os === 'linux') {
    devices = mergeDevices(smi, parseAmdSysfs(await linuxSysfs()));
    const avail = parseMemAvailable(await read('/proc/meminfo'));
    if (avail) base.ramFreeMB = avail;
    const flags = await read('/proc/cpuinfo');
    base.cpu.avx2 = flags ? /\bavx2\b/.test(flags) : null;
    const cores = Number(flags.match(/cpu cores\s*:\s*(\d+)/)?.[1]);
    if (cores) base.cpu.cores = cores;
  } else if (base.os === 'windows') {
    devices = mergeDevices(smi, await windowsRegistry());
  } else {
    const mem = Number(await run('sysctl', ['-n', 'hw.memsize'])) || totalmem();
    devices = parseMacProfiler(await run('system_profiler', ['SPDisplaysDataType', '-json'], 10000), mem);
    const free = parseVmStat(await run('vm_stat', []));
    if (free) base.ramFreeMB = free;
  }
  if (!devices.length) notes.push('No supported GPU found. Models will run on the CPU.');
  // Integrated GPUs never run models (see gradeModel), so they get no note.
  for (const d of devices.filter((x) => x.backendStatus === 'experimental' && x.kind !== 'integrated')) notes.push(`${d.name} uses the ${d.backend === 'metal' ? 'Metal' : 'Vulkan'} backend, which is experimental in this version.`);
  return { ...base, devices, notes, probedAt: new Date().toISOString() };
}

/** Live VRAM sampling for NVIDIA GPUs. Returns a stop function. Other vendors report nothing live in v0.1. */
export function startSampler(onSample: (s: { deviceId: string; usedMB: number; totalMB: number; at: number }[]) => void, intervalMs = 1000): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  const tick = async () => {
    if (stopped) return;
    const d = parseNvidiaSmi(await run('nvidia-smi', NVIDIA_QUERY, 2000));
    if (d.length) onSample(d.map((x) => ({ deviceId: x.id, usedMB: x.memTotalMB - (x.memFreeMB ?? 0), totalMB: x.memTotalMB, at: Date.now() })));
    if (!stopped) timer = setTimeout(tick, intervalMs);
  };
  void tick();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
