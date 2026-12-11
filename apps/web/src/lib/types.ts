import type { Device, Grade, HardwareProfile, ModelManifest, Tier } from '@graymatterlabs/core';

export type { Device, Grade, HardwareProfile, ModelManifest, Tier };

export interface CatalogModel {
  manifest: ModelManifest;
  sizes: Record<string, number>;
  installed: Record<string, boolean>;
  /** Set for models Insula made from files it found on this computer (another app's folder, or your own files). */
  local?: { app: string; path: string };
  modelId: string;
  recommended: string;
  grades: Record<string, Grade>;
}

export interface HardwareResp {
  profile: HardwareProfile;
  device: Device | null;
  budgetMB: number;
  measurementWarnings?: string[];
}

export interface LibrarySummary {
  models: number;
  files: number;
  bytes: number;
  duplicates: number;
  skipped: number;
  skippedReasons?: Record<string, number>;
  roots: { path: string; source: string; exists: boolean; auto?: boolean }[];
  /** Other apps whose model folders Insula found. */
  found?: FoundApp[];
  scannedAt: string | null;
}

export interface FoundApp {
  app: string;
  enabled: boolean;
  folders: { path: string; via: string }[];
  models: number;
  loras: number;
}

export interface NotUsable {
  path: string;
  name: string;
  app: string;
  reason: string;
}

export interface LibraryResp {
  summary: LibrarySummary;
  unmatched: { path: string; name: string; size: number; category: string; format: string; root: string }[];
  duplicates: { path: string; name: string; size: number }[][];
  notUsable?: NotUsable[];
}

export type JobMode = 'generate' | 'transform' | 'edit' | 'inpaint' | 'uncrop' | 'upscale' | 'video';

export interface JobInput {
  mode: JobMode;
  /** false = Normal view: adult rules stay off even when adult mode is on. */
  adult?: boolean;
  modelId: string;
  variantId?: string;
  prompt: string;
  negative?: string;
  width?: number;
  height?: number;
  steps?: number;
  cfg?: number;
  seed?: number;
  strength?: number;
  batch?: number;
  initImage?: string;
  loras?: { path: string; weight: number }[];
  mask?: string;
  uncrop?: { left: number; right: number; top: number; bottom: number };
  frames?: number;
  fps?: number;
}

export interface Job {
  id: string;
  kind: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  input: JobInput;
  progress: { stage: string; step: number | null; total: number | null; elapsedMs: number } | null;
  error: string | null;
  outputIds: string[];
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export type { LoraArch } from '@graymatterlabs/core';

export interface LoraEntry {
  path: string;
  name: string;
  rel: string;
  sizeBytes: number;
  arch: import('@graymatterlabs/core').LoraArch | null;
  triggers: string[];
  /** The app whose folder holds it; absent for Insula's own folders. */
  app?: string;
}

export interface Recipe {
  mode: string;
  modelId: string;
  modelName: string;
  variantId: string;
  license: string;
  prompt: string;
  negative?: string;
  width: number;
  height: number;
  steps: number;
  cfg: number;
  seed: number;
  strength?: number;
  frames?: number;
  fps?: number;
  loras?: { path: string; weight: number }[];
  engine: string;
  seconds?: number;
  /** Made under adult rules. Shown in the 18+ view only. */
  adult?: boolean;
}

export interface Output {
  id: string;
  jobId: string | null;
  kind: 'image' | 'video';
  path: string;
  mime: string;
  width: number | null;
  height: number | null;
  recipe: Recipe;
  createdAt: string;
}

export interface SafetyStatus {
  packInstalled: boolean;
  missing: string[];
  adultAvailable: boolean;
  adultEnabled: boolean;
  reason: string | null;
}

export interface Bot {
  id: string;
  name: string;
  instructions: string;
  modelId?: string;
}

export interface ChatSummary {
  id: string;
  title: string;
  modelId: string | null;
  createdAt: string;
}

export interface DirListing {
  path: string;
  parent: string | null;
  dirs: { name: string; path: string }[];
  roots: string[];
}

export interface Settings {
  version: string;
  home: string;
  modelsDir: string;
  outputsDir: string;
  defaultModelsDir: string;
  defaultOutputsDir: string;
  bots: Bot[];
  hfToken: string | null;
  engineBins: { llama: string | null; sd: string | null };
  safety: SafetyStatus;
  showUnfiltered: boolean;
  /** Use models found in other apps' folders. */
  findOtherApps: boolean;
  /** Apps the user turned off. */
  hiddenApps: string[];
  /** Check the signed online model list for new models. */
  onlineModels: boolean;
  /** Web search in chat: a SearXNG address, or a Brave Search key (shown masked). */
  searchUrl: string | null;
  braveKey: string | null;
}

export interface WebSource {
  id: string;
  title: string;
  url: string;
  snippet?: string;
}

export interface EngineStatus {
  id: string;
  state: 'stopped' | 'starting' | 'ready' | 'error';
  message?: string;
  url?: string;
  loadedModel?: string | null;
}

export interface EnginesResp {
  key: string;
  bins: { llama: string | null; sd: string | null };
  lock: { generatedAt: string | null; llama: string | null; sd: string | null } | null;
  engines: EngineStatus[];
}

export interface DownloadState {
  id: string;
  modelId: string;
  variantId: string;
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  received: number;
  total: number;
  file: string | null;
  error: string | null;
}

export type ChatPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };

/** A message as the server stores and the engine takes it: text, or text and images for models that can see. */
export interface ChatMsg {
  role: 'system' | 'user' | 'assistant';
  content: string | ChatPart[];
}

export interface ChatEvent {
  type: 'start' | 'delta' | 'done' | 'error' | 'search' | 'sources';
  /** Web search: what was looked up, and what came back. */
  query?: string;
  sources?: WebSource[];
  content?: string;
  reasoning?: string;
  error?: string;
  chatId?: string;
  model?: string;
  tokensPerSecond?: number;
}

export interface VramSample {
  deviceId: string;
  usedMB: number;
  totalMB: number;
  at: number;
}

export type ServerEventType =
  | 'job.queued' | 'job.progress' | 'job.done' | 'job.failed' | 'job.cancelled'
  | 'download.progress' | 'download.done' | 'download.failed'
  | 'engine.status' | 'hardware.sample' | 'library.changed' | 'settings.changed' | 'outputs.changed';
