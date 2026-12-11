import { describe, it, expect } from 'vitest';
import { pickDevice } from '@graymatterlabs/core';
import { parseNvidiaSmi, parseAmdSysfs, parseWinRegistry, parseMacProfiler, parseMemAvailable, parseVmStat, mergeDevices } from '../src/hardware/parse.ts';

describe('parseNvidiaSmi', () => {
  it('parses multi-GPU CSV output', () => {
    const csv = '0, NVIDIA GeForce RTX 4090, 24564, 23001, 566.36\n1, NVIDIA GeForce RTX 3060, 12288, 11800, 566.36\n';
    const d = parseNvidiaSmi(csv);
    expect(d).toHaveLength(2);
    expect(d[0]).toMatchObject({ id: 'cuda:0', name: 'NVIDIA GeForce RTX 4090', vendor: 'nvidia', kind: 'discrete', memTotalMB: 24564, memFreeMB: 23001, backend: 'cuda', backendStatus: 'supported', driver: '566.36' });
  });
  it('ignores junk lines and [N/A] values', () => {
    const d = parseNvidiaSmi('NVIDIA-SMI has failed\n0, NVIDIA GeForce GTX 1650, 4096, [N/A], 535.1\n');
    expect(d).toHaveLength(1);
    expect(d[0].memFreeMB).toBeNull();
  });
});

describe('parseAmdSysfs', () => {
  it('treats small carve-outs as integrated and large VRAM as discrete', () => {
    const d = parseAmdSysfs([
      { card: 'card0', vendor: '0x1002', name: 'AMD Radeon RX 7800 XT', vramTotal: 17163091968, vramUsed: 600000000 },
      { card: 'card1', vendor: '0x1002', name: 'AMD Radeon Graphics', vramTotal: 536870912, vramUsed: 100000000 },
      { card: 'card2', vendor: '0x10de', name: 'whatever', vramTotal: 1, vramUsed: 0 },
    ]);
    expect(d).toHaveLength(2);
    expect(d[0]).toMatchObject({ vendor: 'amd', kind: 'discrete', memTotalMB: 16368, backend: 'vulkan', backendStatus: 'experimental' });
    expect(d[0].memFreeMB).toBe(16368 - 572);
    expect(d[1].kind).toBe('integrated');
  });
});

describe('parseWinRegistry', () => {
  it('reads the 64-bit memory size and avoids the 4 GB AdapterRAM cap', () => {
    const json = JSON.stringify([
      { DriverDesc: 'AMD Radeon RX 7900 XTX', 'HardwareInformation.qwMemorySize': 25753026560, 'HardwareInformation.MemorySize': 4293918720 },
      { DriverDesc: 'Intel(R) UHD Graphics 770', 'HardwareInformation.qwMemorySize': null, 'HardwareInformation.MemorySize': 134217728 },
      { DriverDesc: 'Microsoft Basic Display Adapter' },
    ]);
    const d = parseWinRegistry(json);
    expect(d).toHaveLength(2);
    expect(d[0]).toMatchObject({ name: 'AMD Radeon RX 7900 XTX', vendor: 'amd', kind: 'discrete', memTotalMB: 24560, memFreeMB: null });
    expect(d[1]).toMatchObject({ vendor: 'intel', kind: 'integrated' });
  });
  it('accepts a single object instead of an array', () => {
    expect(parseWinRegistry(JSON.stringify({ DriverDesc: 'Intel(R) Arc(TM) A770 Graphics', 'HardwareInformation.qwMemorySize': 17179869184 }))[0])
      .toMatchObject({ vendor: 'intel', kind: 'discrete', memTotalMB: 16384 });
  });
});

describe('parseMacProfiler', () => {
  it('reports Apple Silicon as one unified device sized to system memory', () => {
    const json = JSON.stringify({ SPDisplaysDataType: [{ sppci_model: 'Apple M3 Pro', sppci_cores: '18', spdisplays_vendor: 'sppci_vendor_Apple' }] });
    const d = parseMacProfiler(json, 18 * 1024 ** 3);
    expect(d).toEqual([expect.objectContaining({ id: 'metal:0', name: 'Apple M3 Pro', vendor: 'apple', kind: 'unified', memTotalMB: 18432, backend: 'metal', backendStatus: 'supported' })]);
  });
  it('parses Intel Mac discrete AMD GPUs as experimental', () => {
    const json = JSON.stringify({ SPDisplaysDataType: [{ sppci_model: 'AMD Radeon Pro 5500M', spdisplays_vram: '8 GB' }, { sppci_model: 'Intel UHD Graphics 630', spdisplays_vram: '1536 MB' }] });
    const d = parseMacProfiler(json, 32 * 1024 ** 3);
    expect(d[0]).toMatchObject({ vendor: 'amd', kind: 'discrete', memTotalMB: 8192, backendStatus: 'experimental' });
    expect(d[1]).toMatchObject({ vendor: 'intel', kind: 'integrated' });
  });
});

describe('memory parsers', () => {
  it('reads MemAvailable from /proc/meminfo', () => {
    expect(parseMemAvailable('MemTotal:       32768000 kB\nMemFree:  1000 kB\nMemAvailable:   20480000 kB\n')).toBe(20000);
  });
  it('sums free, inactive and speculative pages from vm_stat', () => {
    const out = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:                               65536.\nPages active:  1.\nPages inactive:                           65536.\nPages speculative:                        0.\n';
    expect(parseVmStat(out)).toBe(2048);
  });
});

describe('mergeDevices', () => {
  it('keeps nvidia-smi data over registry duplicates and the laptop dGPU wins pickDevice', () => {
    const smi = parseNvidiaSmi('0, NVIDIA GeForce RTX 4060 Laptop GPU, 8188, 7400, 566.36');
    const reg = parseWinRegistry(JSON.stringify([
      { DriverDesc: 'NVIDIA GeForce RTX 4060 Laptop GPU', 'HardwareInformation.qwMemorySize': 8585740288 },
      { DriverDesc: 'Intel(R) Iris(R) Xe Graphics', 'HardwareInformation.MemorySize': 1073741824 },
    ]));
    const devices = mergeDevices(smi, reg);
    expect(devices).toHaveLength(2);
    expect(devices.find((x) => x.vendor === 'nvidia')?.memFreeMB).toBe(7400);
    const hw = { os: 'windows', arch: 'x64', cpu: { model: 'x', cores: 8, threads: 16, ghz: 3, avx2: true }, ramTotalMB: 16384, ramFreeMB: 8000, devices, probedAt: '', notes: [] } as const;
    expect(pickDevice(hw as never)?.vendor).toBe('nvidia');
  });
});
