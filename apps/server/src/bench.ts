import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { APP_VERSION, pickDevice, toMeasurementFile, type Measurement } from '@graymatterlabs/core';
import type { AppContext } from './context.ts';
import { engineFiles } from './library/local-models.ts';

export interface BenchResult {
  modelId: string;
  variantId: string;
  ok: boolean;
  seconds?: number | null;
  tokensPerSecond?: number | null;
  error?: string;
}

const IMAGE_PROMPT = 'a lighthouse on a cliff at dusk, waves below, photograph';
const CHAT_PROMPT = 'Explain in about 120 words why lighthouses use Fresnel lenses.';

/**
 * Runs one fixed job per model on the real engines and writes a shareable measurement file to
 * <home>/measurements/. Image and video use the model's default size and steps; chat streams a fixed prompt.
 */
export async function runBench(ctx: AppContext, o: { models?: string[]; onLine?: (s: string) => void }): Promise<{ file: string; results: BenchResult[] }> {
  const device = pickDevice(ctx.hardware);
  if (!device) throw new Error('No usable GPU found. Bench measures GPU runs; CPU-only machines are graded by estimate.');
  await ctx.library.scan();
  const wanted = o.models?.length ? o.models : ctx.catalog.filter((m) => Object.values(ctx.library.installed(m.id)).some(Boolean)).map((m) => m.id);
  const results: BenchResult[] = [];
  const started = new Date().toISOString();
  const say = o.onLine ?? (() => {});

  for (const id of wanted) {
    const m = ctx.catalog.find((x) => x.id === id);
    if (!m) {
      results.push({ modelId: id, variantId: '', ok: false, error: 'Unknown model.' });
      continue;
    }
    const installed = ctx.library.installed(m.id);
    const v = m.variants.find((x) => installed[x.id]) ?? m.variants[0];
    say(`${m.name} (${v.id})...`);
    try {
      if (m.modality === 'llm') {
        const files: Record<string, string> = engineFiles(ctx.library.variant(m.id, v.id)?.files ?? []);
        await ctx.engines.chat.start();
        let tps: number | null = null;
        const t0 = Date.now();
        for await (const d of ctx.engines.chat.chat!({ modelId: m.id, files, messages: [{ role: 'user', content: CHAT_PROMPT }], ctx: 8192, maxTokens: 256 }, new AbortController().signal)) {
          if (d.tokensPerSecond) tps = d.tokensPerSecond;
        }
        const meas: Measurement = { modelId: m.id, variantId: v.id, deviceId: device.id, backend: device.backend, settingsKey: 'ctx8192', peakMB: null, seconds: (Date.now() - t0) / 1000, tokensPerSecond: tps, oom: false, at: new Date().toISOString() };
        ctx.db.addMeasurement(meas);
        results.push({ modelId: m.id, variantId: v.id, ok: true, tokensPerSecond: tps });
      } else if (m.modality === 'image' || m.modality === 'video') {
        const job = ctx.queue.submit({ mode: m.modality === 'video' ? 'video' : 'generate', modelId: m.id, variantId: v.id, prompt: IMAGE_PROMPT, seed: 42, batch: 1 });
        await ctx.queue.idle();
        const done = ctx.db.job(job.id);
        if (done?.status !== 'completed') throw new Error(done?.error ?? 'Job did not finish.');
        const meas = ctx.db.measurements().find((x) => x.modelId === m.id && x.variantId === v.id);
        results.push({ modelId: m.id, variantId: v.id, ok: true, seconds: meas?.seconds ?? null });
      } else {
        results.push({ modelId: m.id, variantId: v.id, ok: false, error: 'Bench covers chat, image and video models.' });
      }
    } catch (e) {
      results.push({ modelId: m.id, variantId: v.id, ok: false, error: (e as Error).message });
    }
  }

  const mine = ctx.db.measurements().filter((x) => x.at >= started && wanted.includes(x.modelId));
  const file = toMeasurementFile(mine, device, `insula ${APP_VERSION}`, process.platform);
  const dir = join(ctx.cfg.home, 'measurements');
  mkdirSync(dir, { recursive: true });
  const slug = device.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const path = join(dir, `${slug}-${device.backend}-${started.slice(0, 10)}.json`);
  writeFileSync(path, JSON.stringify(file, null, 2) + '\n');
  return { file: path, results };
}
