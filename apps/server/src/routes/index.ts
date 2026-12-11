import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context.ts';
import { catalogRoutes } from './catalog.ts';
import { chatRoutes } from './chat.ts';
import { jobRoutes } from './jobs.ts';
import { systemRoutes } from './system.ts';

export async function registerRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  await catalogRoutes(app, ctx);
  await jobRoutes(app, ctx);
  await chatRoutes(app, ctx);
  await systemRoutes(app, ctx);
}
