import { create } from 'zustand';
import type { Api } from './api.ts';
import type { CatalogModel, ChatMsg, DownloadState, HardwareResp, Job, JobMode, Output, Settings, VramSample, ChatSummary, WebSource } from './types.ts';

export type Screen = 'studio' | 'chat' | 'video' | 'audio' | '3d' | 'library' | 'gallery' | 'machine' | 'settings';
export const SCREENS: Screen[] = ['studio', 'chat', 'video', 'audio', '3d', 'library', 'gallery', 'machine', 'settings'];

export type Theme = 'light' | 'dark';

/** index.html sets the class before first paint; this keeps it, the store and storage in step. */
export function setTheme(theme: Theme) {
  document.documentElement.className = theme;
  try {
    localStorage.setItem('insula.theme', theme);
  } catch {
    /* private mode: the choice lasts for this tab only */
  }
  useApp.setState({ theme });
}

export interface StudioParams {
  mode: JobMode;
  modelId: string | null;
  variantId: string | null;
  prompt: string;
  negative: string;
  width: number | null;
  height: number | null;
  steps: number | null;
  cfg: number | null;
  seed: number;
  batch: number;
  strength: number;
  initImage: string | null;
  frames: number;
  loras: { path: string; name: string; weight: number }[];
  /** Inpaint mask as a PNG data URL at the image's size. */
  mask: string | null;
  uncrop: { left: number; right: number; top: number; bottom: number };
}

export interface ChatThread {
  id: string;
  title: string;
  modelId: string | null;
  /** A bot's instructions, sent as the system message. */
  system?: string;
  botName?: string;
  createdAt?: string;
  /** Reasoning and timings are shown while the chat is open; only the reply itself is saved. */
  messages: (Omit<ChatMsg, 'content'> & { content: string; images?: string[]; tps?: number; error?: string; reasoning?: string; model?: string; startedAt?: number; firstAt?: number; thinkStart?: number; thinkEnd?: number; search?: { query: string; done: boolean; sources: WebSource[]; error?: string } })[];
}

interface AppState {
  api: Api | null;
  screen: Screen;
  hardware: HardwareResp | null;
  catalog: CatalogModel[];
  settings: Settings | null;
  outputs: Output[];
  jobs: Record<string, Job>;
  activeJobId: string | null;
  selectedOutputId: string | null;
  vram: VramSample[];
  downloads: Record<string, DownloadState>;
  studio: StudioParams;
  video: StudioParams;
  chatModelId: string | null;
  threads: ChatThread[];
  activeThreadId: string | null;
  /** Saved chats from earlier sessions (server), merged with this session's threads in the chat panel. */
  chatHistory: ChatSummary[];
  panelOpen: boolean;
  /** Output open in the create screen's viewer. */
  viewerId: string | null;
  paletteOpen: boolean;
  /** Mic button in the prompt boxes (Settings > Voice input). Off until the user turns it on. */
  voice: boolean;
  theme: Theme;
  /** Image and Video pages: the example wall or the user's own outputs. */
  wall: 'discover' | 'mine';
  /** The Normal / 18+ switch at the top of Chat, Image, Video and Gallery. Starts on Normal every launch. */
  adult: boolean;
  /** Set when 18+ is turned on in Settings, so the switch plays its unlock animation once. */
  unlocked: boolean;
  set:(p: Partial<AppState>) => void;
  setStudio: (p: Partial<StudioParams>) => void;
  setVideo: (p: Partial<StudioParams>) => void;
  go: (s: Screen) => void;
}

const baseParams: StudioParams = {
  mode: 'generate', modelId: null, variantId: null, prompt: '', negative: '', width: null, height: null, steps: null, cfg: null,
  seed: -1, batch: 1, strength: 0.65, initImage: null, frames: 33, loras: [], mask: null, uncrop: { left: 0, right: 0, top: 0, bottom: 0 },
};

function initialScreen(): Screen {
  const h = location.hash.replace('#/', '') as Screen;
  return SCREENS.includes(h) ? h : 'studio';
}

export const useApp = create<AppState>((set) => ({
  api: null,
  screen: initialScreen(),
  voice: localStorage.getItem('insula.voice') === '1',
  theme: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
  wall: 'discover',
  adult: false,
  unlocked: false,
  hardware: null,
  catalog: [],
  settings: null,
  outputs: [],
  jobs: {},
  activeJobId: null,
  selectedOutputId: null,
  vram: [],
  downloads: {},
  studio: { ...baseParams },
  video: { ...baseParams, mode: 'video' },
  chatModelId: null,
  threads: [],
  activeThreadId: null,
  chatHistory: [],
  panelOpen: (() => {
    try {
      return localStorage.getItem('insula.panel') !== '0';
    } catch {
      return true;
    }
  })(),
  viewerId: null,
  paletteOpen: false,
  set: (p) => set(p),
  setStudio: (p) => set((s) => ({ studio: { ...s.studio, ...p } })),
  setVideo: (p) => set((s) => ({ video: { ...s.video, ...p } })),
  go: (screen) => {
    if (location.hash !== `#/${screen}`) history.replaceState(null, '', `#/${screen}`);
    set({ screen });
  },
}));

/** Reload hardware, catalog, settings and outputs from the active API. */
export async function refreshAll() {
  const { api } = useApp.getState();
  if (!api) return;
  const [hardware, cat, settings, outputs] = await Promise.all([api.hardware(), api.catalog(), api.settings(), api.outputs()]);
  useApp.setState({ hardware, catalog: cat.models, settings, outputs });
  pickDefaults();
  void refreshChats();
}

export async function refreshChats() {
  const { api } = useApp.getState();
  if (!api) return;
  try {
    useApp.setState({ chatHistory: await api.chats() });
  } catch {
    /* history is a convenience; the chat itself still works */
  }
}

export async function refreshSettings() {
  const { api } = useApp.getState();
  if (!api) return;
  useApp.setState({ settings: await api.settings() });
}

export async function refreshCatalog() {
  const { api } = useApp.getState();
  if (!api) return;
  const cat = await api.catalog();
  useApp.setState({ catalog: cat.models });
}

const usable = (c: CatalogModel) => ['best', 'good'].includes(c.grades[c.recommended]?.tier);

const rank = (c: CatalogModel) =>
  (Object.values(c.installed).some(Boolean) ? 0 : 10) + (c.manifest.content === 'filtered' ? 0 : c.manifest.content === 'unknown' ? 1 : 5) + (usable(c) ? 0 : 3) - (c.manifest.tags.includes('starter') ? 0.5 : 0);

/** The sensible default among these: installed first, Filtered first, then whatever grades best. */
export const bestModel = (list: CatalogModel[]) => [...list].sort((a, b) => rank(a) - rank(b))[0] as CatalogModel | undefined;

/** Choose sensible default models for each maker. */
export function pickDefaults() {
  const s = useApp.getState();
  const best = (pred: (c: CatalogModel) => boolean) => bestModel(s.catalog.filter(pred));
  const img = best((c) => c.manifest.modality === 'image' && c.manifest.tasks.includes('t2i') && c.manifest.status === 'ready');
  const vid = best((c) => c.manifest.modality === 'video' && c.manifest.status === 'ready');
  const llm = best((c) => c.manifest.modality === 'llm' && c.manifest.tasks.includes('chat') && c.manifest.content !== 'unfiltered');
  if (!s.studio.modelId && img) s.setStudio({ modelId: img.manifest.id, variantId: img.recommended });
  if (!s.video.modelId && vid) s.setVideo({ modelId: vid.manifest.id, variantId: vid.recommended });
  if (!s.chatModelId && llm) useApp.setState({ chatModelId: llm.manifest.id });
}
