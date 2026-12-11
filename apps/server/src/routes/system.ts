import type { FastifyInstance } from 'fastify';
import { accessSync, constants, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';
import { APP_VERSION } from '@graymatterlabs/core';
import type { AppContext } from '../context.ts';
import { installEngine, type LockedEngine } from '../engines/lock.ts';
import { SafetyBlock } from '../safety/gate.ts';

const mask = (t: string | null) => (t ? `${t.slice(0, 3)}...${t.slice(-4)}` : null);

const BotsSchema = z
  .array(z.object({ id: z.string().min(1).max(64), name: z.string().trim().min(1).max(60), instructions: z.string().max(8000), modelId: z.string().max(200).optional() }).strict())
  .max(50);

/** A folder Insula may write to: absolute, a folder (created if missing), and writable. Returns a reason or null. */
export function folderProblem(p: unknown): string | null {
  if (typeof p !== 'string' || !p.trim()) return 'Choose a folder.';
  if (!isAbsolute(p)) return 'Use a full path, such as D:\\AI\\models or /home/you/models.';
  try {
    if (existsSync(p) && !statSync(p).isDirectory()) return `${p} is a file, not a folder.`;
    mkdirSync(p, { recursive: true });
    const probe = join(p, `.insula-write-test-${process.pid}`);
    writeFileSync(probe, '');
    rmSync(probe, { force: true });
    accessSync(p, constants.W_OK);
  } catch (e) {
    return `Insula cannot write to ${p} (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}).`;
  }
  return null;
}

/** An engine path must be an absolute path to an executable file, or null to use the bundled engine. */
export function engineBinProblem(p: unknown): string | null {
  if (p === null || p === undefined || p === '') return null;
  if (typeof p !== 'string') return 'Engine path must be text.';
  if (!isAbsolute(p)) return 'Engine path must be absolute.';
  let st;
  try {
    st = statSync(p);
  } catch {
    return `No file at ${p}.`;
  }
  if (!st.isFile()) return `${p} is not a file.`;
  if (process.platform !== 'win32') {
    try {
      accessSync(p, constants.X_OK);
    } catch {
      return `${p} is not executable. Run chmod +x on it.`;
    }
  }
  return null;
}

export async function systemRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/settings', async () => {
    const s = ctx.settings();
    const d = ctx.dirs();
    return { version: APP_VERSION, home: ctx.cfg.home, modelsDir: d.models, outputsDir: d.outputs, defaultModelsDir: join(ctx.cfg.home, 'models'), defaultOutputsDir: join(ctx.cfg.home, 'outputs'), bots: s.bots, findOtherApps: s.findOtherApps, hiddenApps: s.hiddenApps, onlineModels: s.onlineModels, hfToken: mask(s.hfToken), engineBins: s.engineBins, searchUrl: s.searchUrl, braveKey: mask(s.braveKey), safety: ctx.gate.status(), showUnfiltered: ctx.gate.showUnfiltered() };
  });

  app.patch<{ Body: { hfToken?: string | null; engineBins?: { llama?: string | null; sd?: string | null }; modelsDir?: string | null; outputsDir?: string | null; bots?: unknown; findOtherApps?: unknown; hiddenApps?: unknown; onlineModels?: unknown; searchUrl?: unknown; braveKey?: unknown } }>('/api/settings', async (req, reply) => {
    const b = req.body ?? {};
    const folders: { modelsDir?: string | null; outputsDir?: string | null } = {};
    for (const k of ['modelsDir', 'outputsDir'] as const) {
      if (b[k] === undefined) continue;
      if (b[k] === null) {
        folders[k] = null;
        continue;
      }
      const problem = folderProblem(b[k]);
      if (problem) return reply.code(400).send({ error: 'bad_request', message: problem });
      folders[k] = resolve(b[k] as string);
    }
    let bots;
    if (b.bots !== undefined) {
      const r = BotsSchema.safeParse(b.bots);
      if (!r.success) return reply.code(400).send({ error: 'bad_request', message: `Bot: ${r.error.issues[0].path.join('.')} ${r.error.issues[0].message}` });
      bots = r.data;
    }
    if (b.findOtherApps !== undefined && typeof b.findOtherApps !== 'boolean') return reply.code(400).send({ error: 'bad_request', message: 'findOtherApps must be true or false.' });
    if (b.onlineModels !== undefined && typeof b.onlineModels !== 'boolean') return reply.code(400).send({ error: 'bad_request', message: 'onlineModels must be true or false.' });
    if (b.hiddenApps !== undefined && !(Array.isArray(b.hiddenApps) && b.hiddenApps.length <= 50 && b.hiddenApps.every((x) => typeof x === 'string' && x.length <= 60))) {
      return reply.code(400).send({ error: 'bad_request', message: 'hiddenApps must be a list of app names.' });
    }
    if (b.searchUrl !== undefined && b.searchUrl !== null && !(typeof b.searchUrl === 'string' && b.searchUrl.length <= 300 && (b.searchUrl === '' || /^https?:\/\/[^\s]+$/i.test(b.searchUrl)))) {
      return reply.code(400).send({ error: 'bad_request', message: 'The SearXNG address must start with http:// or https://.' });
    }
    if (b.braveKey !== undefined && b.braveKey !== null && !(typeof b.braveKey === 'string' && b.braveKey.length <= 200)) return reply.code(400).send({ error: 'bad_request', message: 'braveKey must be text.' });
    if (b.hfToken !== undefined && b.hfToken !== null && typeof b.hfToken !== 'string') return reply.code(400).send({ error: 'bad_request', message: 'hfToken must be text.' });
    if (b.engineBins !== undefined) {
      if (typeof b.engineBins !== 'object' || b.engineBins === null) return reply.code(400).send({ error: 'bad_request', message: 'engineBins must be an object.' });
      for (const k of ['llama', 'sd'] as const) {
        const problem = engineBinProblem(b.engineBins[k]);
        if (problem) return reply.code(400).send({ error: 'bad_request', message: problem });
      }
    }
    const s = await ctx.patchSettings({
      ...(b.hfToken !== undefined ? { hfToken: b.hfToken } : {}),
      ...(b.engineBins ? { engineBins: { ...ctx.settings().engineBins, ...b.engineBins } } : {}),
      ...folders,
      ...(bots ? { bots } : {}),
      ...(typeof b.findOtherApps === 'boolean' ? { findOtherApps: b.findOtherApps } : {}),
      ...(Array.isArray(b.hiddenApps) ? { hiddenApps: b.hiddenApps as string[] } : {}),
      ...(typeof b.onlineModels === 'boolean' ? { onlineModels: b.onlineModels } : {}),
      ...(b.searchUrl !== undefined ? { searchUrl: (b.searchUrl as string | null)?.trim() || null } : {}),
      ...(b.braveKey !== undefined ? { braveKey: (b.braveKey as string | null)?.trim() || null } : {}),
    });
    const d = ctx.dirs();
    return { hfToken: mask(s.hfToken), engineBins: s.engineBins, modelsDir: d.models, outputsDir: d.outputs, bots: s.bots, findOtherApps: s.findOtherApps, hiddenApps: s.hiddenApps, onlineModels: s.onlineModels, searchUrl: s.searchUrl, braveKey: mask(s.braveKey) };
  });

  app.post<{ Body: { enabled: boolean; confirmAdult?: boolean } }>('/api/settings/unfiltered', async (req, reply) => {
    try {
      return { showUnfiltered: ctx.gate.setShowUnfiltered(!!req.body?.enabled, !!req.body?.confirmAdult) };
    } catch (e) {
      if (e instanceof SafetyBlock) return reply.code(e.status).send({ error: e.message, code: e.code });
      throw e;
    }
  });

  app.post<{ Body: { enabled: boolean; confirmAdult?: boolean } }>('/api/settings/adult', async (req, reply) => {
    try {
      // A pack that fails to load must be known before adult mode turns on.
      await ctx.gate.ready();
      return { safety: ctx.gate.setAdult(!!req.body?.enabled, !!req.body?.confirmAdult) };
    } catch (e) {
      if (e instanceof SafetyBlock) return reply.code(e.status).send({ error: e.message, code: e.code });
      throw e;
    }
  });

  app.get('/api/engines', async () => ({
    key: ctx.engines.key,
    bins: ctx.engines.bins,
    lock: ctx.lock ? { generatedAt: ctx.lock.generatedAt, llama: ctx.lock.engines.llama?.version ?? null, sd: ctx.lock.engines.sd?.version ?? null } : null,
    engines: [ctx.engines.chat.status(), ...(ctx.engines.image !== ctx.engines.chat ? [ctx.engines.image.status()] : [])],
  }));

  app.post<{ Params: { id: string } }>('/api/engines/:id/restart', async (req, reply) => {
    const e = req.params.id === 'llama' ? ctx.engines.chat : req.params.id === 'sd' ? ctx.engines.image : null;
    if (!e) return reply.code(404).send({ error: 'Unknown engine.' });
    try {
      await e.stop();
      await e.start();
      return { status: e.status() };
    } catch (err) {
      return reply.code(500).send({ error: (err as Error).message, status: e.status() });
    }
  });

  app.post<{ Params: { id: string } }>('/api/engines/:id/install', async (req, reply) => {
    const id = req.params.id as LockedEngine;
    if (id !== 'llama' && id !== 'sd') return reply.code(404).send({ error: 'Unknown engine.' });
    if (!ctx.lock) return reply.code(409).send({ error: 'No engine lockfile. Run npm run engines:lock or set a custom binary path.' });
    try {
      const bin = await installEngine(ctx.cfg.home, ctx.lock, id, ctx.engines.key, (got, total) => ctx.bus.emit('download.progress', { id: `engine-${id}`, received: got, total }));
      await ctx.patchSettings({ engineBins: { ...ctx.settings().engineBins } });
      return { bin };
    } catch (e) {
      return reply.code(500).send({ error: (e as Error).message });
    }
  });

  /** Server-sent events: job progress, downloads, engine status, memory samples. */
  app.get('/api/events', async (req, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    res.write(': connected\n\n');
    const unsub = ctx.bus.subscribe((e) => res.write(`event: ${e.type}\ndata: ${JSON.stringify(e.payload)}\n\n`));
    const beat = setInterval(() => res.write(': ping\n\n'), 15000);
    req.raw.on('close', () => {
      clearInterval(beat);
      unsub();
    });
  });

  /** Folder browser for Settings: directories only, never files. Cookie-protected like every /api route. */
  app.get<{ Querystring: { path?: string } }>('/api/fs/dirs', async (req, reply) => {
    const roots =
      process.platform === 'win32'
        ? 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((l) => `${l}:\\`).filter((r) => existsSync(r))
        : ['/', homedir()];
    const p = req.query.path ? resolve(req.query.path) : homedir();
    let dirs: { name: string; path: string }[];
    try {
      dirs = readdirSync(p, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !e.name.startsWith('$'))
        .map((e) => ({ name: e.name, path: join(p, e.name) }))
        .sort((a, c) => a.name.localeCompare(c.name, undefined, { sensitivity: 'base' }))
        .slice(0, 1000);
    } catch (e) {
      return reply.code(400).send({ error: 'bad_request', message: `Cannot open ${p} (${(e as NodeJS.ErrnoException).code ?? 'error'}).` });
    }
    const parent = dirname(p);
    return { path: p, parent: parent === p ? null : parent, dirs, roots };
  });

}
