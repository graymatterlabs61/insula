import type { Device, Vendor } from '@graymatterlabs/core';

const MB = 1048576;

function vendorOf(name: string): Vendor {
  const n = name.toLowerCase();
  if (/nvidia|geforce|quadro|tesla|rtx|gtx/.test(n)) return 'nvidia';
  if (/amd|radeon|ati /.test(n)) return 'amd';
  if (/intel|arc\(tm\)|arc /.test(n)) return 'intel';
  if (/apple|\bm[1-9]\b/.test(n)) return 'apple';
  return 'other';
}

function isIntegratedName(name: string, vendor: Vendor): boolean {
  const n = name.toLowerCase();
  // Core Ultra iGPUs are branded "Arc Graphics" or "Arc 140V"; only Arc cards with an A/B model number are discrete.
  if (vendor === 'intel') return !/\barc(\(tm\))?\s+(pro\s+)?[ab]\d{2,3}\b/.test(n);
  // APUs: "Radeon Graphics", "Vega 8", "Radeon 780M", "Radeon 8060S".
  if (vendor === 'amd') return /radeon(\(tm\))? graphics|vega \d+( graphics)?\b|radeon(\(tm\))?\s*\d{3,4}[ms]\b/.test(n) || /^amd radeon\(tm\)$/.test(n.trim());
  return false;
}

/** `nvidia-smi --query-gpu=index,name,memory.total,memory.free,driver_version --format=csv,noheader,nounits` */
export function parseNvidiaSmi(csv: string): Device[] {
  const out: Device[] = [];
  for (const line of csv.split(/\r?\n/)) {
    const c = line.split(',').map((s) => s.trim());
    if (c.length < 5 || !/^\d+$/.test(c[0])) continue;
    const total = Number(c[2]);
    if (!Number.isFinite(total)) continue;
    const free = Number(c[3]);
    out.push({
      id: `cuda:${c[0]}`, name: c[1], vendor: 'nvidia', kind: 'discrete', memTotalMB: total,
      memFreeMB: Number.isFinite(free) ? free : null, backend: 'cuda', backendStatus: 'supported', driver: c[4],
    });
  }
  return out;
}

export interface SysfsEntry {
  card: string;
  vendor: string;
  name: string;
  vramTotal: number;
  vramUsed: number | null;
}

/** Linux amdgpu sysfs: /sys/class/drm/cardN/device/{vendor,mem_info_vram_total,mem_info_vram_used}. */
export function parseAmdSysfs(entries: SysfsEntry[]): Device[] {
  return entries
    .filter((e) => e.vendor.toLowerCase() === '0x1002' && e.vramTotal > 0)
    .map((e, i) => {
      const total = Math.round(e.vramTotal / MB);
      const integrated = total < 2048 || isIntegratedName(e.name || '', 'amd');
      return {
        id: `vulkan:${i}`, name: e.name || 'AMD Radeon GPU', vendor: 'amd' as const, kind: integrated ? ('integrated' as const) : ('discrete' as const),
        memTotalMB: total, memFreeMB: e.vramUsed == null ? null : total - Math.round(e.vramUsed / MB),
        backend: 'vulkan' as const, backendStatus: 'experimental' as const,
      };
    });
}

/**
 * Windows display adapters from the registry (PowerShell ConvertTo-Json of the display class keys).
 * Uses HardwareInformation.qwMemorySize (64-bit) because Win32_VideoController.AdapterRAM caps at 4 GB.
 */
export function parseWinRegistry(json: string): Device[] {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return [];
  }
  const rows = (Array.isArray(data) ? data : [data]) as Record<string, unknown>[];
  const out: Device[] = [];
  rows.forEach((r) => {
    const name = String(r.DriverDesc ?? '').trim();
    if (!name || /basic display|remote|virtual|parsec|displaylink/i.test(name)) return;
    const vendor = vendorOf(name);
    if (vendor === 'other') return;
    const q = Number(r['HardwareInformation.qwMemorySize'] ?? NaN);
    const s = Number(r['HardwareInformation.MemorySize'] ?? NaN);
    const bytes = Number.isFinite(q) && q > 0 ? q : Number.isFinite(s) && s > 0 ? s : 0;
    if (!bytes) return;
    const integrated = isIntegratedName(name, vendor);
    out.push({
      id: `${vendor === 'nvidia' ? 'cuda' : 'vulkan'}:${out.length}`, name, vendor, kind: integrated ? 'integrated' : 'discrete',
      memTotalMB: Math.round(bytes / MB), memFreeMB: null,
      backend: vendor === 'nvidia' ? 'cuda' : 'vulkan', backendStatus: vendor === 'nvidia' ? 'supported' : 'experimental',
    });
  });
  return out;
}

function parseSize(s: unknown): number {
  const m = String(s ?? '').match(/([\d.]+)\s*(GB|MB)/i);
  if (!m) return 0;
  return Math.round(Number(m[1]) * (m[2].toUpperCase() === 'GB' ? 1024 : 1));
}

/** `system_profiler SPDisplaysDataType -json` plus `sysctl -n hw.memsize`. */
export function parseMacProfiler(json: string, memBytes: number): Device[] {
  let data: { SPDisplaysDataType?: Record<string, unknown>[] };
  try {
    data = JSON.parse(json);
  } catch {
    return [];
  }
  const out: Device[] = [];
  for (const g of data.SPDisplaysDataType ?? []) {
    const name = String(g.sppci_model ?? g._name ?? '').trim();
    if (!name) continue;
    const vendor = /apple/i.test(name) || /sppci_vendor_apple/i.test(String(g.spdisplays_vendor ?? '')) ? 'apple' : vendorOf(name);
    if (vendor === 'apple') {
      out.push({ id: `metal:${out.length}`, name, vendor, kind: 'unified', memTotalMB: Math.round(memBytes / MB), memFreeMB: null, backend: 'metal', backendStatus: 'supported' });
      continue;
    }
    const vram = parseSize(g.spdisplays_vram ?? g.spdisplays_vram_shared);
    if (!vram) continue;
    const integrated = vendor === 'intel' || isIntegratedName(name, vendor);
    out.push({ id: `metal:${out.length}`, name, vendor, kind: integrated ? 'integrated' : 'discrete', memTotalMB: vram, memFreeMB: null, backend: 'metal', backendStatus: 'experimental' });
  }
  return out;
}

/** /proc/meminfo MemAvailable in MB. */
export function parseMemAvailable(meminfo: string): number | null {
  const m = meminfo.match(/MemAvailable:\s+(\d+)\s*kB/);
  return m ? Math.round(Number(m[1]) / 1024) : null;
}

/** macOS vm_stat: free + inactive + speculative pages, in MB. */
export function parseVmStat(out: string): number | null {
  const page = Number(out.match(/page size of (\d+) bytes/)?.[1] ?? 0);
  if (!page) return null;
  const get = (k: string) => Number(out.match(new RegExp(`Pages ${k}:\\s+(\\d+)`))?.[1] ?? 0);
  return Math.round(((get('free') + get('inactive') + get('speculative')) * page) / MB);
}

/** Prefer devices with live data (nvidia-smi) and drop registry/sysfs duplicates by name. */
export function mergeDevices(primary: Device[], secondary: Device[]): Device[] {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const seen = new Set(primary.map((d) => norm(d.name)));
  const extra = secondary.filter((d) => !seen.has(norm(d.name)) && !(d.vendor === 'nvidia' && primary.some((p) => p.vendor === 'nvidia')));
  return [...primary, ...extra];
}
