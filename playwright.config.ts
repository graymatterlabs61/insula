import { join } from 'node:path';
import { defineConfig } from '@playwright/test';

// The server runs with a fake home holding LM Studio and ComfyUI folders, so the tests see "found on this PC" models.
const fakeHome = join(process.cwd(), '.insula-test-e2e', 'fake-home');

export default defineConfig({
  testDir: 'apps/web/e2e',
  timeout: 60_000,
  // One shared server with mutable settings (folders, found apps): parallel files race each other.
  workers: 1,
  use: { baseURL: 'http://localhost:7473', viewport: { width: 1440, height: 900 } },
  webServer: {
    command: 'npm run build -w @graymatterlabs/insula-web && node scripts/e2e-fixtures.mjs && npx tsx apps/server/src/main.ts --port 7473 --home .insula-test-e2e',
    // App settings folders too, or the server finds the real machine's apps (Comfy Desktop keeps its list in APPDATA).
    env: { HOME: fakeHome, USERPROFILE: fakeHome, APPDATA: join(fakeHome, 'AppData', 'Roaming'), LOCALAPPDATA: join(fakeHome, 'AppData', 'Local'), XDG_CONFIG_HOME: join(fakeHome, '.config'), XDG_DATA_HOME: join(fakeHome, '.local', 'share'), INSULA_FIND_APPS: 'on', INSULA_CATALOG_FEED: 'off' },
    url: 'http://localhost:7473/',
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
