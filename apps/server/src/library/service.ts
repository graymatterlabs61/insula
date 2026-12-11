import { existsSync, realpathSync } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { headerLength, parseSafetensorsHeader, UNFILTERED_NAME, type Category, type FileFormat, type ModelManifest, type SafetensorsHeader } from '@graymatterlabs/core';
import type { Db } from '../db.ts';
import type { EventBus } from '../events.ts';
import type { EngineRecipe } from '../engines/recipes.ts';
import { readGguf, type GgufFile } from './gguf.ts';
import { buildLocalModels, type HeaderReader, type LocalModel, type NotUsable } from './local-models.ts';
import { readLoraInfo, type LoraEntry } from './loras.ts';
import { readOllama } from './ollama.ts';

/** Folder names sd-server reads models from inside a model folder (ComfyUI's names). */
const SD_CATEGORY_DIRS = new Set(['checkpoints', 'diffusion_models', 'unet', 'text_encoders', 'clip', 'vae', 'loras', 'controlnet', 'upscale_models', 'clip_vision', 'embeddings', 'tokenizers']);
import { findDuplicates, matchCatalog, scanRoots, type LocalFile, type ScanResult, type VariantStatus } from './scan.ts';
import { findOtherApps, type FoundFolder } from './sources.ts';

export interface Root {
  path: string;
  source: string;
  /** Found automatically in another app's folders, rather than chosen by the user. */
  auto: boolean;
  kind: 'folder' | 'ollama';
  category?: Category;
  only?: FileFormat[];
  /** Chat-model folders, which the image engine does not need to see. */
  llmOnly?: boolean;
}

export interface FoundApp {
  app: string;
  enabled: boolean;
  folders: { path: string; via: string }[];
  models: number;
  loras: number;
}

/** Reads file headers once per file version (path, size, modified time). */
function cachedReader(): HeaderReader {
  const gguf = new Map<string, { key: string; v: Promise<GgufFile | null> }>();
  const st = new Map<string, { key: string; v: Promise<SafetensorsHeader | null> }>();
  const keyOf = async (p: string) => {
    try {
      const s = await stat(p);
      return `${s.size}:${s.mtimeMs}`;
    } catch {
      return 'missing';
    }
  };
  const cached = async <T>(map: Map<string, { key: string; v: Promise<T> }>, p: string, read: () => Promise<T>) => {
    const key = await keyOf(p);
    const hit = map.get(p);
    if (hit && hit.key === key) return hit.v;
    const v = read();
    map.set(p, { key, v });
    return v;
  };
  return {
    gguf: (p) => cached(gguf, p, () => readGguf(p)),
    safetensors: (p) =>
      cached(st, p, async () => {
        let fh;
        try {
          fh = await open(p, 'r');
          const first = new Uint8Array(8);
          await fh.read(first, 0, 8, 0);
          const len = headerLength(first);
          if (!len) return null;
          const buf = new Uint8Array(len);
          await fh.read(buf, 0, len, 0);
          return parseSafetensorsHeader(buf);
        } catch {
          return null;
        } finally {
          await fh?.close();
        }
      }),
    size: async (p) => {
      try {
        return (await stat(p)).size;
      } catch {
        return 1;
      }
    },
  };
}

export interface LibrarySummary {
  models: number;
  files: number;
  bytes: number;
  duplicates: number;
  skipped: number;
  /** How many places were skipped and why: loop, depth, limit, unreadable. */
  skippedReasons: Record<string, number>;
  roots: { path: string; source: string; exists: boolean; auto: boolean }[];
  /** Other apps whose model folders Insula found. */
  found: FoundApp[];
  scannedAt: string | null;
}

/** Owns the list of model roots (Insula home + adopted folders) and the last scan. */
export class Library {
  private last: ScanResult = { files: [], skipped: [] };
  private matched: { variants: VariantStatus[]; unmatched: LocalFile[] } = { variants: [], unmatched: [] };
  private scannedAt: string | null = null;
  private running: Promise<void> | null = null;
  private dirty = false;
  private closed = false;
  private ac = new AbortController();
  private loraList: LoraEntry[] = [];
  private loraCache = new Map<string, { key: string; info: Pick<LoraEntry, 'arch' | 'triggers' | 'unfiltered'> }>();
  private found: FoundFolder[] | null = null;
  private local: LocalModel[] = [];
  private notUsableList: NotUsable[] = [];
  private reader = cachedReader();

  constructor(
    private o: {
      home: string;
      modelsDir?: () => string;
      db: Db;
      bus: EventBus;
      catalog: () => ModelManifest[];
      /** The image engine's recipes, which say what files each model family needs. */
      recipes?: () => EngineRecipe[];
      /** Other apps' model folders; defaults to looking on this computer. */
      findApps?: () => FoundFolder[];
      /** Whether to use other apps' folders at all, and which apps the user turned off. */
      others?: () => { enabled: boolean; hidden: string[] };
    },
  ) {}

  private others() {
    return this.o.others?.() ?? { enabled: true, hidden: [] };
  }

  /** Other apps' folders, looked up again at the start of every scan. */
  foundFolders(): FoundFolder[] {
    if (!this.others().enabled) return [];
    // INSULA_FIND_APPS=off keeps Insula out of other apps' folders entirely (the test suite sets it).
    if (!this.found) this.found = this.o.findApps ? this.o.findApps() : process.env.INSULA_FIND_APPS === 'off' ? [] : findOtherApps({ platform: process.platform, home: homedir(), env: process.env });
    return this.found;
  }

  /**
   * Insula's models folder first, then the default folder if the user moved away from it and it still exists, then
   * folders the user added, then other apps' folders that are switched on.
   */
  roots(): Root[] {
    const def = join(this.o.home, 'models');
    const cur = this.o.modelsDir?.() ?? def;
    const out: Root[] = [{ path: cur, source: 'Insula', auto: false, kind: 'folder' }];
    const known = (p: string) => out.some((o) => resolve(o.path) === resolve(p));
    if (resolve(cur) !== resolve(def) && existsSync(def)) out.push({ path: def, source: 'Insula, earlier folder', auto: false, kind: 'folder' });
    for (const r of this.o.db.roots()) if (!known(r.path)) out.push({ ...r, auto: false, kind: 'folder' });
    const hidden = new Set(this.others().hidden);
    for (const f of this.foundFolders()) {
      if (hidden.has(f.app) || known(f.path)) continue;
      out.push({ path: f.path, source: f.app, auto: true, kind: f.kind, category: f.category, only: f.only, llmOnly: f.llmOnly });
    }
    return out;
  }

  /** Folders the image engine is started with. Changing this list restarts the engine on its next job. */
  sdDirs(): string[] {
    // sd-server only looks inside checkpoints/, vae/... of each folder it gets, so a category folder (from ComfyUI's
    // extra_model_paths, or adopted directly) also passes its parent.
    const dirs = this.roots().filter((r) => r.kind === 'folder' && !r.llmOnly).flatMap((r) => (SD_CATEGORY_DIRS.has(basename(r.path).toLowerCase()) ? [r.path, dirname(r.path)] : [r.path]));
    return [...new Set(dirs)];
  }

  /** Default folders of other apps that are not in use, for "Add folder". */
  candidates(): { path: string; source: string; adopted: boolean }[] {
    const inUse = new Set(this.roots().map((r) => resolve(r.path)));
    return findOtherApps({ platform: process.platform, home: homedir(), env: process.env })
      .filter((c) => c.kind === 'folder')
      .map((c) => ({ path: c.path, source: c.app, adopted: inUse.has(resolve(c.path)) }));
  }

  /** Stores the folder's real path, so "D:\\AI\\", "D:/AI" and a symlink to it are one root. */
  adopt(path: string, source = 'Folder'): void {
    if (!existsSync(path)) throw new Error(`Folder not found: ${path}`);
    const real = realpathSync(resolve(path));
    if (this.o.db.roots().some((r) => r.path === real)) return;
    this.o.db.addRoot(real, source);
  }

  forget(path: string): void {
    let real = resolve(path);
    try {
      real = realpathSync(real);
    } catch {
      /* already gone from disk; remove what was stored */
    }
    this.o.db.removeRoot(real);
    if (real !== path) this.o.db.removeRoot(path);
  }

  /**
   * A scan asked for while one runs marks the library dirty, and the running pass loops once more, so a folder
   * adopted mid-scan is always picked up. Every caller gets the promise of the final pass.
   */
  async scan(): Promise<void> {
    if (this.closed) return;
    this.dirty = true;
    if (this.running) return this.running;
    this.running = (async () => {
      while (this.dirty && !this.closed) {
        this.dirty = false;
        this.found = null;
        const roots = this.roots();
        const result = await scanRoots(
          roots.filter((r) => r.kind === 'folder').map((r) => ({ path: r.path, category: r.category, only: r.only, app: r.auto ? r.source : undefined })),
          { signal: this.ac.signal },
        );
        for (const r of roots) {
          if (r.kind !== 'ollama') continue;
          for (const f of await readOllama(r.path)) result.files.push({ ...f, app: r.source });
        }
        if (this.closed) return;
        this.last = result;
        const catalog = this.o.catalog();
        this.matched = matchCatalog(this.last.files, catalog);
        // Only complete catalog variants claim their files. A half-matched one (say, the diffusion model with a
        // different text encoder build) would otherwise hide a file the local builder can still run.
        const used = new Set(this.matched.variants.filter((v) => v.complete).flatMap((v) => v.files.flatMap((f) => (f.local ? [f.local.path] : []))));
        const sdRoots = new Set(roots.filter((r) => r.kind === 'folder' && !r.llmOnly).map((r) => r.path));
        const built = await buildLocalModels({ files: this.last.files, used, catalog, sdRoots, read: this.reader, recipes: this.o.recipes?.() ?? [] });
        this.local = built.models;
        this.notUsableList = built.notUsable;
        this.loraList = await this.readLoras(result.files);
        if (this.closed) return;
        this.scannedAt = new Date().toISOString();
        this.o.bus.emit('library.changed', this.summary());
      }
    })().finally(() => (this.running = null));
    return this.running;
  }

  private async readLoras(files: LocalFile[]): Promise<LoraEntry[]> {
    const out: LoraEntry[] = [];
    for (const f of files) {
      if (f.category !== 'loras' || f.format !== 'safetensors') continue;
      const key = `${f.size}:${f.mtimeMs}`;
      let c = this.loraCache.get(f.path);
      if (!c || c.key !== key) {
        c = { key, info: await readLoraInfo(f.path) };
        this.loraCache.set(f.path, c);
      }
      const rel = f.rel.replace(/\\/g, '/').replace(/^(?:.*\/)?(?:loras|lora|lycoris)\//i, '');
      const unfiltered = c.info.unfiltered || UNFILTERED_NAME.test(rel);
      out.push({ path: f.path, name: f.name.replace(/\.safetensors$/i, ''), rel, sizeBytes: f.size, ...c.info, unfiltered, ...(f.app ? { app: f.app } : {}) });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  loras(): LoraEntry[] {
    return this.loraList;
  }

  /** The LoRA the library found at this path, or null. Paths are compared after resolving, so ../ tricks cannot match. */
  lora(path: string): LoraEntry | null {
    const p = resolve(path);
    return this.loraList.find((l) => resolve(l.path) === p) ?? null;
  }

  /** Stops any running scan before the database closes. */
  async close(): Promise<void> {
    this.closed = true;
    this.ac.abort();
    await this.running?.catch(() => {});
  }

  variant(modelId: string, variantId: string): VariantStatus | null {
    return (
      this.matched.variants.find((v) => v.modelId === modelId && v.variantId === variantId) ??
      this.local.find((m) => m.manifest.id === modelId && m.variant.variantId === variantId)?.variant ??
      null
    );
  }

  installed(modelId: string): Record<string, boolean> {
    const out: Record<string, boolean> = {};
    for (const v of this.matched.variants) if (v.modelId === modelId) out[v.variantId] = v.complete;
    for (const m of this.local) if (m.manifest.id === modelId) out[m.variant.variantId] = m.variant.complete;
    return out;
  }

  /** Models made from files the catalog does not list, found in Insula's folders or other apps'. */
  localModels(): LocalModel[] {
    return this.local;
  }

  /** Files that look like models but that Insula cannot run, with the reason. */
  notUsable(): NotUsable[] {
    return this.notUsableList;
  }

  /** Files that are neither catalog models, nor models Insula made from found files, nor reported as unusable. */
  unmatched(): LocalFile[] {
    const taken = new Set([...this.local.flatMap((m) => m.variant.files.flatMap((f) => (f.local ? [f.local.path] : []))), ...this.notUsableList.map((n) => n.path)]);
    return this.matched.unmatched.filter((f) => !taken.has(f.path));
  }

  files(): LocalFile[] {
    return this.last.files;
  }

  duplicates(): LocalFile[][] {
    return findDuplicates(this.last.files);
  }

  summary(): LibrarySummary {
    const complete = new Set(this.matched.variants.filter((v) => v.complete).map((v) => v.modelId));
    const hidden = new Set(this.others().hidden);
    const found: FoundApp[] = [];
    for (const f of this.foundFolders()) {
      let a = found.find((x) => x.app === f.app);
      if (!a) {
        a = { app: f.app, enabled: !hidden.has(f.app), folders: [], models: 0, loras: 0 };
        found.push(a);
      }
      a.folders.push({ path: f.path, via: f.via });
    }
    for (const a of found) {
      a.models = this.local.filter((m) => m.local.app === a.app).length;
      a.loras = this.loraList.filter((l) => l.app === a.app).length;
    }
    return {
      models: complete.size + this.local.length,
      files: this.last.files.length,
      bytes: this.last.files.reduce((s, f) => s + f.size, 0),
      duplicates: this.duplicates().length,
      skipped: this.last.skipped.length,
      skippedReasons: this.last.skipped.reduce<Record<string, number>>((acc, x) => ((acc[x.reason] = (acc[x.reason] ?? 0) + 1), acc), {}),
      roots: this.roots().map((r) => ({ path: r.path, source: r.source, auto: r.auto, exists: existsSync(r.path) })),
      found,
      scannedAt: this.scannedAt,
    };
  }
}
