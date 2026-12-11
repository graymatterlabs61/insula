import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { encodePng } from '../src/outputs/png.ts';

async function body(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const s = Buffer.concat(chunks).toString('utf8');
  return s ? JSON.parse(s) : null;
}
const json = (res: ServerResponse, code: number, v: unknown) => {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(v));
};
async function listen(s: Server): Promise<string> {
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}

/** Mimics the stable-diffusion.cpp server native async API as documented. */
export async function fakeSdServer(
  files: Array<{ id: string; name: string; category: string; root: string; relative_path: string }>,
  opts: { loras?: Array<{ name: string; path: string; display_path: string }> } = {},
) {
  const jobs = new Map<string, { status: string; polls: number; prompt: string; kind: string }>();
  const received: any[] = [];
  const cancelled: string[] = [];
  let n = 0;
  const png = encodePng(2, 2, new Uint8Array(16).fill(200)).toString('base64');
  const s = createServer(async (req, res) => {
    const url = req.url ?? '';
    if (req.method === 'GET' && url === '/sdcpp/v1/capabilities') return json(res, 200, { generation_model_selection: true, ...(opts.loras ? { loras: opts.loras } : {}) });
    if (req.method === 'GET' && url === '/sdcpp/v1/model-files') return json(res, 200, { files, errors: [] });
    const gen = url.match(/^\/sdcpp\/v1\/(img_gen|vid_gen)$/);
    if (req.method === 'POST' && gen) {
      const b = await body(req);
      received.push(b);
      if (!b.model?.recipe) return json(res, 400, { error: 'bad', code: 'invalid_model_config' });
      const id = `job_${++n}`;
      jobs.set(id, { status: 'queued', polls: 0, prompt: b.prompt, kind: gen[1] });
      return json(res, 202, { id, kind: gen[1], status: 'queued', created: Date.now(), poll_url: `/sdcpp/v1/jobs/${id}` });
    }
    const cancel = url.match(/^\/sdcpp\/v1\/jobs\/([^/]+)\/cancel$/);
    if (req.method === 'POST' && cancel) {
      const j = jobs.get(cancel[1]);
      if (j) j.status = 'cancelled';
      cancelled.push(cancel[1]);
      return json(res, 200, { id: cancel[1], status: 'cancelled' });
    }
    const poll = url.match(/^\/sdcpp\/v1\/jobs\/([^/]+)$/);
    if (req.method === 'GET' && poll) {
      const j = jobs.get(poll[1]);
      if (!j) return json(res, 404, { error: 'unknown job' });
      j.polls++;
      const base = { id: poll[1], kind: j.kind, created: 1, started: 2, completed: null, queue_position: 0, preview: null };
      if (j.status === 'cancelled') return json(res, 200, { ...base, status: 'cancelled', result: null, error: null });
      if (j.prompt === 'slow') return json(res, 200, { ...base, status: 'generating', progress: { stage: 'sampling', completed: 1, total: 20, elapsed_ms: 10 } });
      if (j.polls < 3) return json(res, 200, { ...base, status: 'generating', progress: { stage: 'sampling', completed: j.polls, total: 3, elapsed_ms: 5 * j.polls } });
      if (j.prompt === 'fail') return json(res, 200, { ...base, status: 'failed', result: null, error: { code: 'generation_failed', message: 'CUDA error: out of memory' } });
      if (j.kind === 'vid_gen') return json(res, 200, { ...base, status: 'completed', completed: 3000, result: { b64_json: Buffer.from('WEBMDATA').toString('base64'), mime_type: 'video/webm', output_format: 'webm', fps: 16, frame_count: 33 } });
      return json(res, 200, { ...base, status: 'completed', completed: 3000, result: { output_format: 'png', images: [{ index: 0, b64_json: png }] } });
    }
    json(res, 404, { error: 'not found' });
  });
  const url = await listen(s);
  return { url, received, cancelled, close: () => new Promise<void>((r) => s.close(() => r())) };
}

/** Mimics llama-server in router mode. */
export async function fakeLlamaServer() {
  const loads: string[] = [];
  const unloads: string[] = [];
  const state = { aborted: false, reloads: 0 };
  const s = createServer(async (req, res) => {
    const url = req.url ?? '';
    if (req.method === 'GET' && url === '/health') return json(res, 200, { status: 'ok' });
    if (req.method === 'GET' && url.startsWith('/models')) {
      if (url.includes('reload=1')) state.reloads++;
      return json(res, 200, { data: loads.map((id) => ({ id, status: { value: 'loaded' } })) });
    }
    if (req.method === 'POST' && url === '/models/load') {
      loads.push((await body(req)).model);
      return json(res, 200, { success: true });
    }
    if (req.method === 'POST' && url === '/models/unload') {
      unloads.push((await body(req)).model);
      return json(res, 200, { success: true });
    }
    if (req.method === 'POST' && url === '/v1/chat/completions') {
      const b = await body(req);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const slow = JSON.stringify(b.messages).includes('slow');
      res.on('close', () => {
        if (!res.writableEnded) state.aborted = true;
      });
      const parts = slow ? Array.from({ length: 200 }, () => 'x') : ['Hel', 'lo', '!'];
      for (const p of parts) {
        if (res.destroyed) return;
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`);
        await new Promise((r) => setTimeout(r, slow ? 30 : 5));
      }
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 3 }, timings: { predicted_per_second: 42.5 } })}\n\n`);
      res.write('data: [DONE]\n\n');
      return res.end();
    }
    json(res, 404, { error: 'not found' });
  });
  const url = await listen(s);
  return { url, loads, unloads, state, close: () => new Promise<void>((r) => { s.closeAllConnections(); s.close(() => r()); }) };
}
