import { describe, it, expect, afterAll } from 'vitest';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { ManifestSchema } from '@graymatterlabs/core';
import { openDb } from '../src/db.ts';
import { EventBus } from '../src/events.ts';
import { Downloader } from '../src/downloads/download.ts';

const home = mkdtempSync(join(tmpdir(), 'insula-redirect-'));
const db = openDb(join(home, 'd.db'));
const servers: Server[] = [];
afterAll(() => {
  servers.forEach((s) => s.close());
  db.close();
  rmSync(home, { recursive: true, force: true });
});
const listen = async (handler: (req: IncomingMessage, res: import('node:http').ServerResponse) => void, host?: string) => {
  const s = createServer(handler);
  servers.push(s);
  await new Promise<void>((r) => (host ? s.listen(0, host, r) : s.listen(0, r)));
  return (s.address() as { port: number }).port;
};

describe('Hugging Face token and redirects', () => {
  it('sends the token to Hugging Face but not to the host it redirects to', async () => {
    const body = Buffer.from('weights'.repeat(100));
    const seen: Record<'hf' | 'cdn', string | undefined> = { hf: undefined, cdn: 'not called' };
    // B: another origin (localhost, not 127.0.0.1), like the CDN Hugging Face redirects file downloads to.
    const cdn = await listen((req, res) => {
      seen.cdn = req.headers.authorization;
      res.end(body);
    });
    // A: stands in for huggingface.co and answers with a redirect to B.
    const hf = await listen((req, res) => {
      seen.hf = req.headers.authorization;
      res.writeHead(302, { location: `http://localhost:${cdn}/blob` }).end();
    }, '127.0.0.1');
    // Real fetch, so real redirect handling; only the hardcoded host is pointed at A.
    const fetchImpl = ((u: string, init?: RequestInit) => fetch(u.replace('https://huggingface.co', `http://127.0.0.1:${hf}`), init)) as typeof fetch;

    const base = ManifestSchema.parse(parse(readFileSync(new URL('../../../catalog/realesrgan-x4plus.yaml', import.meta.url), 'utf8')));
    const m = ManifestSchema.parse({
      ...base, id: 'gated', name: 'Gated', gated: true, common_files: [],
      variants: [{ ...base.variants[0], id: 'fp16', files: [{ ...base.variants[0].files[0], repo: 'o/r', path: 'w.safetensors', bytes: body.length, sha256: createHash('sha256').update(body).digest('hex'), dest: 'upscale_models' }] }],
    });
    db.setSetting('hfToken', 'hf_secret');
    const dl = new Downloader({ home, db, bus: new EventBus(), catalog: () => [m], onDone: async () => {}, fetchImpl });
    dl.start('gated', 'fp16');
    for (let i = 0; i < 300 && dl.list().some((d) => d.status === 'queued' || d.status === 'running'); i++) await new Promise((r) => setTimeout(r, 10));

    expect(dl.list()[0]).toMatchObject({ status: 'done', error: null });
    expect(seen.hf).toBe('Bearer hf_secret');
    expect(seen.cdn).toBeUndefined();
  });
});
