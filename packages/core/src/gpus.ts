import type { Vendor } from './types.ts';

/**
 * Rough throughput figures used only for speed estimates. tflops = dense FP16 tensor
 * (or FP16/FP32 shader rate where there are no tensor units). Estimates, not benchmarks:
 * measured runs replace them on the user's machine.
 */
export interface GpuSpec {
  key: string;
  vendor: Vendor;
  tflops: number;
  bandwidthGBs: number;
  memGB: number;
}

const T: Array<[string, Vendor, number, number, number]> = [
  // NVIDIA desktop
  ['rtx 4090', 'nvidia', 165, 1008, 24], ['rtx 4080 super', 'nvidia', 104, 736, 16], ['rtx 4080', 'nvidia', 97, 717, 16],
  // RTX 50 (Blackwell). FP16 shader TFLOPS = 2 x FP32 at boost clock; laptop rows assume the top power limit.
  ['rtx 5090', 'nvidia', 210, 1792, 32], ['rtx 5080', 'nvidia', 113, 960, 16], ['rtx 5070 ti', 'nvidia', 88, 896, 16],
  ['rtx 5070', 'nvidia', 62, 672, 12], ['rtx 5060 ti', 'nvidia', 47, 448, 16], ['rtx 5060', 'nvidia', 38, 448, 8], ['rtx 5050', 'nvidia', 26, 320, 8],
  ['rtx 5090 laptop', 'nvidia', 90, 896, 24], ['rtx 5080 laptop', 'nvidia', 70, 896, 16], ['rtx 5070 ti laptop', 'nvidia', 52, 672, 12],
  ['rtx 5070 laptop', 'nvidia', 40, 384, 8], ['rtx 5060 laptop', 'nvidia', 33, 384, 8], ['rtx 5050 laptop', 'nvidia', 26, 384, 8],
  ['rtx 4070 ti super', 'nvidia', 88, 672, 16], ['rtx 4070 ti', 'nvidia', 80, 504, 12], ['rtx 4070 super', 'nvidia', 71, 504, 12],
  ['rtx 4070', 'nvidia', 58, 504, 12], ['rtx 4060 ti', 'nvidia', 44, 288, 8], ['rtx 4060', 'nvidia', 30, 272, 8],
  ['rtx 3090 ti', 'nvidia', 80, 1008, 24], ['rtx 3090', 'nvidia', 71, 936, 24], ['rtx 3080 ti', 'nvidia', 68, 912, 12],
  ['rtx 3080', 'nvidia', 59, 760, 10], ['rtx 3070 ti', 'nvidia', 43, 608, 8], ['rtx 3070', 'nvidia', 40, 448, 8],
  ['rtx 3060 ti', 'nvidia', 32, 448, 8], ['rtx 3060', 'nvidia', 25, 360, 12], ['rtx 3050', 'nvidia', 18, 224, 8],
  ['rtx 2080 ti', 'nvidia', 54, 616, 11], ['rtx 2080', 'nvidia', 40, 448, 8], ['rtx 2070', 'nvidia', 30, 448, 8],
  ['rtx 2060', 'nvidia', 26, 336, 6], ['gtx 1660', 'nvidia', 10, 192, 6], ['gtx 1080 ti', 'nvidia', 11, 484, 11],
  ['gtx 1070', 'nvidia', 6.5, 256, 8], ['rtx a6000', 'nvidia', 77, 768, 48], ['rtx 6000 ada', 'nvidia', 182, 960, 48],
  // NVIDIA laptop
  ['rtx 4090 laptop', 'nvidia', 82, 576, 16], ['rtx 4080 laptop', 'nvidia', 62, 432, 12], ['rtx 4070 laptop', 'nvidia', 33, 256, 8],
  ['rtx 4060 laptop', 'nvidia', 28, 256, 8], ['rtx 4050 laptop', 'nvidia', 20, 192, 6], ['rtx 3080 laptop', 'nvidia', 38, 448, 8],
  ['rtx 3070 laptop', 'nvidia', 32, 448, 8], ['rtx 3060 laptop', 'nvidia', 21, 336, 6], ['rtx 3050 laptop', 'nvidia', 12, 192, 4],
  // AMD
  ['rx 9070 xt', 'amd', 97, 640, 16], ['rx 9070', 'amd', 72, 640, 16], ['rx 7900 xtx', 'amd', 123, 960, 24],
  ['rx 7900 xt', 'amd', 103, 800, 20], ['rx 7900 gre', 'amd', 92, 576, 16], ['rx 7800 xt', 'amd', 74, 624, 16],
  ['rx 7700 xt', 'amd', 70, 432, 12], ['rx 7600 xt', 'amd', 45, 288, 16], ['rx 7600', 'amd', 43, 288, 8],
  ['rx 6950 xt', 'amd', 47, 576, 16], ['rx 6900 xt', 'amd', 46, 512, 16], ['rx 6800 xt', 'amd', 41, 512, 16],
  ['rx 6800', 'amd', 32, 512, 16], ['rx 6700 xt', 'amd', 26, 384, 12], ['rx 6600 xt', 'amd', 21, 256, 8], ['rx 6600', 'amd', 18, 224, 8],
  // Intel
  ['arc b580', 'intel', 30, 456, 12], ['arc b570', 'intel', 26, 380, 10], ['arc a770', 'intel', 39, 560, 16], ['arc a750', 'intel', 34, 512, 8],
  // Apple (unified memory; memGB is the common config, the probe reports the real size)
  ['m1', 'apple', 2.6, 68, 16], ['m1 pro', 'apple', 5.2, 200, 16], ['m1 max', 'apple', 10.4, 400, 32], ['m1 ultra', 'apple', 21, 800, 64],
  ['m2', 'apple', 3.6, 100, 16], ['m2 pro', 'apple', 6.8, 200, 16], ['m2 max', 'apple', 13.6, 400, 32], ['m2 ultra', 'apple', 27.2, 800, 64],
  ['m3', 'apple', 4.1, 100, 16], ['m3 pro', 'apple', 7.4, 150, 18], ['m3 max', 'apple', 16.4, 400, 36], ['m3 ultra', 'apple', 32, 800, 96],
  ['m4', 'apple', 4.3, 120, 16], ['m4 pro', 'apple', 9.2, 273, 24], ['m4 max', 'apple', 18.4, 546, 36],
];

export const GPU_TABLE: GpuSpec[] = T.map(([key, vendor, tflops, bandwidthGBs, memGB]) => ({ key, vendor, tflops, bandwidthGBs, memGB }));

const SORTED = [...GPU_TABLE].sort((a, b) => b.key.length - a.key.length);

function normalize(name: string): string {
  return name
    .toLowerCase()
    .replace(/\(tm\)|\(r\)|nvidia|geforce|amd|radeon|intel\(r\)|intel|apple|graphics|gpu/g, ' ')
    .replace(/laptop|mobile|max-q/g, ' laptop ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokens(s: string): string[] {
  return s.split(' ').filter(Boolean);
}

/** Longest table key whose tokens appear in order in the device name. */
export function lookupGpu(name: string): GpuSpec | null {
  const n = tokens(normalize(name));
  for (const spec of SORTED) {
    const k = tokens(spec.key);
    let i = 0;
    for (const t of n) if (t === k[i]) i++;
    if (i === k.length) {
      // "rtx 4060" must not match "rtx 4060 ti" names, and desktop keys must not match laptop names
      const extra = n.filter((t) => !k.includes(t));
      if (extra.includes('ti') && !k.includes('ti')) continue;
      if (extra.includes('super') && !k.includes('super')) continue;
      if (extra.includes('xt') && !k.includes('xt')) continue;
      if (extra.includes('xtx') && !k.includes('xtx')) continue;
      if (extra.includes('laptop') && !k.includes('laptop')) continue;
      if (extra.some((t) => ['pro', 'max', 'ultra'].includes(t)) && spec.vendor === 'apple') continue;
      return spec;
    }
  }
  return null;
}

/** Heuristic spec for GPUs missing from the table. Marked rough by the grader. */
export function roughGpu(vendor: Vendor, memMB: number): GpuSpec {
  const gb = memMB / 1024;
  if (vendor === 'apple') return { key: 'apple (unknown)', vendor, tflops: 4, bandwidthGBs: 120, memGB: gb };
  if (vendor === 'nvidia') return { key: 'nvidia (unknown)', vendor, tflops: Math.max(8, gb * 3.5), bandwidthGBs: Math.max(192, gb * 32), memGB: gb };
  if (vendor === 'amd') return { key: 'amd (unknown)', vendor, tflops: Math.max(6, gb * 3), bandwidthGBs: Math.max(160, gb * 28), memGB: gb };
  if (vendor === 'intel') return { key: 'intel (unknown)', vendor, tflops: Math.max(4, gb * 2), bandwidthGBs: Math.max(90, gb * 25), memGB: gb };
  return { key: 'unknown', vendor, tflops: 4, bandwidthGBs: 100, memGB: gb };
}
