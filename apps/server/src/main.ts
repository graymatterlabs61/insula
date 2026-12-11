import { APP_VERSION } from '@graymatterlabs/core';
import { buildApp } from './app.ts';
import { runBench } from './bench.ts';
import { parseArgs, USAGE } from './cli.ts';
import { resolveConfig } from './config.ts';

let args;
try {
  args = parseArgs(process.argv.slice(2));
} catch (e) {
  console.error((e as Error).message);
  process.exit(2);
}
if (args.cmd === 'version') {
  console.log(APP_VERSION);
  process.exit(0);
}
if (args.cmd === 'help') {
  console.log(USAGE);
  process.exit(0);
}

const cfg = resolveConfig();
if (args.port !== undefined) cfg.port = args.port;
if (args.home) cfg.home = args.home;

if (args.cmd === 'bench') {
  const app = await buildApp({ ...cfg, probe: true });
  try {
    const r = await runBench(app.ctx, { models: args.models, onLine: (s) => console.log(`  ${s}`) });
    console.log('');
    for (const x of r.results) {
      const what = x.ok ? (x.tokensPerSecond != null ? `${x.tokensPerSecond.toFixed(1)} tokens/s` : x.seconds != null ? `${x.seconds.toFixed(1)} s` : 'done') : `failed: ${x.error}`;
      console.log(`  ${x.modelId} ${x.variantId}: ${what}`);
    }
    console.log(`\n  Saved ${r.file}\n  Share it by opening a pull request that adds it to catalog/measurements/.\n`);
  } catch (e) {
    console.error(`\n  ${(e as Error).message}\n`);
    process.exitCode = 1;
  } finally {
    await app.close();
  }
} else {
  const app = await buildApp({ ...cfg });
  await app.listen({ host: '127.0.0.1', port: cfg.port });
  const port = (app.server.address() as { port: number }).port;
  console.log(`\n  Insula ${APP_VERSION} is running at http://localhost:${port}\n  Home: ${cfg.home}\n`);
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => void app.close().then(() => process.exit(0)));
}
