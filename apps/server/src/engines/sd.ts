import type { Supervisor } from './supervisor.ts';
import { EngineError, isOomMessage, type EngineAdapter, type EngineStatus, type GenProgress, type GenRequest, type GenResult } from './types.ts';

interface ModelFile {
  id: string;
  name: string;
  category: string;
  root: string;
  relative_path: string;
}

const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase();

/** Pick sd-server's opaque file ID for an absolute path (spec 5: duplicates carry their absolute path as `name`). */
export function matchFileId(abs: string, files: ModelFile[]): string | null {
  const a = norm(abs);
  const exact = files.find((f) => norm(f.name) === a);
  if (exact) return exact.id;
  const c = files.filter((f) => a.endsWith('/' + norm(f.relative_path)));
  if (c.length <= 1) return c[0]?.id ?? null;
  const inRoot = c.filter((f) => f.root && a.startsWith(norm(f.root).replace(/\/$/, '') + '/'));
  if (inRoot.length === 1) return inRoot[0].id;
  throw new EngineError(`There is more than one ${c[0].relative_path} across your model folders. Remove the duplicate, or remove one folder in Library.`, 'bad_request');
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** stable-diffusion.cpp server, native async API (/sdcpp/v1). */
export class SdAdapter implements EngineAdapter {
  readonly id = 'sd' as const;
  private lastModel: string | null = null;

  constructor(private o: { url?: string; supervisor?: Supervisor; pollMs?: number }) {
    o.supervisor?.onExit(() => (this.lastModel = null));
  }

  private get base(): string {
    if (this.o.supervisor) return this.o.supervisor.url;
    if (this.o.url) return this.o.url;
    throw new EngineError('The image engine is not configured.', 'unavailable');
  }

  status(): EngineStatus {
    const s: EngineStatus = this.o.supervisor ? this.o.supervisor.status() : { id: 'sd', state: this.o.url ? 'ready' : 'stopped', url: this.o.url };
    return { ...s, id: 'sd', loadedModel: this.lastModel };
  }
  async start() {
    await this.o.supervisor?.start();
  }
  async stop() {
    await this.o.supervisor?.stop();
    this.lastModel = null;
  }
  /** sd-server has no unload endpoint; restarting the process is how its VRAM is freed. */
  async unload() {
    if (this.o.supervisor && this.lastModel) await this.o.supervisor.restart();
    this.lastModel = null;
  }
  holdsMemory() {
    return this.lastModel !== null;
  }

  private async call(path: string, init?: RequestInit): Promise<Response> {
    try {
      return await fetch(this.base + path, init);
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e;
      throw new EngineError('The image engine is not running.', 'unavailable');
    }
  }

  private async resolve(files: Record<string, string>): Promise<Record<string, string>> {
    const list = async () => ((await (await this.call('/sdcpp/v1/model-files')).json()) as { files: ModelFile[] }).files;
    let all = await list();
    const out: Record<string, string> = {};
    let refreshed = false;
    for (const [role, abs] of Object.entries(files)) {
      let id = matchFileId(abs, all);
      if (!id && !refreshed) {
        refreshed = true;
        await this.call('/sdcpp/v1/models/refresh', { method: 'POST' }).catch(() => null);
        all = await list();
        id = matchFileId(abs, all);
      }
      if (!id) throw new EngineError(`The image engine cannot see ${abs}. Check that its folder is in Library > Folders.`, 'bad_request');
      out[role] = id;
    }
    return out;
  }

  /**
   * Maps each LoRA file to the path the engine itself lists in /capabilities, preferring the entry whose display
   * path matches the file's path inside its loras folder. Servers that list no LoRAs get the relative path.
   */
  private async resolveLoras(loras: { path: string; weight: number }[]): Promise<{ path: string; multiplier: number }[]> {
    if (!loras.length) return [];
    type Cap = { name: string; path: string; display_path?: string };
    const list = async (): Promise<Cap[] | null> => {
      const r = await this.call('/sdcpp/v1/capabilities');
      const j = (await r.json().catch(() => ({}))) as { loras?: Cap[] };
      return Array.isArray(j.loras) ? j.loras : null;
    };
    let caps = await list();
    if (!caps) return loras.map((l) => ({ path: loraId(l.path), multiplier: l.weight }));
    const norm = (x: string) => x.replace(/\\/g, '/');
    const base = (x: string) => norm(x).split('/').pop()!.toLowerCase();
    const oneOf = <T,>(xs: T[]) => (xs.length === 1 ? xs[0] : undefined);
    const find =(abs: string): Cap | undefined => {
      const a = norm(abs);
      const rel = loraId(abs);
      return (
        // Same file name in two folders: the engine shows each by its full path.
        caps!.find((c) => c.display_path && norm(c.display_path).toLowerCase() === a.toLowerCase()) ??
        caps!.find((c) => c.display_path && norm(c.display_path) === rel) ??
        caps!.find((c) => norm(c.path) === a) ??
        caps!.filter((c) => c.display_path && a.endsWith('/' + norm(c.display_path))).sort((x, y) => y.display_path!.length - x.display_path!.length)[0] ??
        // The engine lists a file name found in two folders once (ComfyUI Desktop's shared and per-install loras/).
        // ponytail: trusts a unique name match; two different LoRAs sharing a name in different folders would need size checks.
        oneOf(caps!.filter((c) => base(c.display_path ?? c.path) === base(a)))
      );
    };
    const out: { path: string; multiplier: number }[] = [];
    let refreshed = false;
    for (const l of loras) {
      let c = find(l.path);
      if (!c && !refreshed) {
        refreshed = true;
        await this.call('/sdcpp/v1/models/refresh', { method: 'POST' }).catch(() => null);
        caps = (await list()) ?? caps;
        c = find(l.path);
      }
      if (!c) throw new EngineError(`The image engine cannot see the LoRA ${loraId(l.path)}. Check that its folder is in Library > Folders.`, 'bad_request');
      out.push({ path: c.path, multiplier: l.weight });
    }
    return out;
  }

  private body(r: GenRequest, models: Record<string, string>, lora: { path: string; multiplier: number }[]) {
    const b64 = (b?: Buffer) => (b ? b.toString('base64') : null);
    const common = {
      prompt: r.prompt,
      negative_prompt: r.negative ?? '',
      width: r.width,
      height: r.height,
      seed: r.seed,
      strength: r.strength ?? 0.75,
      init_image: b64(r.initImage),
      mask_image: b64(r.maskImage),
      ref_images: (r.refImages ?? []).map((x) => x.toString('base64')),
      sample_params: { sample_steps: r.steps, ...(r.sampler ? { sample_method: r.sampler } : {}), guidance: { txt_cfg: r.cfg } },
      lora,
      vae_tiling_params: { enabled: !!r.lowMemory?.vaeTiling },
      model: { recipe: r.recipe, models },
    };
    if (r.kind === 'vid') return { ...common, video_frames: r.frames ?? 33, fps: r.fps ?? 16, output_format: 'webm' };
    return {
      ...common,
      batch_count: r.batch ?? 1,
      output_format: 'png',
      embed_image_metadata: true,
      ...(r.upscale ? { hires: { enabled: true, upscaler: r.upscale.upscaler, scale: r.upscale.scale, denoising_strength: r.upscale.denoise } } : {}),
    };
  }

  async generate(r: GenRequest, onProgress: (p: GenProgress) => void, signal: AbortSignal): Promise<GenResult> {
    try {
      return await this.attempt(r, onProgress, signal);
    } catch (e) {
      // ComfyUI's fallback: out of memory without VAE tiling runs once more with it, which decodes in far less memory.
      if (!(e instanceof EngineError) || e.code !== 'oom' || r.lowMemory?.vaeTiling || signal.aborted) throw e;
      await this.start();
      return this.attempt({ ...r, lowMemory: { ...r.lowMemory, vaeTiling: true } }, onProgress, signal);
    }
  }

  private async attempt(r: GenRequest, onProgress: (p: GenProgress) => void, signal: AbortSignal): Promise<GenResult> {
    try {
      return await this.run(r, onProgress, signal);
    } catch (e) {
      // A process that dies mid-job looks like "not running"; its log says whether memory ran out.
      if (e instanceof EngineError && e.code === 'unavailable' && isOomMessage(this.o.supervisor?.logTail?.() ?? '')) {
        throw new EngineError('The image engine ran out of memory and stopped. Try a smaller variant or size.', 'oom');
      }
      throw e;
    }
  }

  private async run(r: GenRequest, onProgress: (p: GenProgress) => void, signal: AbortSignal): Promise<GenResult> {
    if (signal.aborted) throw new EngineError('Cancelled', 'cancelled');
    const models = await this.resolve(r.files);
    const lora = await this.resolveLoras(r.loras ?? []);
    if (signal.aborted) throw new EngineError('Cancelled', 'cancelled');
    const res = await this.call(`/sdcpp/v1/${r.kind === 'vid' ? 'vid_gen' : 'img_gen'}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(this.body(r, models, lora)),
    });
    const sub = (await res.json().catch(() => ({}))) as { id?: string; error?: string; message?: string };
    if (!res.ok || !sub.id) throw new EngineError(sub.error ?? sub.message ?? `Image engine refused the job (${res.status}).`, res.status >= 500 ? 'failed' : 'bad_request');
    this.lastModel = `${r.manifestId}:${r.variantId}`;
    const t0 = Date.now();
    let cancelled: Promise<unknown> | null = null;
    const onAbort = () => {
      cancelled = this.call(`/sdcpp/v1/jobs/${sub.id}/cancel`, { method: 'POST' }).catch(() => null);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    try {
      for (;;) {
        if (cancelled) {
          await cancelled;
          throw new EngineError('Cancelled', 'cancelled');
        }
        const j = (await (await this.call(`/sdcpp/v1/jobs/${sub.id}`)).json()) as {
          status: string;
          progress?: { stage?: string; completed?: number | null; total?: number | null; elapsed_ms?: number };
          result?: { images?: { b64_json: string }[]; b64_json?: string; mime_type?: string };
          error?: { message?: string } | null;
        };
        if (j.progress) onProgress({ stage: j.progress.stage ?? j.status, step: j.progress.completed ?? null, total: j.progress.total ?? null, elapsedMs: j.progress.elapsed_ms ?? Date.now() - t0 });
        if (j.status === 'completed') {
          const seconds = (Date.now() - t0) / 1000;
          if (r.kind === 'vid') return { images: [], video: Buffer.from(j.result?.b64_json ?? '', 'base64'), mime: j.result?.mime_type ?? 'video/webm', seed: r.seed, seconds };
          return { images: (j.result?.images ?? []).map((i) => Buffer.from(i.b64_json, 'base64')), mime: 'image/png', seed: r.seed, seconds };
        }
        if (j.status === 'failed') {
          const m = j.error?.message ?? 'Generation failed.';
          throw new EngineError(m, isOomMessage(m) ? 'oom' : 'failed');
        }
        if (j.status === 'cancelled') {
          if (cancelled) await cancelled;
          throw new EngineError('Cancelled', 'cancelled');
        }
        await sleep(this.o.pollMs ?? 250);
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }
}

/** sd-server LoRA IDs are paths relative to a loras folder. */
function loraId(abs: string): string {
  const p = abs.replace(/\\/g, '/');
  const m = p.match(/\/(?:loras|lora|lycoris)\/(.+)$/i);
  return m ? m[1] : p.split('/').pop()!;
}
