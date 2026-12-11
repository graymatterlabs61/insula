import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { Category, FileFormat } from '@graymatterlabs/core';

/** Apps whose model folders Insula looks for. */
export type AppName =
  | 'ComfyUI' | 'Pinokio' | 'A1111/Forge' | 'Fooocus' | 'SwarmUI' | 'Stability Matrix'
  | 'LM Studio' | 'Ollama' | 'Msty' | 'Jan' | 'GPT4All' | 'text-generation-webui' | 'llama.cpp' | 'Hugging Face';

export interface FoundFolder {
  app: AppName;
  path: string;
  /** 'ollama' folders hold manifests and blobs, not model files with names. */
  kind: 'folder' | 'ollama';
  /** Files in this folder that name no category of their own get this one. */
  category?: Category;
  /** Only these formats count here. */
  only?: FileFormat[];
  /** Chat-model folders are not handed to the image engine. */
  llmOnly?: boolean;
  /** How Insula learned about the folder, shown in Library. */
  via: string;
}

export interface SourceFs {
  exists(p: string): boolean;
  isDir(p: string): boolean;
  /** A small text file's contents, or null. */
  read(p: string): string | null;
  /** Names of the folders directly inside p. */
  list(p: string): string[];
}

export const realFs: SourceFs = {
  exists: (p) => existsSync(p),
  isDir: (p) => {
    try {
      return statSync(p).isDirectory();
    } catch {
      return false;
    }
  },
  read: (p) => {
    try {
      const s = statSync(p);
      return s.isFile() && s.size <= 1_000_000 ? readFileSync(p, 'utf8') : null;
    } catch {
      return null;
    }
  },
  list: (p) => {
    try {
      return readdirSync(p, { withFileTypes: true }).filter((d) => d.isDirectory() || d.isSymbolicLink()).map((d) => d.name);
    } catch {
      return [];
    }
  },
};

/** ComfyUI folder keys that hold model files Insula understands. Others (configs, custom_nodes, hypernetworks...) are skipped. */
const YAML_KEYS: Record<string, Category> = {
  checkpoints: 'checkpoints', diffusion_models: 'diffusion_models', unet: 'diffusion_models',
  text_encoders: 'text_encoders', clip: 'text_encoders', vae: 'vae', loras: 'loras',
  controlnet: 'controlnet', upscale_models: 'upscale_models', clip_vision: 'clip_vision', embeddings: 'embeddings', tokenizers: 'tokenizers',
};

/** Model folders listed in a ComfyUI extra_model_paths.yaml (or the Desktop app's extra_models_config.yaml). */
export function parseExtraModelPaths(text: string, yamlDir: string, platform: NodeJS.Platform): { path: string; category: Category }[] {
  const p = platform === 'win32' ? win32 : posix;
  let doc: unknown;
  try {
    doc = parseYaml(text);
  } catch {
    return [];
  }
  if (!doc || typeof doc !== 'object') return [];
  const out: { path: string; category: Category }[] = [];
  for (const section of Object.values(doc as Record<string, unknown>)) {
    if (!section || typeof section !== 'object') continue;
    const s = section as Record<string, unknown>;
    const base = typeof s.base_path === 'string' && s.base_path.trim() ? p.resolve(yamlDir, s.base_path.trim()) : yamlDir;
    for (const [key, value] of Object.entries(s)) {
      const category = YAML_KEYS[key];
      if (!category || typeof value !== 'string') continue;
      for (const line of value.split(/\r?\n/)) {
        const rel = line.trim();
        if (rel) out.push({ path: p.resolve(base, rel), category });
      }
    }
  }
  return out;
}

/**
 * Model folders of other AI apps on this computer: their default places, the folders their own settings point to,
 * and the extra folders a ComfyUI install lists. Only folders that exist are returned, each once.
 */
export function findOtherApps(o: { platform: NodeJS.Platform; home: string; env: Record<string, string | undefined>; fs?: SourceFs }): FoundFolder[] {
  const fs = o.fs ?? realFs;
  const win = o.platform === 'win32';
  const p = win ? win32 : posix;
  const h = (...s: string[]) => p.join(o.home, ...s);
  const drives = win ? ['C', 'D', 'E', 'F', 'G', 'H'].map((d) => `${d}:\\`) : [];
  const appData = win ? (o.env.APPDATA ?? h('AppData', 'Roaming')) : o.platform === 'darwin' ? h('Library', 'Application Support') : (o.env.XDG_CONFIG_HOME ?? h('.config'));
  const localData = win ? (o.env.LOCALAPPDATA ?? h('AppData', 'Local')) : o.platform === 'darwin' ? h('Library', 'Application Support') : (o.env.XDG_DATA_HOME ?? h('.local', 'share'));

  const out: FoundFolder[] = [];
  const key = (x: string) => {
    const r = p.resolve(x);
    return win ? r.toLowerCase() : r;
  };
  const inside = (child: string, parent: string) => key(child) === key(parent) || key(child).startsWith(key(parent).replace(/[\\/]$/, '') + p.sep);
  const add = (f: FoundFolder) => {
    const path = p.resolve(f.path);
    if (!fs.isDir(path)) return;
    if (out.some((x) => key(x.path) === key(path))) return;
    // A category folder inside a folder that is already scanned adds nothing.
    if (f.category && f.kind === 'folder' && out.some((x) => x.kind === 'folder' && !x.category && inside(path, x.path))) return;
    // A whole folder replaces the category folders inside it that were found first, so no file is scanned twice.
    if (!f.category && f.kind === 'folder') {
      for (let i = out.length - 1; i >= 0; i--) if (out[i].kind === 'folder' && out[i].category && inside(out[i].path, path)) out.splice(i, 1);
    }
    out.push({ ...f, path });
  };
  const readJson = (file: string): Record<string, unknown> | null => {
    const t = fs.read(file);
    if (!t) return null;
    try {
      const j = JSON.parse(t.replace(/^﻿/, ''));
      return j && typeof j === 'object' ? (j as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const yamlFolders = (file: string, app: AppName) => {
    const t = fs.read(file);
    if (!t) return;
    for (const f of parseExtraModelPaths(t, p.dirname(file), o.platform)) add({ app, path: f.path, kind: 'folder', category: f.category, via: p.basename(file) });
  };
  const comfyRoot = (root: string, app: AppName, via: string) => {
    if (!fs.isDir(p.join(root, 'models'))) return;
    add({ app, path: p.join(root, 'models'), kind: 'folder', via });
    yamlFolders(p.join(root, 'extra_model_paths.yaml'), app);
  };

  // ComfyUI: the Desktop app's chosen folder first, then the usual install places.
  const desktop = p.join(appData, 'ComfyUI');
  const basePath = str(readJson(p.join(desktop, 'config.json'))?.basePath);
  if (basePath) comfyRoot(p.resolve(basePath), 'ComfyUI', 'ComfyUI Desktop settings');
  yamlFolders(p.join(desktop, 'extra_models_config.yaml'), 'ComfyUI');
  const installs = p.join(localData, 'Comfy-Desktop', 'ComfyUI-Installs');
  for (const name of fs.list(installs)) {
    comfyRoot(p.join(installs, name), 'ComfyUI', 'Comfy Desktop');
    comfyRoot(p.join(installs, name, 'ComfyUI'), 'ComfyUI', 'Comfy Desktop');
  }
  // Newer Comfy Desktop: its settings list every install (on any drive) and the models folder they share.
  const comfyDesktop = p.join(appData, 'Comfy Desktop');
  yamlFolders(p.join(comfyDesktop, 'shared_model_paths.yaml'), 'ComfyUI');
  const installations = readJson(p.join(comfyDesktop, 'installations.json'));
  for (const i of Array.isArray(installations) ? installations : []) {
    const at = str((i as { installPath?: unknown } | null)?.installPath);
    if (!at) continue;
    comfyRoot(p.resolve(at), 'ComfyUI', 'Comfy Desktop');
    comfyRoot(p.join(p.resolve(at), 'ComfyUI'), 'ComfyUI', 'Comfy Desktop');
  }
  for (const base of [o.home, h('Documents'), h('Desktop'), h('AI'), ...drives, ...drives.map((d) => p.join(d, 'AI'))]) {
    comfyRoot(p.join(base, 'ComfyUI'), 'ComfyUI', 'default folder');
    comfyRoot(p.join(base, 'ComfyUI_windows_portable', 'ComfyUI'), 'ComfyUI', 'default folder');
  }

  // Pinokio keeps each app under pinokio/api/<app>/app.
  for (const api of [h('pinokio', 'api'), ...drives.map((d) => p.join(d, 'pinokio', 'api'))]) {
    for (const name of fs.list(api)) comfyRoot(p.join(api, name, 'app'), 'Pinokio', 'Pinokio');
  }

  // Other image apps.
  const homeDirs = fs.list(o.home);
  for (const base of [o.home, ...drives]) {
    for (const d of ['stable-diffusion-webui', 'stable-diffusion-webui-forge', 'stable-diffusion-webui-reForge', p.join('sd.webui', 'webui')]) {
      add({ app: 'A1111/Forge', path: p.join(base, d, 'models'), kind: 'folder', via: 'default folder' });
    }
    add({ app: 'Fooocus', path: p.join(base, 'Fooocus', 'models'), kind: 'folder', via: 'default folder' });
    add({ app: 'SwarmUI', path: p.join(base, 'SwarmUI', 'Models'), kind: 'folder', via: 'default folder' });
    add({ app: 'Stability Matrix', path: p.join(base, 'StabilityMatrix', 'Data', 'Models'), kind: 'folder', via: 'default folder' });
  }
  for (const name of homeDirs) {
    if (/^webui_forge/i.test(name)) add({ app: 'A1111/Forge', path: h(name, 'webui', 'models'), kind: 'folder', via: 'default folder' });
    if (/^fooocus_win/i.test(name)) add({ app: 'Fooocus', path: h(name, 'Fooocus', 'models'), kind: 'folder', via: 'default folder' });
  }
  const smLibrary = str(readJson(p.join(appData, 'StabilityMatrix', 'library.json'))?.LibraryPath);
  if (smLibrary) add({ app: 'Stability Matrix', path: p.join(smLibrary, 'Models'), kind: 'folder', via: 'Stability Matrix settings' });
  add({ app: 'Stability Matrix', path: p.join(appData, 'StabilityMatrix', 'Models'), kind: 'folder', via: 'default folder' });

  // LM Studio: its home pointer, then the default homes. Its own models-folder setting wins over the default.
  const llm = { kind: 'folder' as const, category: 'llm' as const, only: ['gguf'] as FileFormat[], llmOnly: true };
  const pointer = str(fs.read(h('.lmstudio-home-pointer')));
  for (const [lmHome, via] of [[pointer, 'LM Studio settings'], [h('.lmstudio'), 'default folder'], [h('.cache', 'lm-studio'), 'default folder']] as const) {
    if (!lmHome) continue;
    const custom = str(readJson(p.join(lmHome, 'settings.json'))?.downloadsFolder);
    if (custom) add({ app: 'LM Studio', path: custom, ...llm, via: 'LM Studio settings' });
    add({ app: 'LM Studio', path: p.join(lmHome, 'models'), ...llm, via });
  }

  // Ollama and apps that store models the same way.
  const ollama = (app: AppName, path: string | null, via: string) => {
    if (path && fs.isDir(p.join(path, 'manifests'))) add({ app, path, kind: 'ollama', llmOnly: true, via });
  };
  ollama('Ollama', str(o.env.OLLAMA_MODELS), 'OLLAMA_MODELS');
  ollama('Ollama', h('.ollama', 'models'), 'default folder');
  if (o.platform === 'linux') ollama('Ollama', '/usr/share/ollama/.ollama/models', 'default folder');
  ollama('Msty', p.join(appData, 'Msty', 'models'), 'default folder');

  // Chat apps that keep plain GGUF files.
  const janData = p.join(win ? appData : localData, 'Jan', 'data');
  for (const d of [p.join(janData, 'llamacpp', 'models'), p.join(janData, 'models'), h('jan', 'models')]) add({ app: 'Jan', path: d, ...llm, via: 'default folder' });
  add({ app: 'GPT4All', path: p.join(localData, 'nomic.ai', 'GPT4All'), ...llm, via: 'default folder' });
  for (const d of [p.join('user_data', 'models'), 'models']) add({ app: 'text-generation-webui', path: h('text-generation-webui', d), ...llm, via: 'default folder' });
  const llamaCache = str(o.env.LLAMA_CACHE) ?? (win ? p.join(localData, 'llama.cpp') : o.platform === 'darwin' ? h('Library', 'Caches', 'llama.cpp') : h('.cache', 'llama.cpp'));
  add({ app: 'llama.cpp', path: llamaCache, ...llm, via: o.env.LLAMA_CACHE ? 'LLAMA_CACHE' : 'default folder' });

  // The Hugging Face cache holds much Insula cannot use; only its GGUF files count.
  const hf = str(o.env.HF_HUB_CACHE) ?? (str(o.env.HF_HOME) ? p.join(o.env.HF_HOME!, 'hub') : h('.cache', 'huggingface', 'hub'));
  add({ app: 'Hugging Face', path: hf, ...llm, via: o.env.HF_HUB_CACHE || o.env.HF_HOME ? 'HF_HOME' : 'default folder' });

  return out;
}
