import type {
  CatalogModel, ChatEvent, ChatMsg, DownloadState, EnginesResp, HardwareResp, Job, JobInput, LibraryResp, Output, ServerEventType, Settings, LoraEntry, Bot, ChatSummary, DirListing } from './types.ts';

export type EventHandler = (type: ServerEventType, payload: any) => void;

export interface Api {
  hardware(): Promise<HardwareResp>;
  rescan(): Promise<void>;
  catalog(): Promise<{ models: CatalogModel[] }>;
  library(): Promise<LibraryResp>;
  loras(): Promise<LoraEntry[]>;
  scanLibrary(): Promise<void>;
  folders(): Promise<{ roots: LibraryResp['summary']['roots']; candidates: { path: string; source: string; adopted: boolean }[] }>;
  adopt(path: string, source?: string): Promise<void>;
  forget(path: string): Promise<void>;
  submitJob(input: JobInput): Promise<Job>;
  cancelJob(id: string): Promise<void>;
  job(id: string): Promise<Job>;
  outputs(): Promise<Output[]>;
  deleteOutput(id: string): Promise<void>;
  fileUrl(o: Output): string;
  chat(body: { modelId?: string; messages: ChatMsg[]; chatId?: string; search?: boolean }, onEvent: (e: ChatEvent) => void, signal: AbortSignal): Promise<void>;
  enhance(prompt: string): Promise<string>;
  /** Base64 16 kHz mono WAV in, transcript out, on the local ASR model. */
  transcribe(audio: string): Promise<{ text: string; language: string | null }>;
  settings(): Promise<Settings>;
  patchSettings(p: { hfToken?: string | null; engineBins?: { llama?: string | null; sd?: string | null }; modelsDir?: string | null; outputsDir?: string | null; bots?: Bot[]; findOtherApps?: boolean; hiddenApps?: string[]; onlineModels?: boolean; searchUrl?: string | null; braveKey?: string | null }): Promise<void>;
  chats(): Promise<ChatSummary[]>;
  chatMessages(id: string): Promise<ChatMsg[]>;
  deleteChat(id: string): Promise<void>;
  dirs(path?: string): Promise<DirListing>;
  setUnfiltered(enabled: boolean, confirmAdult: boolean): Promise<void>;
  setAdult(enabled: boolean, confirmAdult: boolean): Promise<void>;
  engines(): Promise<EnginesResp>;
  restartEngine(id: string): Promise<void>;
  installEngine(id: string): Promise<{ bin: string }>;
  downloads(): Promise<DownloadState[]>;
  startDownload(modelId: string, variantId: string): Promise<DownloadState>;
  /** Library's Untested shelf: trending chat models on Hugging Face, or search hits for q. */
  hfModels(q?: string): Promise<{ models: CatalogModel[]; error: string | null }>;
  hfDownload(modelId: string, variantId: string): Promise<DownloadState>;
  cancelDownload(id: string): Promise<void>;
  subscribe(h: EventHandler): () => void;
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

async function req<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const r = await fetch(path, {
    ...init,
    credentials: 'same-origin',
    headers: init?.json !== undefined ? { 'content-type': 'application/json', ...init?.headers } : init?.headers,
    body: init?.json !== undefined ? JSON.stringify(init.json) : init?.body,
  });
  const text = await r.text();
  const data = text ? JSON.parse(text) : {};
  if (!r.ok) throw new ApiError(data.error ?? `Request failed (${r.status})`, r.status, data.code);
  return data as T;
}

const EVENT_TYPES: ServerEventType[] = [
  'job.queued', 'job.progress', 'job.done', 'job.failed', 'job.cancelled', 'download.progress', 'download.done', 'download.failed',
  'engine.status', 'hardware.sample', 'library.changed', 'settings.changed', 'outputs.changed',
];

export const liveApi: Api = {
  hardware: () => req('/api/hardware'),
  rescan: () => req('/api/hardware/rescan', { method: 'POST', json: {} }),
  catalog: () => req('/api/catalog'),
  library: () => req('/api/library'),
  loras: async () => (await req<{ loras: LoraEntry[] }>('/api/loras')).loras,
  scanLibrary: () => req('/api/library/scan', { method: 'POST', json: {} }),
  folders: () => req('/api/folders'),
  adopt: (path, source) => req('/api/folders', { method: 'POST', json: { path, source } }),
  forget: (path) => req('/api/folders', { method: 'DELETE', json: { path } }),
  submitJob: async (input) => (await req<{ job: Job }>('/api/jobs', { method: 'POST', json: input })).job,
  cancelJob: (id) => req(`/api/jobs/${id}/cancel`, { method: 'POST', json: {} }),
  job: async (id) => (await req<{ job: Job }>(`/api/jobs/${id}`)).job,
  outputs: async () => (await req<{ outputs: Output[] }>('/api/outputs?limit=500')).outputs,
  deleteOutput: (id) => req(`/api/outputs/${id}`, { method: 'DELETE' }),
  fileUrl: (o) => `/api/outputs/${o.id}/file`,
  chats: async () => (await req<{ chats: ChatSummary[] }>('/api/chats')).chats,
  chatMessages: async (id) => (await req<{ messages: ChatMsg[] }>(`/api/chats/${encodeURIComponent(id)}`)).messages,
  deleteChat: async (id) => void (await req(`/api/chats/${encodeURIComponent(id)}`, { method: 'DELETE' })),
  dirs: (path) => req(`/api/fs/dirs${path ? `?path=${encodeURIComponent(path)}` : ''}`),
  async chat(body, onEvent, signal) {
    const r = await fetch('/api/chat', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
    if (!r.ok || !r.body) {
      const t = await r.text();
      throw new ApiError((t && JSON.parse(t).error) || `Chat failed (${r.status})`, r.status);
    }
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (line.startsWith('data: ')) onEvent(JSON.parse(line.slice(6)));
      }
    }
  },
  enhance: async (prompt) => (await req<{ prompt: string }>('/api/prompt/enhance', { method: 'POST', json: { prompt } })).prompt,
  transcribe: (audio) => req('/api/transcribe', { method: 'POST', json: { audio } }),
  settings: () => req('/api/settings'),
  patchSettings: (p) => req('/api/settings', { method: 'PATCH', json: p }),
  setUnfiltered: (enabled, confirmAdult) => req('/api/settings/unfiltered', { method: 'POST', json: { enabled, confirmAdult } }),
  setAdult: (enabled, confirmAdult) => req('/api/settings/adult', { method: 'POST', json: { enabled, confirmAdult } }),
  engines: () => req('/api/engines'),
  restartEngine: (id) => req(`/api/engines/${id}/restart`, { method: 'POST', json: {} }),
  installEngine: (id) => req(`/api/engines/${id}/install`, { method: 'POST', json: {} }),
  downloads: async () => (await req<{ downloads: DownloadState[] }>('/api/downloads')).downloads,
  startDownload: async (modelId, variantId) => (await req<{ download: DownloadState }>('/api/downloads', { method: 'POST', json: { modelId, variantId } })).download,
  hfModels: (q) => req(`/api/library/hf${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  hfDownload: async (modelId, variantId) => (await req<{ download: DownloadState }>('/api/library/hf/download', { method: 'POST', json: { modelId, variantId } })).download,
  cancelDownload: (id) => req(`/api/downloads/${id}`, { method: 'DELETE' }),
  subscribe(h) {
    const es = new EventSource('/api/events');
    for (const t of EVENT_TYPES) es.addEventListener(t, (e) => h(t, JSON.parse((e as MessageEvent).data)));
    return () => es.close();
  },
};

/** Connects to the Insula server that served this page. Throws when it does not answer. */
export async function connectApi(): Promise<Api> {
  // Pages served by Insula already carry a session; under the Vite dev server this hands one out.
  await fetch('/api/session', { credentials: 'same-origin', signal: AbortSignal.timeout(3000) }).catch(() => null);
  const r = await fetch('/api/health', { credentials: 'same-origin', signal: AbortSignal.timeout(3000) });
  if (!r.ok || !(await r.json()).ok) throw new Error('Insula server did not answer.');
  return liveApi;
}
