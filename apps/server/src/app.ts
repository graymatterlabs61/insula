import { existsSync } from 'node:fs';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import { APP_VERSION } from '@graymatterlabs/core';
import { ensureHome, resolveConfig, type Config } from './config.ts';
import { openDb } from './db.ts';
import { EventBus } from './events.ts';
import { registerSecurity } from './security.ts';
import { createContext, type AppContext } from './context.ts';
import type { Classifier } from './safety/gate.ts';
import type { FoundFolder } from './library/sources.ts';
import { registerRoutes } from './routes/index.ts';

export interface BuildOptions extends Partial<Config> {
  /** Probe hardware at boot (tests pass false and inject a profile). */
  probe?: boolean;
  context?: Partial<AppContext> & { classifier?: Classifier; released?: boolean };
  /** Other apps' model folders (tests); by default Insula looks on this computer. */
  findApps?: () => FoundFolder[];
}

export async function buildApp(opts: BuildOptions = {}): Promise<FastifyInstance & { ctx: AppContext }> {
  const cfg: Config = { ...resolveConfig(), ...opts } as Config;
  if (opts.webDist === undefined && opts.home) cfg.webDist = resolveConfig().webDist;
  ensureHome(cfg.home);
  const app = Fastify({ logger: false, bodyLimit: 64 * 1024 * 1024 });
  registerSecurity(app, { port: cfg.port, devOrigin: cfg.devOrigin });

  const db = openDb(join(cfg.home, 'insula.db'));
  const bus = new EventBus();
  const ctx = await createContext({ cfg, db, bus, probe: opts.probe ?? true, overrides: opts.context, findApps: opts.findApps });
  app.addHook('onClose', async () => {
    await ctx.shutdown();
    db.close();
  });

  app.all('/api/health', async () => ({ ok: true, version: APP_VERSION }));
  await registerRoutes(app, ctx);

  if (cfg.webDist && existsSync(join(cfg.webDist, 'index.html'))) {
    await app.register(fastifyStatic, { root: cfg.webDist, prefix: '/', wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !req.url.startsWith('/api/')) return reply.sendFile('index.html');
      return reply.code(404).send({ error: 'Not found' });
    });
  } else {
    // No built UI: in dev, send people to the Vite UI; otherwise say how to build it.
    app.setNotFoundHandler((req, reply) => {
      if (req.method !== 'GET' || req.url.startsWith('/api/')) return reply.code(404).send({ error: 'Not found' });
      if (cfg.devOrigin) return reply.redirect(cfg.devOrigin + req.url);
      return reply
        .type('text/html; charset=utf-8')
        .send('<!doctype html><meta charset="utf-8"><title>Insula</title><body style="font:15px/1.6 system-ui;background:#000;color:#ddd;padding:48px"><p>The Insula web app is not built yet.</p><p>Run <code>npm start</code> to build it and start Insula, or <code>npm run dev</code> and open http://localhost:5173.</p></body>');
    });
  }

  return Object.assign(app, { ctx }) as unknown as FastifyInstance & { ctx: AppContext };
}
