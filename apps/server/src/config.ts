import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { STANDARD_DIRS } from '@graymatterlabs/core';
import { FEED_URL } from './catalog-feed.ts';

export interface Config {
  home: string;
  port: number;
  /** Extra allowed Origin for the Vite dev server, e.g. http://localhost:5173 */
  devOrigin: string | null;
  webDist: string | null;
  catalogDir: string;
  /** The online model list; null when INSULA_CATALOG_FEED is 'off'. */
  catalogFeed: string | null;
}

export const DEFAULT_PORT = 7471;

/**
 * Where the web app and catalog live. In the npm package, this file is bundled into <pkg>/server/main.mjs with
 * web/ and catalog/ next to server/. In the repo, it is apps/server/src/config.ts and they live at the repo root.
 */
export function findAssets(here: string): { webDist: string; catalogDir: string } {
  const pkg = resolve(here, '..');
  if (existsSync(join(pkg, 'catalog')) && existsSync(join(pkg, 'web'))) return { webDist: join(pkg, 'web'), catalogDir: join(pkg, 'catalog') };
  const repo = resolve(here, '../../..');
  return { webDist: join(repo, 'apps/web/dist'), catalogDir: join(repo, 'catalog') };
}

export function resolveConfig(env = process.env): Config {
  const assets = findAssets(import.meta.dirname);
  return {
    home: resolve(env.INSULA_HOME ?? join(homedir(), 'Insula')),
    port: Number(env.INSULA_PORT ?? DEFAULT_PORT),
    devOrigin: env.INSULA_DEV_ORIGIN ?? null,
    webDist: env.INSULA_WEB_DIST ?? assets.webDist,
    catalogDir: env.INSULA_CATALOG ?? assets.catalogDir,
    catalogFeed: env.INSULA_CATALOG_FEED === 'off' ? null : (env.INSULA_CATALOG_FEED ?? FEED_URL),
  };
}

/** Create the Insula home tree (spec section 8). Never deletes or moves anything. */
export function ensureHome(home: string): void {
  for (const d of STANDARD_DIRS) mkdirSync(join(home, d), { recursive: true });
}
