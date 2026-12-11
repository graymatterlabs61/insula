import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Supervisor } from './supervisor.ts';
import { EngineError, isOomMessage, type ChatDelta, type ChatRequest, type EngineAdapter, type EngineStatus } from './types.ts';

interface Preset {
  model: string;
  mmproj?: string;
  ctx: number;
  gpuLayers?: number | null;
}

/** llama.cpp llama-server in router mode, models declared in a generated preset INI. */
export class LlamaAdapter implements EngineAdapter {
  readonly id = 'llama' as const;
  private presets = new Map<string, Preset>();
  /** llama-server's --models-max: a chat model and a dictation model side by side. fit() decides which stay. */
  static readonly MAX_LOADED = 2;
  private written = '';
  /** Loaded model -> MB it needs, least recently used first. */
  private loaded = new Map<string, number>();
  private sizes = new Map<string, number>();

  constructor(private o: { url?: string; supervisor?: Supervisor; presetPath: string }) {
    o.supervisor?.onExit(() => this.loaded.clear());
  }

  private get base(): string {
    if (this.o.supervisor) return this.o.supervisor.url;
    if (this.o.url) return this.o.url;
    throw new EngineError('The chat engine is not configured.', 'unavailable');
  }

  status(): EngineStatus {
    const s: EngineStatus = this.o.supervisor ? this.o.supervisor.status() : { id: 'llama', state: this.o.url ? 'ready' : 'stopped', url: this.o.url };
    return { ...s, id: 'llama', loadedModel: [...this.loaded.keys()].pop() ?? null };
  }
  async start() {
    this.writePresets();
    await this.o.supervisor?.start();
  }
  async stop() {
    await this.o.supervisor?.stop();
    this.loaded.clear();
  }
  holdsMemory() {
    return this.loaded.size > 0;
  }
  async unload() {
    for (const m of Array.from(this.loaded.keys())) await this.unloadOne(m);
  }
  private async unloadOne(m: string) {
    this.loaded.delete(m);
    await this.post('/models/unload', { model: m }).catch(() => null);
  }

  /** Loaded models that can stay beside `id` (most recent first) with the total held within capMB, and that total. */
  plan(id: string, needMB: number, capMB: number): { keep: string[]; totalMB: number } {
    const keep: string[] = [];
    let totalMB = needMB;
    for (const [m, mb] of [...this.loaded].reverse()) {
      if (keep.length >= LlamaAdapter.MAX_LOADED - 1) break;
      if (m !== id && totalMB + mb <= capMB) {
        keep.push(m);
        totalMB += mb;
      }
    }
    return { keep, totalMB };
  }

  /** Unloads what plan() would not keep, so loading `id` stays within capMB. Returns the MB held once `id` is loaded. */
  async fit(id: string, needMB: number, capMB: number): Promise<number> {
    const { keep, totalMB } = this.plan(id, needMB, capMB);
    this.sizes.set(id, needMB);
    for (const m of Array.from(this.loaded.keys())) if (m !== id && !keep.includes(m)) await this.unloadOne(m);
    return totalMB;
  }

  presetText(): string {
    const lines = ['version = 1', '', '[*]', 'jinja = true', ''];
    for (const [id, p] of this.presets) {
      lines.push(`[${id}]`, `model = ${p.model}`);
      if (p.mmproj) lines.push(`mmproj = ${p.mmproj}`);
      lines.push(`c = ${p.ctx}`);
      if (p.gpuLayers != null) lines.push(`n-gpu-layers = ${p.gpuLayers}`);
      lines.push('');
    }
    return lines.join('\n');
  }

  private writePresets(): boolean {
    const text = this.presetText();
    if (text === this.written) return false;
    mkdirSync(dirname(this.o.presetPath), { recursive: true });
    writeFileSync(this.o.presetPath, text);
    this.written = text;
    return true;
  }

  private async post(path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
    try {
      return await fetch(this.base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw new EngineError('Cancelled', 'cancelled');
      throw new EngineError('The chat engine is not running.', 'unavailable');
    }
  }

  private async ensure(req: ChatRequest): Promise<void> {
    this.presets.set(req.modelId, { model: req.files.model, mmproj: req.files.mmproj, ctx: req.ctx, gpuLayers: req.gpuLayers });
    if (this.writePresets()) await fetch(`${this.base}/models?reload=1`).catch(() => null);
    if (!this.loaded.has(req.modelId)) {
      const r = await this.post('/models/load', { model: req.modelId });
      if (!r.ok) {
        const t = await r.text();
        throw new EngineError(`Could not load ${req.modelId}: ${t.slice(0, 300)}`, isOomMessage(t) ? 'oom' : 'failed');
      }
    }
    this.loaded.delete(req.modelId); // re-insert: most recently used last
    this.loaded.set(req.modelId, this.sizes.get(req.modelId) ?? 0);
  }

  async *chat(req: ChatRequest, signal: AbortSignal): AsyncIterable<ChatDelta> {
    await this.ensure(req);
    const res = await this.post(
      '/v1/chat/completions',
      { model: req.modelId, messages: req.messages, stream: true, temperature: req.temperature ?? 0.7, ...(req.maxTokens ? { max_tokens: req.maxTokens } : {}) },
      signal,
    );
    if (!res.ok || !res.body) {
      const t = await res.text().catch(() => '');
      throw new EngineError(t.slice(0, 300) || `Chat failed (${res.status}).`, isOomMessage(t) ? 'oom' : 'failed');
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    let final: ChatDelta = { done: true };
    try {
      for (;;) {
        let chunk;
        try {
          chunk = await reader.read();
        } catch (e) {
          if (signal.aborted) throw new EngineError('Cancelled', 'cancelled');
          throw e;
        }
        if (chunk.done) break;
        buf += dec.decode(chunk.value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const event = buf.slice(0, i);
          buf = buf.slice(i + 2);
          for (const line of event.split('\n')) {
            if (!line.startsWith('data:')) continue;
            const data = line.slice(5).trim();
            if (data === '[DONE]') {
              yield final;
              return;
            }
            const j = JSON.parse(data) as {
              choices?: { delta?: { content?: string; reasoning_content?: string }; finish_reason?: string | null }[];
              usage?: { prompt_tokens?: number; completion_tokens?: number };
              timings?: { predicted_per_second?: number };
            };
            const d = j.choices?.[0]?.delta;
            if (d?.content) yield { content: d.content };
            if (d?.reasoning_content) yield { reasoning: d.reasoning_content };
            if (j.usage || j.timings) {
              final = { done: true, promptTokens: j.usage?.prompt_tokens, completionTokens: j.usage?.completion_tokens, tokensPerSecond: j.timings?.predicted_per_second };
            }
          }
        }
        if (signal.aborted) throw new EngineError('Cancelled', 'cancelled');
      }
      yield final;
    } finally {
      reader.cancel().catch(() => {});
    }
  }
}
