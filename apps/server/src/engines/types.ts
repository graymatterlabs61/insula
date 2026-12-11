export type EngineId = 'llama' | 'sd';

export interface EngineStatus {
  id: EngineId;
  state: 'stopped' | 'starting' | 'ready' | 'error';
  message?: string;
  version?: string;
  url?: string;
  loadedModel?: string | null;
}

export type ChatContent =
  | string
  | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } } | { type: 'input_audio'; input_audio: { data: string; format: 'wav' | 'mp3' } }>;

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: ChatContent;
}

export interface ChatRequest {
  modelId: string;
  files: Record<string, string>;
  messages: ChatMessage[];
  ctx: number;
  gpuLayers?: number | null;
  temperature?: number;
  maxTokens?: number;
}

export interface ChatDelta {
  content?: string;
  reasoning?: string;
  done?: boolean;
  tokensPerSecond?: number;
  promptTokens?: number;
  completionTokens?: number;
}

export interface GenRequest {
  kind: 'img' | 'vid';
  manifestId: string;
  variantId: string;
  recipe: string;
  /** role -> absolute path on disk */
  files: Record<string, string>;
  prompt: string;
  negative?: string;
  width: number;
  height: number;
  steps: number;
  cfg: number;
  seed: number;
  sampler?: string;
  strength?: number;
  initImage?: Buffer;
  /** 1-channel PNG: 255 repaints, 0 keeps. */
  maskImage?: Buffer;
  refImages?: Buffer[];
  loras?: { path: string; weight: number }[];
  frames?: number;
  fps?: number;
  batch?: number;
  /** Enhance/upscale: hires pass with an upscaler name (built-in or model stem). */
  upscale?: { upscaler: string; scale: number; denoise: number };
  lowMemory?: { textEncoderOnCpu?: boolean; vaeTiling?: boolean; offload?: boolean };
}

export interface GenProgress {
  stage: string;
  step: number | null;
  total: number | null;
  elapsedMs: number;
}

export interface GenResult {
  images: Buffer[];
  video?: Buffer;
  mime: string;
  seed: number;
  seconds: number;
}

export class EngineError extends Error {
  constructor(message: string, readonly code: 'missing' | 'oom' | 'failed' | 'cancelled' | 'bad_request' | 'unavailable' = 'failed') {
    super(message);
  }
}

export interface EngineAdapter {
  readonly id: EngineId;
  status(): EngineStatus;
  start(): Promise<void>;
  stop(): Promise<void>;
  chat?(req: ChatRequest, signal: AbortSignal): AsyncIterable<ChatDelta>;
  generate?(req: GenRequest, onProgress: (p: GenProgress) => void, signal: AbortSignal): Promise<GenResult>;
  /** Free GPU memory held by this engine. */
  unload(): Promise<void>;
  holdsMemory(): boolean;
}

export const isOomMessage = (m: string) => /out of memory|cudaMalloc|failed to allocate|ErrorOutOfDeviceMemory|insufficient memory|\boom\b/i.test(m);
