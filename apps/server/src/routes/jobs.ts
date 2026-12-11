import { createReadStream, existsSync, rmSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve, sep } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context.ts';
import { JobError } from '../jobs/queue.ts';

export async function jobRoutes(app: FastifyInstance, ctx: AppContext) {
  app.post<{ Body: unknown }>('/api/jobs', async (req, reply) => {
    try {
      return { job: ctx.queue.submit(req.body) };
    } catch (e) {
      if (e instanceof JobError) return reply.code(e.status).send({ error: e.message, code: e.code });
      throw e;
    }
  });

  app.get('/api/jobs', async () => ({ jobs: ctx.db.jobs(100).map((j) => ({ ...j, input: { ...(j.input as object), initImage: undefined } })) }));

  app.get<{ Params: { id: string } }>('/api/jobs/:id', async (req, reply) => {
    const j = ctx.db.job(req.params.id);
    return j ? { job: { ...j, input: { ...(j.input as object), initImage: undefined } } } : reply.code(404).send({ error: 'Unknown job.' });
  });

  app.post<{ Params: { id: string } }>('/api/jobs/:id/cancel', async (req, reply) => (ctx.queue.cancel(req.params.id) ? { ok: true } : reply.code(404).send({ error: 'Job is not queued or running.' })));

  app.get<{ Querystring: { limit?: string; offset?: string } }>('/api/outputs', async (req) => ({
    outputs: ctx.db.outputs(Math.min(Number(req.query.limit ?? 200), 1000), Number(req.query.offset ?? 0)),
  }));

  app.get<{ Params: { id: string } }>('/api/outputs/:id', async (req, reply) => {
    const o = ctx.db.output(req.params.id);
    return o ? { output: o } : reply.code(404).send({ error: 'Unknown output.' });
  });

  /** Deletes the file and its recipe sidecar. The UI asks for a press-and-hold first. */
  app.delete<{ Params: { id: string } }>('/api/outputs/:id', async (req, reply) => {
    const o = ctx.db.output(req.params.id);
    if (!o) return reply.code(404).send({ error: 'Unknown output.' });
    const file = join(ctx.cfg.home, o.path);
    rmSync(file, { force: true });
    rmSync(file.replace(/\.[a-z0-9]+$/i, '.json'), { force: true });
    ctx.db.deleteOutput(o.id);
    return { ok: true };
  });

  /** An output's file by id, wherever its folder was when it was made. */
  app.get<{ Params: { id: string } }>('/api/outputs/:id/file', async (req, reply) => {
    const o = ctx.db.output(req.params.id);
    if (!o) return reply.code(404).send({ error: 'Unknown output.' });
    const target = isAbsolute(o.path) ? o.path : resolve(ctx.cfg.home, o.path);
    if (!existsSync(target) || !statSync(target).isFile()) return reply.code(404).send({ error: 'The file is gone from disk.' });
    reply.header('cache-control', 'private, max-age=31536000, immutable');
    return reply.type(o.mime).send(createReadStream(target));
  });

  app.get<{ Params: { '*': string } }>('/api/files/outputs/*', async (req, reply) => {
    const base = resolve(ctx.cfg.home, 'outputs');
    const target = resolve(base, req.params['*']);
    if (!target.startsWith(base + sep)) return reply.code(403).send({ error: 'Outside the outputs folder.' });
    if (!existsSync(target) || !statSync(target).isFile()) return reply.code(404).send({ error: 'Not found.' });
    const ext = target.split('.').pop()?.toLowerCase();
    const type = ({ png: 'image/png', webm: 'video/webm', mp4: 'video/mp4', webp: 'image/webp', json: 'application/json' } as Record<string, string>)[ext ?? ''] ?? 'application/octet-stream';
    reply.header('cache-control', 'private, max-age=31536000, immutable');
    return reply.type(type).send(createReadStream(target));
  });
}
