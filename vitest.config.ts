import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: { include: ['packages/*/test/**/*.test.ts', 'apps/server/test/**/*.test.ts'], testTimeout: 15000, env: { INSULA_FIND_APPS: 'off', INSULA_CATALOG_FEED: 'off' } },
});
