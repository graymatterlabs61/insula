import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { Arbiter } from '../src/engines/arbiter.ts';
import { LlamaAdapter } from '../src/engines/llama.ts';
import type { EngineAdapter } from '../src/engines/types.ts';
import { leaseLlama } from '../src/routes/chat.ts';

const tmp = mkdtempSync(join(tmpdir(), 'insula-llama2-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** llama-server in router mode that tracks what is resident. */
async function fakeRouter() {
  const loads: string[] = [];
  const unloads: string[] = [];
  const resident = new Set<string>();
  const body = async (req: IncomingMessage) => {
    let s = '';
    for await (const c of req) s += c;
    return JSON.parse(s || '{}');
  };
  const json = (res: ServerResponse, v: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(v));
  const s = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url?.startsWith('/models')) return json(res, { data: [...resident].map((id) => ({ id })) });
    if (req.url === '/models/load') {
      const m = (await body(req)).model;
      loads.push(m);
      resident.add(m);
      return json(res, { success: true });
    }
    if (req.url === '/models/unload') {
      const m = (await body(req)).model;
      unloads.push(m);
      resident.delete(m);
      return json(res, { success: true });
    }
    if (req.url === '/v1/chat/completions') {
      await body(req);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      return res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' } }] })}\n\ndata: [DONE]\n\n`);
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, loads, unloads, resident, close: () => new Promise<void>((r) => { s.closeAllConnections(); s.close(() => r()); }) };
}

// Our own sizes, not catalog numbers: a 5 GB chat model and a 2 GB dictation model.
const CHAT = { id: 'test-chat@q4', mb: 5000 };
const ASR = { id: 'test-asr@q8', mb: 2000 };

let f: Awaited<ReturnType<typeof fakeRouter>>;
afterEach(() => f?.close());

async function setup(budget: number) {
  f = await fakeRouter();
  const arbiter = new Arbiter({ budgetMB: () => budget });
  const llama = new LlamaAdapter({ url: f.url, presetPath: join(tmp, `${budget}.ini`) });
  const use = async (m: { id: string; mb: number }) => {
    const release = await leaseLlama(arbiter, llama, m.id, m.mb, budget);
    try {
      for await (const _ of llama.chat({ modelId: m.id, files: { model: `/${m.id}.gguf` }, messages: [{ role: 'user', content: 'hi' }], ctx: 4096 }, new AbortController().signal));
    } finally {
      release();
    }
  };
  return { arbiter, llama, use };
}

describe('chat and dictation on one llama-server', () => {
  it('keeps both loaded when their sum fits the budget, so dictation does not reload chat', async () => {
    const { llama, use } = await setup(8000);
    await use(CHAT);
    await use(ASR);
    await use(CHAT);
    expect(f.loads).toEqual([CHAT.id, ASR.id]);
    expect(f.unloads).toEqual([]);
    expect([...f.resident]).toEqual([CHAT.id, ASR.id]);
    expect(llama.status().loadedModel).toBe(CHAT.id);
  });

  it('evicts the older model when both do not fit', async () => {
    const { use } = await setup(6000);
    await use(CHAT);
    await use(ASR);
    expect(f.unloads).toEqual([CHAT.id]);
    expect([...f.resident]).toEqual([ASR.id]);
    await use(CHAT);
    expect(f.unloads).toEqual([CHAT.id, ASR.id]);
    expect([...f.resident]).toEqual([CHAT.id]);
  });

  it('an image job after chat and dictation unloads both', async () => {
    const { arbiter, llama, use } = await setup(8000);
    await use(CHAT);
    await use(ASR);
    const image = { id: 'sd', holdsMemory: () => false, unload: async () => {} } as unknown as EngineAdapter;
    // 3000 fits beside either model alone; only the arbiter knowing the sum (7000) makes room.
    (await arbiter.acquire('sd', image, 3000))();
    expect(f.unloads.sort()).toEqual([ASR.id, CHAT.id].sort());
    expect(f.resident.size).toBe(0);
    expect(llama.holdsMemory()).toBe(false);
  });
});
