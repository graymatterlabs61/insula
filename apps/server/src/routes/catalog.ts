import { existsSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { APP_VERSION, cpuBudgetMB, deviceBudgetMB, gradeModel, measurementsFor, pickDevice, runsWell, toMeasurementFile, variantBytes } from '@graymatterlabs/core';
import type { AppContext } from '../context.ts';
import { destPath } from '../library/scan.ts';

export async function catalogRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/hardware', async () => {
    const hw = ctx.hardware;
    const d = pickDevice(hw);
    return { profile: hw, device: d, budgetMB: d ? deviceBudgetMB(d, hw) : cpuBudgetMB(hw), measurementWarnings: ctx.measurementWarnings };
  });

  /** This machine's measurements as a shareable file (the same format insula bench writes). */
  app.get('/api/measurements/export', async (_req, reply) => {
    const d = pickDevice(ctx.hardware);
    if (!d) return reply.code(404).send({ error: 'No usable GPU found, so there is nothing to export.' });
    const file = toMeasurementFile(ctx.db.measurements(), d, `insula ${APP_VERSION}`, process.platform);
    return reply.header('content-disposition', 'attachment; filename="insula-measurements.json"').send(file);
  });

  app.post('/api/hardware/rescan', async () => ({ profile: await ctx.rescanHardware() }));

  /** Catalog with grades for this machine. */
  app.get('/api/catalog', async () => {
    const hw = ctx.hardware;
    const measurements = [...ctx.db.measurements(), ...measurementsFor(ctx.community, pickDevice(hw))];
    return {
      errors: ctx.catalogErrors,
      models: ctx.models().map((m) => {
        const local = m.tags.includes('local') ? ctx.library.localModels().find((x) => x.manifest.id === m.id)?.local : undefined;
        return {
          manifest: m,
          sizes: Object.fromEntries(m.variants.map((v) => [v.id, variantBytes(m, v)])),
          installed: ctx.library.installed(m.id),
          ...(local ? { local } : {}),
          ...gradeModel(m, hw, measurements),
        };
      }),
    };
  });

  /** Library's Untested shelf: trending chat models on Hugging Face, or search hits for ?q. Only ones that run well here. */
  app.get<{ Querystring: { q?: string } }>('/api/library/hf', async (req) => {
    const q = String(req.query?.q ?? '');
    const r = q ? await ctx.hf.search(q) : await ctx.hf.trending();
    const hw = ctx.hardware;
    const hasGpu = !!pickDevice(hw);
    const measurements = [...ctx.db.measurements(), ...measurementsFor(ctx.community, pickDevice(hw))];
    const modelsDir = ctx.dirs().models;
    const models = r.models.flatMap((m) => {
      const { grades } = gradeModel(m, hw, measurements);
      const recommended = m.variants.find((v) => runsWell(grades[v.id], hasGpu))?.id;
      if (!recommended) return [];
      return [{
        manifest: m,
        modelId: m.id,
        sizes: Object.fromEntries(m.variants.map((v) => [v.id, variantBytes(m, v)])),
        installed: Object.fromEntries(m.variants.map((v) => [v.id, v.files.every((f) => existsSync(destPath(modelsDir, f.dest, f.path)))])),
        grades,
        recommended,
      }];
    });
    return { models, error: r.error };
  });

  app.post<{ Body: { modelId: string; variantId: string } }>('/api/library/hf/download', async (req, reply) => {
    try {
      await ctx.hf.pin(String(req.body?.modelId ?? ''), String(req.body?.variantId ?? ''));
      return { download: ctx.downloads.start(req.body.modelId, req.body.variantId) };
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });

  app.get('/api/library', async () => ({
    summary: ctx.library.summary(),
    unmatched: ctx.library.unmatched().map((f) => ({ path: f.path, name: f.name, size: f.size, category: f.category, format: f.format, root: f.root })),
    duplicates: ctx.library.duplicates().map((g) => g.map((f) => ({ path: f.path, name: f.name, size: f.size }))),
    notUsable: ctx.library.notUsable(),
  }));

  app.post('/api/library/scan', async () => {
    await ctx.library.scan();
    return { summary: ctx.library.summary() };
  });

  app.get('/api/loras', async () => ({ loras: ctx.library.loras() }));

  app.get('/api/folders', async () => ({ roots: ctx.library.summary().roots, candidates: ctx.library.candidates() }));

  app.post<{ Body: { path: string; source?: string } }>('/api/folders', async (req, reply) => {
    try {
      ctx.library.adopt(String(req.body?.path ?? ''), req.body?.source);
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
    await ctx.library.scan();
    return { summary: ctx.library.summary() };
  });

  app.delete<{ Body: { path: string } }>('/api/folders', async (req) => {
    ctx.library.forget(String(req.body?.path ?? ''));
    await ctx.library.scan();
    return { summary: ctx.library.summary() };
  });

  app.get('/api/downloads', async () => ({ downloads: ctx.downloads.list() }));

  app.post<{ Body: { modelId: string; variantId: string } }>('/api/downloads', async (req, reply) => {
    try {
      return { download: ctx.downloads.start(req.body?.modelId, req.body?.variantId) };
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });

  app.delete<{ Params: { id: string } }>('/api/downloads/:id', async (req, reply) => (ctx.downloads.cancel(req.params.id) ? { ok: true } : reply.code(404).send({ error: 'Not running.' })));
}
