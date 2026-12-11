import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, statSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ModelManifest } from '@graymatterlabs/core';
import type { Db } from '../db.ts';
import type { EventBus } from '../events.ts';
import { destPath } from '../library/scan.ts';

export interface DownloadState {
  id: string;
  modelId: string;
  variantId: string;
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  received: number;
  total: number;
  file: string | null;
  error: string | null;
}

async function sha256(file: string): Promise<string> {
  const h = createHash('sha256');
  await pipeline(createReadStream(file), h);
  return h.digest('hex');
}

/**
 * Resumable, verified downloads straight from the model's source repo (GML never hosts weights).
 * Gated repos use the user's own Hugging Face token, sent only to huggingface.co: fetch drops Authorization when a
 * redirect changes origin (the CDN), so keep redirect: 'follow' (test/download-redirect.test.ts).
 */
export class Downloader {
  private states = new Map<string, DownloadState>();
  private controllers = new Map<string, AbortController>();
  private tail: Promise<void> = Promise.resolve();

  constructor(private o: { home: string; modelsDir?: () => string; db: Db; bus: EventBus; catalog: () => ModelManifest[]; onDone: () => Promise<void>; fetchImpl?: typeof fetch }) {}

  list(): DownloadState[] {
    return [...this.states.values()];
  }

  start(modelId: string, variantId: string): DownloadState {
    const m = this.o.catalog().find((x) => x.id === modelId);
    const v = m?.variants.find((x) => x.id === variantId);
    if (!m || !v) throw new Error('Unknown model or variant.');
    if (m.status === 'roadmap') throw new Error(`${m.name} arrives in ${m.roadmap_release ?? 'a later version'}.`);
    const existing = [...this.states.values()].find((s) => s.modelId === modelId && s.variantId === variantId && (s.status === 'queued' || s.status === 'running'));
    if (existing) return existing;
    const files = [...m.common_files, ...v.files];
    const s: DownloadState = { id: randomUUID(), modelId, variantId, status: 'queued', received: 0, total: files.reduce((a, f) => a + f.bytes, 0), file: null, error: null };
    this.states.set(s.id, s);
    const ac = new AbortController();
    this.controllers.set(s.id, ac);
    this.tail = this.tail.then(() => this.run(s, m, files, ac.signal));
    return s;
  }

  cancel(id: string): boolean {
    const c = this.controllers.get(id);
    if (!c) return false;
    c.abort();
    return true;
  }

  private emit(s: DownloadState, type: 'download.progress' | 'download.done' | 'download.failed') {
    this.o.bus.emit(type, { ...s });
  }

  private async run(s: DownloadState, m: ModelManifest, files: ModelManifest['common_files'], signal: AbortSignal) {
    if (signal.aborted) {
      s.status = 'cancelled';
      return this.emit(s, 'download.failed');
    }
    s.status = 'running';
    // Captured once: a folder change in Settings applies to the next download, never to one in flight.
    const modelsRoot = this.o.modelsDir?.() ?? join(this.o.home, 'models');
    const token = this.o.db.getSetting<string | null>('hfToken', null);
    const f0 = this.o.fetchImpl ?? fetch;
    let doneBytes = 0;
    try {
      for (const f of files) {
        const dest = destPath(modelsRoot, f.dest, f.path);
        s.file = dest;
        if (existsSync(dest) && statSync(dest).size === f.bytes) {
          doneBytes += f.bytes;
          s.received = doneBytes;
          this.emit(s, 'download.progress');
          continue;
        }
        mkdirSync(dirname(dest), { recursive: true });
        const part = `${dest}.part`;
        let have = existsSync(part) ? statSync(part).size : 0;
        // A .part that is already whole only needs checking: no request.
        if (have === f.bytes) {
          if (!f.sha256 || (await sha256(part)) === f.sha256) {
            renameSync(part, dest);
            doneBytes += f.bytes;
            continue;
          }
          rmSync(part, { force: true });
          have = 0;
        } else if (have > f.bytes) {
          rmSync(part, { force: true });
          have = 0;
        }
        const url = `https://huggingface.co/${f.repo}/resolve/${f.revision ?? 'main'}/${f.path.split('/').map(encodeURIComponent).join('/')}`;
        const get = (from: number) => {
          const headers: Record<string, string> = {};
          if (from > 0) headers.range = `bytes=${from}-`;
          if (token && m.gated) headers.authorization = `Bearer ${token}`;
          return f0(url, { headers, signal, redirect: 'follow' });
        };
        let r = await get(have);
        // 416: the server will not serve that range (the .part does not match the file). Start over once.
        if (r.status === 416) {
          rmSync(part, { force: true });
          have = 0;
          r = await get(0);
        }
        if (r.status === 401 || r.status === 403) throw new Error(m.gated ? `${m.name} is gated. Accept its terms on Hugging Face and add your token in Settings.` : `Download refused (${r.status}).`);
        if (!r.ok || !r.body) throw new Error(`Download failed (${r.status}) for ${f.path}.`);
        const resumed = r.status === 206;
        let got = resumed ? have : 0;
        const src = Readable.fromWeb(r.body as never);
        let last = 0;
        src.on('data', (c: Buffer) => {
          got += c.length;
          s.received = doneBytes + got;
          if (Date.now() - last > 250) {
            last = Date.now();
            this.emit(s, 'download.progress');
          }
        });
        await pipeline(src, createWriteStream(part, { flags: resumed ? 'a' : 'w' }), { signal });
        if (f.sha256 && (await sha256(part)) !== f.sha256) {
          rmSync(part, { force: true });
          throw new Error(`Checksum mismatch for ${f.path}. The file was removed; try again.`);
        }
        renameSync(part, dest);
        doneBytes += f.bytes;
      }
      s.status = 'done';
      s.received = s.total;
      await this.o.onDone();
      this.emit(s, 'download.done');
    } catch (e) {
      s.status = signal.aborted ? 'cancelled' : 'failed';
      s.error = signal.aborted ? null : (e as Error).message;
      this.emit(s, 'download.failed');
    } finally {
      this.controllers.delete(s.id);
    }
  }
}
