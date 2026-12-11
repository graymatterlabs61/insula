import type { HardwareProfile } from '../src/types.ts';

/**
 * Hardware profiles for tests only. Not shipped. Numbers are typical values for each configuration, not a specific PC.
 */
export interface SimulatedMachine {
  id: string;
  label: string;
  profile: HardwareProfile;
}

const at = '2026-12-07T00:00:00.000Z';

export const SIMULATED_MACHINES: SimulatedMachine[] = [
  {
    id: 'laptop-4060-8gb',
    label: 'Gaming laptop, RTX 4060 8 GB, 16 GB RAM',
    profile: {
      os: 'windows', arch: 'x64', probedAt: at, notes: [],
      cpu: { model: 'Intel Core i7-13700H', cores: 14, threads: 20, ghz: 2.4, avx2: true },
      ramTotalMB: 16384, ramFreeMB: 9200,
      devices: [
        { id: 'gpu1', name: 'Intel(R) Iris(R) Xe Graphics', vendor: 'intel', kind: 'integrated', memTotalMB: 2048, memFreeMB: null, backend: 'vulkan', backendStatus: 'experimental' },
        { id: 'gpu0', name: 'NVIDIA GeForce RTX 4060 Laptop GPU', vendor: 'nvidia', kind: 'discrete', memTotalMB: 8188, memFreeMB: 7400, backend: 'cuda', backendStatus: 'supported' },
      ],
    },
  },
  {
    id: 'desk-3060-12gb',
    label: 'Desktop, RTX 3060 12 GB, 32 GB RAM',
    profile: {
      os: 'linux', arch: 'x64', probedAt: at, notes: [],
      cpu: { model: 'AMD Ryzen 5 5600X', cores: 6, threads: 12, ghz: 3.7, avx2: true },
      ramTotalMB: 32768, ramFreeMB: 24000,
      devices: [{ id: 'gpu0', name: 'NVIDIA GeForce RTX 3060', vendor: 'nvidia', kind: 'discrete', memTotalMB: 12288, memFreeMB: 11800, backend: 'cuda', backendStatus: 'supported' }],
    },
  },
  {
    id: 'desk-3090-24gb',
    label: 'Desktop, RTX 3090 24 GB, 64 GB RAM',
    profile: {
      os: 'windows', arch: 'x64', probedAt: at, notes: [],
      cpu: { model: 'AMD Ryzen 9 5900X', cores: 12, threads: 24, ghz: 3.7, avx2: true },
      ramTotalMB: 65536, ramFreeMB: 48000,
      devices: [{ id: 'gpu0', name: 'NVIDIA GeForce RTX 3090', vendor: 'nvidia', kind: 'discrete', memTotalMB: 24576, memFreeMB: 23500, backend: 'cuda', backendStatus: 'supported' }],
    },
  },
  {
    id: 'm3pro-18gb',
    label: 'MacBook Pro, M3 Pro, 18 GB',
    profile: {
      os: 'macos', arch: 'arm64', probedAt: at, notes: [],
      cpu: { model: 'Apple M3 Pro', cores: 12, threads: 12, ghz: 4.0, avx2: null },
      ramTotalMB: 18432, ramFreeMB: 9000,
      devices: [{ id: 'gpu0', name: 'Apple M3 Pro', vendor: 'apple', kind: 'unified', memTotalMB: 18432, memFreeMB: null, backend: 'metal', backendStatus: 'supported' }],
    },
  },
  {
    id: 'rx7800xt-16gb',
    label: 'Desktop, Radeon RX 7800 XT 16 GB, 32 GB RAM',
    profile: {
      os: 'linux', arch: 'x64', probedAt: at, notes: [],
      cpu: { model: 'AMD Ryzen 7 7700', cores: 8, threads: 16, ghz: 3.8, avx2: true },
      ramTotalMB: 32768, ramFreeMB: 25000,
      devices: [{ id: 'gpu0', name: 'AMD Radeon RX 7800 XT', vendor: 'amd', kind: 'discrete', memTotalMB: 16368, memFreeMB: 15800, backend: 'vulkan', backendStatus: 'experimental' }],
    },
  },
  {
    id: 'm4max-64gb',
    label: 'MacBook Pro, M4 Max, 64 GB',
    profile: {
      os: 'macos', arch: 'arm64', probedAt: at, notes: [],
      cpu: { model: 'Apple M4 Max', cores: 16, threads: 16, ghz: 4.5, avx2: null },
      ramTotalMB: 65536, ramFreeMB: 40000,
      devices: [{ id: 'gpu0', name: 'Apple M4 Max', vendor: 'apple', kind: 'unified', memTotalMB: 65536, memFreeMB: null, backend: 'metal', backendStatus: 'supported' }],
    },
  },
  {
    // A real machine: nvidia-smi and the sd-server.log of a working Z-Image bf16 run (2026-12-08).
    id: 'laptop-5070ti-12gb',
    label: 'Gaming laptop, RTX 5070 Ti Laptop 12 GB, 32 GB RAM (real profile)',
    profile: {
      os: 'windows', arch: 'x64', probedAt: at, notes: [],
      cpu: { model: 'Intel(R) Core(TM) Ultra 9 275HX', cores: 24, threads: 24, ghz: 2.7, avx2: true },
      ramTotalMB: 32189, ramFreeMB: 12288,
      devices: [{ id: 'gpu0', name: 'NVIDIA GeForce RTX 5070 Ti Laptop GPU', vendor: 'nvidia', kind: 'discrete', memTotalMB: 12227, memFreeMB: 11542, backend: 'cuda', backendStatus: 'supported' }],
    },
  },
  {
    id: 'cpu-16gb',
    label: 'Thin laptop, no GPU, 16 GB RAM',
    profile: {
      os: 'linux', arch: 'x64', probedAt: at, notes: [],
      cpu: { model: 'AMD Ryzen 7 5800U', cores: 8, threads: 16, ghz: 1.9, avx2: true },
      ramTotalMB: 16384, ramFreeMB: 10000,
      devices: [],
    },
  },
];

export function simulatedMachine(id: string): SimulatedMachine {
  const m = SIMULATED_MACHINES.find((x) => x.id === id);
  if (!m) throw new Error(`unknown simulated machine ${id}`);
  return m;
}
