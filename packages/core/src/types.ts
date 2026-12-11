export type Vendor = 'nvidia' | 'amd' | 'intel' | 'apple' | 'other';
export type Backend = 'cuda' | 'metal' | 'vulkan' | 'rocm' | 'cpu';
export type BackendStatus = 'supported' | 'experimental' | 'unsupported';

/** One compute device the engines could use. CPU is not a Device; it lives on HardwareProfile. */
export interface Device {
  id: string;
  name: string;
  vendor: Vendor;
  kind: 'discrete' | 'integrated' | 'unified';
  memTotalMB: number;
  /** null when the OS does not report free memory for this device */
  memFreeMB: number | null;
  backend: Backend;
  backendStatus: BackendStatus;
  driver?: string;
}

export interface CpuInfo {
  model: string;
  cores: number;
  threads: number;
  ghz: number;
  avx2: boolean | null;
}

export interface HardwareProfile {
  os: 'windows' | 'macos' | 'linux';
  arch: string;
  cpu: CpuInfo;
  ramTotalMB: number;
  ramFreeMB: number;
  devices: Device[];
  probedAt: string;
  notes: string[];
}

export type Tier = 'best' | 'good' | 'slow' | 'cpu' | 'none';

export interface Grade {
  tier: Tier;
  basis: 'estimated' | 'measured';
  needMB: number;
  budgetMB: number;
  deviceId: string | null;
  /** Fallbacks the engine must use to reach this tier, in plain words. */
  plan: string[];
  speed: { value: number; low: number; high: number; unit: 's/img' | 's/clip' | 'tok/s' } | null;
  ctx?: { usable: number; max: number };
  /** One plain sentence explaining the grade. */
  reason: string;
  /** true when the device spec came from a heuristic, not the GPU table */
  rough: boolean;
}

export interface Measurement {
  modelId: string;
  variantId: string;
  deviceId: string | null;
  backend: Backend;
  settingsKey: string;
  peakMB: number | null;
  seconds: number | null;
  tokensPerSecond?: number | null;
  oom: boolean;
  at: string;
  /** local: this machine. community: a shared file from the same GPU model. */
  source?: 'local' | 'community';
  /** GPU name the community measurement came from. */
  gpu?: string;
}

export interface ModelGrades {
  modelId: string;
  recommended: string;
  grades: Record<string, Grade>;
}

export const TIER_ORDER: Tier[] = ['best', 'good', 'slow', 'cpu', 'none'];
export const TIER_LABEL: Record<Tier, string> = {
  best: 'Best',
  good: 'Good',
  slow: 'Slow',
  cpu: 'CPU only',
  none: 'Not capable',
};
/** CSS colors per tier. The web app sets --tier-* for its light and dark themes (apps/web/src/styles.css). */
export const TIER_COLOR: Record<Tier, string> = {
  best: 'var(--tier-best)',
  good: 'var(--tier-good)',
  slow: 'var(--tier-slow)',
  cpu: 'var(--tier-cpu)',
  none: 'var(--tier-none)',
};
