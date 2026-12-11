import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { cpuBudgetMB, deviceBudgetMB, gradeModel, pickDevice, type ModelManifest } from '@graymatterlabs/core';
import type { AppContext } from '../context.ts';
import type { Arbiter } from '../engines/arbiter.ts';
import type { LlamaAdapter } from '../engines/llama.ts';
import { EngineError, type ChatMessage, type ChatRequest } from '../engines/types.ts';
import { engineFiles } from '../library/local-models.ts';
import { searchContext, webSearch } from '../search.ts';

const ENHANCE_SYSTEM =
  'You turn rough ideas into one image-generation prompt. Reply with the prompt only: one paragraph, concrete subject, setting, lighting, lens or medium, mood. No preamble, no quotes, no lists.';

function prepare(ctx: AppContext, modelId: string | undefined, variantId?: string, task: 'chat' | 'asr' = 'chat'): { m: ModelManifest; req: Omit<ChatRequest, 'messages'>; needMB: number } {
  const llms = ctx.models().filter((m) => (task === 'asr' ? m.tasks.includes('asr') && m.engine === 'llama' : m.tasks.includes('chat')) && m.status === 'ready');
  const installedFirst = (m: ModelManifest) => Object.values(ctx.library.installed(m.id)).some(Boolean);
  const ordered = [...llms].sort((a, b) => Number(b.content === 'filtered') - Number(a.content === 'filtered') || Number(b.tags.includes('starter')) - Number(a.tags.includes('starter')));
  const m = (modelId ? llms.find((x) => x.id === modelId) : (ordered.find(installedFirst))) ?? null;
  if (!m) throw new EngineError(task === 'asr' ? 'No speech-to-text model is installed. Download Qwen3 ASR from Library.' : 'No chat model is installed. Download one from Library.', 'bad_request');
  if (m.content === 'unfiltered' && !ctx.gate.showUnfiltered()) throw new EngineError(`${m.name} is Unfiltered. Turn on Show Unfiltered models in Settings first.`, 'bad_request');
  const g = gradeModel(m, ctx.hardware, ctx.db.measurements());
  const vid = variantId ?? (Object.entries(ctx.library.installed(m.id)).find(([, ok]) => ok)?.[0] ?? g.recommended);
  const grade = g.grades[vid];
  const files: Record<string, string> = engineFiles(ctx.library.variant(m.id, vid)?.files ?? []);
  if (!files.model) throw new EngineError(`${m.name} (${vid}) is not installed yet. Download it from Library.`, 'bad_request');
  const ctxLen = Math.max(2048, Math.min(m.llm!.ctx_default, grade?.ctx?.usable || m.llm!.ctx_default));
  return {
    m,
    needMB: grade?.needMB ?? 0,
    req: { modelId: `${m.id}@${vid}`, files, ctx: ctxLen, gpuLayers: grade?.deviceId ? (grade.tier === 'slow' || grade.tier === 'none' ? null : 999) : 0 },
  };
}

/**
 * GPU lease for one llama model. Models already loaded (a chat model and a dictation model) stay beside it while
 * the sum of their needMB fits the budget, else the least recently used go. The arbiter is told the sum, so an
 * image job unloads all of them.
 */
export async function leaseLlama(arbiter: Arbiter, llama: LlamaAdapter, modelId: string, needMB: number, budgetMB: number): Promise<() => void> {
  const planned = llama.plan(modelId, needMB, budgetMB).totalMB;
  const release = await arbiter.acquire('llama', llama, planned);
  // What is loaded may have changed while waiting; never hold more than the arbiter made room for.
  arbiter.note('llama', llama, await llama.fit(modelId, needMB, planned));
  return release;
}

// ponytail: same budget as the arbiter's in context.ts; read it from the Arbiter if it ever exposes one.
function budgetMB(ctx: AppContext): number {
  const d = pickDevice(ctx.hardware);
  return d ? deviceBudgetMB(d, ctx.hardware) : cpuBudgetMB(ctx.hardware);
}

const lease = (ctx: AppContext, p: { req: { modelId: string }; needMB: number }) =>
  leaseLlama(ctx.arbiter, ctx.engines.chat as LlamaAdapter, p.req.modelId, p.needMB, budgetMB(ctx));

export async function chatRoutes(app: FastifyInstance, ctx: AppContext) {
  app.post<{ Body: { modelId?: string; variantId?: string; messages: ChatMessage[]; chatId?: string; temperature?: number; search?: boolean } }>('/api/chat', async (req, reply) => {
    let p;
    try {
      if (!Array.isArray(req.body?.messages) || !req.body.messages.length) throw new EngineError('messages is required.', 'bad_request');
      p = prepare(ctx, req.body.modelId, req.body.variantId);
    } catch (e) {
      return reply.code(e instanceof EngineError && e.code === 'bad_request' ? 409 : 500).send({ error: (e as Error).message });
    }
    const chatId = req.body.chatId ?? randomUUID();
    const now = () => new Date().toISOString();
    const created = ctx.db.sql.prepare('INSERT OR IGNORE INTO chats (id, title, model_id, created_at) VALUES (?, ?, ?, ?)').run(chatId, firstText(req.body.messages).slice(0, 80), p.m.id, now());
    // A bot's instructions are the system message; keep it with the first turn so a reopened chat still has it.
    const sys = req.body.messages[0];
    if (Number(created.changes) === 1 && sys?.role === 'system' && req.body.messages.length > 1) {
      ctx.db.sql.prepare('INSERT INTO messages (id, chat_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)').run(randomUUID(), chatId, 'system', JSON.stringify(sys.content), now());
    }
    const last = req.body.messages[req.body.messages.length - 1];
    ctx.db.sql.prepare('INSERT INTO messages (id, chat_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)').run(randomUUID(), chatId, last.role, JSON.stringify(last.content), now());

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-chat-id': chatId });
    const ac = new AbortController();
    res.on('close', () => ac.abort());
    const send = (o: unknown) => !res.writableEnded && res.write(`data: ${JSON.stringify(o)}\n\n`);
    let text = '';
    let release: (() => void) | null = null;
    let messages = req.body.messages;
    try {
      // The globe was on for this message: search first, then hand the model the results ahead of the question.
      if (req.body.search === true) {
        const query = firstText([last]).slice(0, 200);
        send({ type: 'search', query });
        try {
          const sources = await webSearch(query, ctx.settings(), ac.signal);
          send({ type: 'sources', query, sources });
          if (sources.length) messages = [...messages.slice(0, -1), withContext(last, searchContext(query, sources))];
        } catch (e) {
          if (ac.signal.aborted) throw new EngineError('cancelled', 'cancelled');
          send({ type: 'sources', query, sources: [], error: (e as Error).message });
        }
      }
      release = await lease(ctx, p);
      await ctx.engines.chat.start();
      send({ type: 'start', chatId, model: p.m.name });
      for await (const d of ctx.engines.chat.chat!({ ...p.req, messages, temperature: req.body.temperature }, ac.signal)) {
        if (d.content) text += d.content;
        send({ type: d.done ? 'done' : 'delta', ...d });
      }
      ctx.db.sql.prepare('INSERT INTO messages (id, chat_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)').run(randomUUID(), chatId, 'assistant', JSON.stringify(text), now());
    } catch (e) {
      if (!(e instanceof EngineError && e.code === 'cancelled')) send({ type: 'error', error: (e as Error).message, code: e instanceof EngineError ? e.code : 'failed' });
    } finally {
      release?.();
      if (!res.writableEnded) res.end();
    }
  });

  app.post<{ Body: { prompt: string; modelId?: string } }>('/api/prompt/enhance', async (req, reply) => {
    const prompt = String(req.body?.prompt ?? '').trim();
    if (!prompt) return reply.code(400).send({ error: 'Write something to enhance first.' });
    let p;
    try {
      p = prepare(ctx, req.body.modelId);
    } catch (e) {
      return reply.code(409).send({ error: (e as Error).message });
    }
    const release = await lease(ctx, p);
    try {
      await ctx.engines.chat.start();
      let out = '';
      const ac = new AbortController();
      reply.raw.on('close', () => {
        if (!reply.raw.writableFinished) ac.abort();
      });
      for await (const d of ctx.engines.chat.chat!({ ...p.req, maxTokens: 300, messages: [{ role: 'system', content: ENHANCE_SYSTEM }, { role: 'user', content: prompt }] }, ac.signal)) if (d.content) out += d.content;
      return { prompt: out.trim() };
    } catch (e) {
      return reply.code(500).send({ error: (e as Error).message });
    } finally {
      release();
    }
  });

  // Speech to text on the chat engine: llama-server takes the audio as an input_audio part (16 kHz mono WAV from the browser).
  // Qwen3-ASR puts "language X" in the reasoning block and only the transcript in the content.
  app.post<{ Body: { audio?: string; modelId?: string } }>('/api/transcribe', async (req, reply) => {
    const audio = typeof req.body?.audio === 'string' ? req.body.audio : '';
    if (!audio || !/^[A-Za-z0-9+/]+=*$/.test(audio)) return reply.code(400).send({ error: 'Send the recording as base64 WAV.' });
    let p;
    try {
      p = prepare(ctx, req.body.modelId, undefined, 'asr');
    } catch (e) {
      return reply.code(409).send({ error: (e as Error).message });
    }
    const release = await lease(ctx, p);
    try {
      await ctx.engines.chat.start();
      const ac = new AbortController();
      reply.raw.on('close', () => {
        if (!reply.raw.writableFinished) ac.abort();
      });
      let text = '';
      let reasoning = '';
      const messages: ChatMessage[] = [{ role: 'user', content: [{ type: 'input_audio', input_audio: { data: audio, format: 'wav' } }] }];
      for await (const d of ctx.engines.chat.chat!({ ...p.req, temperature: 0, messages }, ac.signal)) {
        if (d.content) text += d.content;
        if (d.reasoning) reasoning += d.reasoning;
      }
      return { text: text.trim(), language: reasoning.match(/language\s+([A-Za-z]+)/)?.[1] ?? null, model: p.m.name };
    } catch (e) {
      return reply.code(500).send({ error: (e as Error).message });
    } finally {
      release();
    }
  });

  app.get('/api/chats', async () => ({ chats: ctx.db.sql.prepare('SELECT id, title, model_id AS modelId, created_at AS createdAt FROM chats ORDER BY created_at DESC LIMIT 200').all() }));

  app.get<{ Params: { id: string } }>('/api/chats/:id', async (req) => ({
    messages: (ctx.db.sql.prepare('SELECT role, content, created_at AS createdAt FROM messages WHERE chat_id = ? ORDER BY created_at, rowid').all(req.params.id) as { role: string; content: string; createdAt: string }[]).map((m) => ({ ...m, content: JSON.parse(m.content) })),
  }));

  app.delete<{ Params: { id: string } }>('/api/chats/:id', async (req) => {
    ctx.db.sql.prepare('DELETE FROM messages WHERE chat_id = ?').run(req.params.id);
    ctx.db.sql.prepare('DELETE FROM chats WHERE id = ?').run(req.params.id);
    return { ok: true };
  });
}

/** The message with a block of text put ahead of what the user wrote. */
function withContext(m: ChatMessage, block: string): ChatMessage {
  if (typeof m.content === 'string') return { ...m, content: block + m.content };
  return { ...m, content: [{ type: 'text', text: block }, ...m.content] } as ChatMessage;
}

function firstText(messages: ChatMessage[]): string {
  const u = messages.find((m) => m.role === 'user');
  if (!u) return 'New chat';
  const text = typeof u.content === 'string' ? u.content : (u.content.find((c) => c.type === 'text') as { text: string } | undefined)?.text ?? 'Image chat';
  // Files and earlier chats attached with @ come first as <file>/<chat> blocks; the title is the question after them.
  return text.replace(/<(file|chat) name="[^"]*">[\s\S]*?<\/\1>\s*/g, '').trim() || 'Chat about a file';
}
