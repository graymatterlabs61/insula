import { join } from 'node:path';
import { cpuBudgetMB, deviceBudgetMB, pickDevice, type HardwareProfile, type MeasurementFile, type ModelManifest } from '@graymatterlabs/core';
import { loadMeasurementFiles } from './measurements.ts';
import { mkdirSync } from 'node:fs';
import { STANDARD_DIRS } from '@graymatterlabs/core';

/** VRAM left free for the desktop and other apps, as ComfyUI reserves it: Windows needs more, and more again on 16 GB cards. */
export const vramReserveGiB = (totalMB: number, platform: string = process.platform): number =>
  platform !== 'win32' ? 0.4 : totalMB > 15 * 1024 ? 0.7 : 0.6;

/** The category folders (checkpoints, loras, vae...) inside a models folder. */
export function ensureModelDirs(models: string): void {
  for (const d of STANDARD_DIRS) if (d.startsWith('models/')) mkdirSync(join(models, d.slice('models/'.length)), { recursive: true });
}
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import type { EventBus } from './events.ts';
import { loadCatalog } from './catalog.ts';
import { bundledFeedDate, CatalogFeed, FEED_PUBLIC_KEY, mergeCatalog } from './catalog-feed.ts';
import { cpuOnlyProfile, probeHardware, startSampler } from './hardware/probe.ts';
import { Library } from './library/service.ts';
import { loadRecipes } from './engines/recipes.ts';
import { SafetyGate, type Classifier } from './safety/gate.ts';
import { tagOldOutputs } from './outputs/tag.ts';
import { Arbiter } from './engines/arbiter.ts';
import { LlamaAdapter } from './engines/llama.ts';
import { SdAdapter } from './engines/sd.ts';
import { Supervisor } from './engines/supervisor.ts';
import { BIN_NAMES, assetKey, readLock, resolveBinary, type Lockfile } from './engines/lock.ts';
import type { EngineAdapter } from './engines/types.ts';
import { JobQueue } from './jobs/queue.ts';
import { Downloader } from './downloads/download.ts';
import { HfLive } from './library/hf-live.ts';
import { loadLlmArchs } from './library/hf-models.ts';
import type { FoundFolder } from './library/sources.ts';

export interface Engines {
  chat: EngineAdapter;
  image: EngineAdapter;
  bins: { llama: string | null; sd: string | null };
  key: string;
}

export interface Bot {
  id: string;
  name: string;
  instructions: string;
  modelId?: string;
}

export interface Settings {
  hfToken: string | null;
  engineBins: { llama: string | null; sd: string | null };
  /** null means the default, <home>/models and <home>/outputs. */
  modelsDir: string | null;
  outputsDir: string | null;
  bots: Bot[];
  /** Use models and LoRAs found in other apps' folders (ComfyUI, LM Studio, Ollama...). */
  findOtherApps: boolean;
  /** Apps the user turned off. */
  hiddenApps: string[];
  /** Check the signed online model list once a day. */
  onlineModels: boolean;
  /** Web search for chat: the user's SearXNG instance, else a Brave Search API key. Neither means off. */
  searchUrl: string | null;
  braveKey: string | null;
}

export interface AppContext {
  cfg: Config;
  db: Db;
  bus: EventBus;
  hardware: HardwareProfile;
  catalog: ModelManifest[];
  /** The catalog plus models made from files found on this computer. */
  models(): ModelManifest[];
  catalogErrors: string[];
  library: Library;
  gate: SafetyGate;
  arbiter: Arbiter;
  engines: Engines;
  queue: JobQueue;
  downloads: Downloader;
  /** Library's Untested shelf: chat models straight from Hugging Face. */
  hf: HfLive;
  lock: Lockfile | null;
  /** Community measurement files from catalog/measurements and <home>/measurements/community. */
  community: MeasurementFile[];
  measurementWarnings: string[];
  settings(): Settings;
  /** Effective folders: the chosen ones, or the defaults inside Insula home. */
  dirs(): { models: string; outputs: string };
  patchSettings(p: Partial<Settings>): Promise<Settings>;
  rescanHardware(): Promise<HardwareProfile>;
  shutdown(): Promise<void>;
}

export async function createContext(o: {
  cfg: Config;
  db: Db;
  bus: EventBus;
  probe: boolean;
  overrides?: Partial<AppContext> & { classifier?: Classifier; released?: boolean };
  findApps?: () => FoundFolder[];
}): Promise<AppContext> {
  const { cfg, db, bus } = o;
  const { manifests, errors } = await loadCatalog(cfg.catalogDir);
  const hardware = o.overrides?.hardware ?? (o.probe ? await probeHardware() : cpuOnlyProfile());
  let lock: Lockfile | null = null;
  try {
    lock = readLock(join(cfg.catalogDir, '..', 'engines.lock.json'));
  } catch {
    lock = null;
  }

  const settings = (): Settings => ({
    hfToken: db.getSetting<string | null>('hfToken', null),
    engineBins: db.getSetting('engineBins', { llama: null, sd: null }),
    modelsDir: db.getSetting<string | null>('modelsDir', null),
    outputsDir: db.getSetting<string | null>('outputsDir', null),
    bots: db.getSetting<Bot[]>('bots', []),
    findOtherApps: db.getSetting<boolean>('findOtherApps', true),
    hiddenApps: db.getSetting<string[]>('hiddenApps', []),
    onlineModels: db.getSetting<boolean>('onlineModels', true),
    searchUrl: db.getSetting<string | null>('searchUrl', null),
    braveKey: db.getSetting<string | null>('braveKey', null),
  });
  const dirs = () => {
    const s = settings();
    return { models: s.modelsDir ?? join(cfg.home, 'models'), outputs: s.outputsDir ?? join(cfg.home, 'outputs') };
  };

  const community = loadMeasurementFiles([join(cfg.catalogDir, 'measurements'), join(cfg.home, 'measurements', 'community')]);
  const ctx = { cfg, db, bus, hardware, catalog: manifests, catalogErrors: errors, lock, community: community.files, measurementWarnings: community.warnings } as AppContext;
  ctx.settings = settings;
  ctx.dirs = dirs;
  try {
    ensureModelDirs(dirs().models);
    mkdirSync(dirs().outputs, { recursive: true });
  } catch {
    /* a chosen folder on a drive that is not connected right now; Settings shows it */
  }
  const recipes = loadRecipes(cfg.catalogDir);
  ctx.library = new Library({
    home: cfg.home, recipes: () => recipes, modelsDir: () => dirs().models, db, bus, catalog: () => ctx.catalog, findApps: o.findApps,
    others: () => ({ enabled: settings().findOtherApps, hidden: settings().hiddenApps }),
  });
  const feed = new CatalogFeed({
    dir: join(cfg.home, 'catalog-feed'), url: cfg.catalogFeed, publicKey: FEED_PUBLIC_KEY, enabled: () => settings().onlineModels, floor: bundledFeedDate(cfg.catalogDir),
    onChange: (s) => {
      ctx.catalog = mergeCatalog(manifests, s.models);
      ctx.catalogErrors = [...errors, ...s.errors];
      // Files on disk are matched to the catalog during a scan; the scan then emits library.changed for the web app.
      void ctx.library.scan();
    },
  });
  ctx.hf = new HfLive({
    enabled: () => cfg.catalogFeed !== null && settings().onlineModels,
    archs: loadLlmArchs(cfg.catalogDir),
    catalogRepos: () => new Set(ctx.catalog.flatMap((m) => [...m.common_files, ...m.variants.flatMap((v) => v.files)].map((f) => f.repo))),
  });
  ctx.models = () => [...ctx.catalog, ...ctx.library.localModels().map((m) => m.manifest)];
  ctx.gate = new SafetyGate({ modelsDir: () => dirs().models, db, classifier: o.overrides?.classifier ?? null, released: o.overrides?.released });
  ctx.arbiter = new Arbiter({
    budgetMB: () => {
      const d = pickDevice(ctx.hardware);
      return d ? deviceBudgetMB(d, ctx.hardware) : cpuBudgetMB(ctx.hardware);
    },
  });

  const buildEngines = (): Engines => {
    const key = assetKey(ctx.hardware);
    const s = settings();
    const llamaBin = resolveBinary(cfg.home, 'llama', s.engineBins.llama, lock, key);
    const sdBin = resolveBinary(cfg.home, 'sd', s.engineBins.sd, lock, key);
    const missing = (n: 'llama' | 'sd') => join(cfg.home, 'engines', n, 'not-installed', BIN_NAMES[n]);
    const presetPath = join(cfg.home, 'engines', 'llama-presets.ini');
    const d = pickDevice(ctx.hardware);
    // A discrete GPU keeps ComfyUI's reserve free and sd.cpp's auto-fit streams whatever does not fit from RAM.
    // RTX 5070 Ti Laptop 12 GB, SDXL 1024²: first job 18.7 s against 30.6 s with --offload-to-cpu.
    const sdMemory =
      d && d.kind !== 'unified' ? ['--max-vram', `-${vramReserveGiB(d.memTotalMB)}`]
      : !d || deviceBudgetMB(d, ctx.hardware) < 12000 ? ['--offload-to-cpu'] : [];
    const chat = new LlamaAdapter({
      presetPath,
      supervisor: new Supervisor({
        name: 'llama', bin: llamaBin ?? missing('llama'), healthPath: '/health', logFile: join(cfg.home, 'logs', 'llama-server.log'),
        args: (port) => ['--host', '127.0.0.1', '--port', String(port), '--models-preset', presetPath, '--models-max', String(LlamaAdapter.MAX_LOADED)],
      }),
    });
    const image = new SdAdapter({
      supervisor: new Supervisor({
        name: 'sd', bin: sdBin ?? missing('sd'), healthPath: '/sdcpp/v1/capabilities', logFile: join(cfg.home, 'logs', 'sd-server.log'),
        // A folder added, removed or switched off restarts the engine before its next job, so it sees the new list.
        argsKey: () => ctx.library.sdDirs().join('\n'),
        args: (port) => [
          '--listen-ip', '127.0.0.1', '--listen-port', String(port),
          ...ctx.library.sdDirs().flatMap((d) => ['--model-dir', d]),
          '--hires-upscalers-dir', join(cfg.home, 'models', 'upscale_models'),
          ...sdMemory,
        ],
      }),
    });
    return { chat, image, bins: { llama: llamaBin, sd: sdBin }, key };
  };

  ctx.engines = buildEngines();
  ctx.queue = new JobQueue({
    db, bus, home: cfg.home, outputsDir: () => dirs().outputs, catalog: () => ctx.models(), hardware: () => ctx.hardware, library: ctx.library, gate: ctx.gate,
    arbiter: ctx.arbiter, imageEngine: () => ctx.engines.image,
  });
  ctx.downloads = new Downloader({ home: cfg.home, modelsDir: () => dirs().models, db, bus, catalog: () => [...ctx.catalog, ...ctx.hf.pinned()], onDone: () => ctx.library.scan() });

  ctx.patchSettings = async (p) => {
    if (p.hfToken !== undefined) db.setSetting('hfToken', p.hfToken || null);
    if (p.bots !== undefined) db.setSetting('bots', p.bots);
    if (p.findOtherApps !== undefined || p.hiddenApps !== undefined) {
      if (p.findOtherApps !== undefined) db.setSetting('findOtherApps', p.findOtherApps);
      if (p.hiddenApps !== undefined) db.setSetting('hiddenApps', p.hiddenApps);
      void ctx.library.scan();
    }
    if (p.onlineModels !== undefined) {
      db.setSetting('onlineModels', p.onlineModels);
      if (p.onlineModels) void feed.check().catch(() => {});
    }
    if (p.searchUrl !== undefined) db.setSetting('searchUrl', p.searchUrl || null);
    if (p.braveKey !== undefined) db.setSetting('braveKey', p.braveKey || null);
    if (p.outputsDir !== undefined) db.setSetting('outputsDir', p.outputsDir);
    if (p.modelsDir !== undefined && p.modelsDir !== settings().modelsDir) {
      db.setSetting('modelsDir', p.modelsDir);
      ensureModelDirs(dirs().models);
      // sd-server gets its model folders on the command line, so it restarts with the new list.
      await ctx.engines.image.stop().catch(() => {});
      ctx.engines = buildEngines();
      void ctx.library.scan();
    }
    if (p.engineBins) {
      db.setSetting('engineBins', { ...settings().engineBins, ...p.engineBins });
      await ctx.engines.chat.stop();
      await ctx.engines.image.stop();
      ctx.engines = buildEngines();
    }
    bus.emit('settings.changed', {});
    return settings();
  };
  ctx.rescanHardware = async () => {
    ctx.hardware = await probeHardware();
    return ctx.hardware;
  };

  // Live memory samples from NVIDIA GPUs.
  let stopSampler: () => void = () => {};
  if (o.probe && ctx.hardware.devices.some((d) => d.vendor === 'nvidia')) {
    stopSampler = startSampler((s) => bus.emit('hardware.sample', s));
  }

  ctx.shutdown = async () => {
    stopSampler();
    feed.stop();
    await ctx.library.close();
    await ctx.engines.chat.stop().catch(() => {});
    await ctx.engines.image.stop().catch(() => {});
  };
  if (o.overrides) Object.assign(ctx, Object.fromEntries(Object.entries(o.overrides).filter(([k]) => !['classifier', 'released'].includes(k))));
  // The last good online list goes in before the first scan (applying it starts that scan); the fresh check runs in the background.
  if (!(await feed.loadCached())) void ctx.library.scan();
  feed.start();
  // One-time: outputs from before the 18+ tag get one, then the web app reloads its list.
  void tagOldOutputs({ db, home: cfg.home, looksExplicit: (img) => ctx.gate.looksExplicit(img) })
    .then((n) => n && bus.emit('outputs.changed', { tagged: n }))
    .catch(() => {});
  return ctx;
}
