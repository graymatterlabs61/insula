import { simulatedMachine } from '../../../packages/core/test/machines.ts';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildApp } from '../src/app.ts';
import { SdAdapter } from '../src/engines/sd.ts';
import type { GenRequest } from '../src/engines/types.ts';
import { fakeSdServer } from './fakes.ts';

const home = mkdtempSync(join(tmpdir(), 'insula-v02-'));
const PORT = 7475;
const host = `localhost:${PORT}`;
let app: Awaited<ReturnType<typeof buildApp>>;
let cookie = '';
const H = () => ({ host, cookie, origin: `http://${host}` });

/** First bytes of a safetensors LoRA: u64 LE header length, JSON header, then a few weight bytes. */
function lora(meta: Record<string, string>, tensors = ['lora_unet_x.lora_down.weight'], pad = 2048): Buffer {
  const obj: Record<string, unknown> = { __metadata__: meta };
  for (const t of tensors) obj[t] = { dtype: 'F16', shape: [4, 4], data_offsets: [0, 32] };
  const json = Buffer.from(JSON.stringify(obj));
  const len = Buffer.alloc(8);
  len.writeBigUInt64LE(BigInt(json.length));
  return Buffer.concat([len, json, Buffer.alloc(pad)]);
}

beforeAll(async () => {
  mkdirSync(join(home, 'models', 'loras', 'styles'), { recursive: true });
  writeFileSync(join(home, 'models', 'loras', 'styles', 'ink wash.safetensors'), lora({ ss_base_model_version: 'sdxl_base_v1-0', ss_tag_frequency: JSON.stringify({ a: { inkwash: 9, mountains: 2 } }) }));
  writeFileSync(join(home, 'models', 'loras', 'old15.safetensors'), lora({ ss_base_model_version: 'sd_v1' }));
  writeFileSync(join(home, 'models', 'loras', 'mystery.safetensors'), lora({}, ['weird.weight']));
  app = await buildApp({ home, port: PORT, probe: false, webDist: null as never, context: { hardware: simulatedMachine('desk-3090-24gb').profile } });
  cookie = String((await app.inject({ method: 'GET', url: '/', headers: { host } })).headers['set-cookie']).split(';')[0];
  await app.ctx.library.scan();
});
afterAll(async () => {
  await app.close();
  rmSync(home, { recursive: true, force: true });
});

const job = (p: Record<string, unknown>) => app.inject({ method: 'POST', url: '/api/jobs', headers: H(), payload: { mode: 'generate', prompt: 'a mountain', width: 64, height: 64, steps: 2, ...p } });

describe('LoRA', () => {
  it('lists LoRAs with arch and triggers', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/loras', headers: H() });
    expect(r.statusCode).toBe(200);
    const ls = r.json().loras as Array<{ name: string; arch: string | null; triggers: string[]; sizeBytes: number; path: string }>;
    const ink = ls.find((l) => l.name === 'ink wash')!;
    expect(ink.arch).toBe('sdxl');
    expect(ink.triggers[0]).toBe('inkwash');
    expect(ink.sizeBytes).toBeGreaterThan(2048);
    expect(ls.find((l) => l.name === 'mystery')!.arch).toBeNull();
  });

  it('refuses a LoRA the library did not find', async () => {
    for (const path of [join(home, 'models', 'loras', 'nope.safetensors'), '../../etc/passwd', join(home, 'models', 'loras', 'styles', '..', '..', '..', 'insula.db')]) {
      const r = await job({ modelId: 'sdxl-base-1.0', loras: [{ path, weight: 0.8 }] });
      expect(r.statusCode, path).toBe(400);
      expect(r.json().error).toMatch(/LoRA/);
    }
  });

  it('refuses a LoRA built for another architecture, allows unknown ones', async () => {
    const ls = (await app.inject({ method: 'GET', url: '/api/loras', headers: H() })).json().loras as Array<{ name: string; path: string }>;
    const p = (n: string) => ls.find((l) => l.name === n)!.path;
    const bad = await job({ modelId: 'sdxl-base-1.0', loras: [{ path: p('old15'), weight: 0.8 }] });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toMatch(/SD 1\.5/);
    const ok = await job({ modelId: 'sdxl-base-1.0', loras: [{ path: p('ink wash'), weight: 0.8 }, { path: p('mystery'), weight: 0.5 }] });
    // Past the LoRA check; the model just isn't downloaded here.
    expect(ok.json().code).toBe('not_installed');
  });
});

describe('SdAdapter LoRA mapping', () => {
  const req = (o: Partial<GenRequest> = {}): GenRequest => ({
    kind: 'img', manifestId: 'sdxl', variantId: 'fp16', recipe: 'sdxl', prompt: 'x', width: 64, height: 64, steps: 2, cfg: 5, seed: 1,
    files: { model: '/m/checkpoints/sdxl.safetensors' }, ...o,
  });
  it("sends the engine's own LoRA path from capabilities", async () => {
    const f = await fakeSdServer([{ id: 'ck', name: 'sdxl.safetensors', category: 'checkpoints', root: '/m', relative_path: 'checkpoints/sdxl.safetensors' }], {
      loras: [
        { name: 'ink wash', path: '@r1/styles/ink wash.safetensors', display_path: 'styles/ink wash.safetensors' },
        { name: 'ink wash', path: '@r2/ink wash.safetensors', display_path: 'ink wash.safetensors' },
      ],
    });
    const sd = new SdAdapter({ url: f.url, pollMs: 5 });
    await sd.generate(req({ loras: [{ path: '/home/n/Insula/models/loras/styles/ink wash.safetensors', weight: 0.7 }] }), () => {}, new AbortController().signal);
    expect(f.received[0].lora).toEqual([{ path: '@r1/styles/ink wash.safetensors', multiplier: 0.7 }]);
    const err = await sd.generate(req({ loras: [{ path: '/x/loras/missing.safetensors', weight: 1 }] }), () => {}, new AbortController().signal).catch((e) => e);
    expect(String(err.message)).toMatch(/cannot see the LoRA/);
    await f.close();
  });

  it('uses the one engine entry with the same file name when the engine merged two folders that hold the same LoRA', async () => {
    // ComfyUI Desktop: shared models/loras and the install's models/loras both hold krea2_darkbrush; the engine lists it once.
    const shown = 'E:/Comfy-Desktop/ComfyUI-Installs/ComfyUI/ComfyUI/models/loras/krea2_darkbrush.safetensors';
    const f = await fakeSdServer([{ id: 'ck', name: 'sdxl.safetensors', category: 'checkpoints', root: '/m', relative_path: 'checkpoints/sdxl.safetensors' }], {
      loras: [{ name: 'krea2_darkbrush', path: '@2ed7/krea2_darkbrush.safetensors', display_path: shown }],
    });
    const sd = new SdAdapter({ url: f.url, pollMs: 5 });
    await sd.generate(req({ loras: [{ path: 'E:\\Comfy-Desktop\\ComfyUI-Shared\\models\\loras\\krea2_darkbrush.safetensors', weight: 1 }] }), () => {}, new AbortController().signal);
    expect(f.received[0].lora).toEqual([{ path: '@2ed7/krea2_darkbrush.safetensors', multiplier: 1 }]);
    await f.close();
  });

  it('picks the right copy when the engine lists both folders by full path', async () => {
    const f = await fakeSdServer([{ id: 'ck', name: 'sdxl.safetensors', category: 'checkpoints', root: '/m', relative_path: 'checkpoints/sdxl.safetensors' }], {
      loras: [
        { name: 'krea2_darkbrush', path: '@a/krea2_darkbrush.safetensors', display_path: 'E:/Comfy-Desktop/ComfyUI-Installs/ComfyUI/ComfyUI/models/loras/krea2_darkbrush.safetensors' },
        { name: 'krea2_darkbrush', path: '@b/krea2_darkbrush.safetensors', display_path: 'E:/Comfy-Desktop/ComfyUI-Shared/models/loras/krea2_darkbrush.safetensors' },
      ],
    });
    const sd = new SdAdapter({ url: f.url, pollMs: 5 });
    await sd.generate(req({ loras: [{ path: 'E:\\Comfy-Desktop\\ComfyUI-Shared\\models\\loras\\krea2_darkbrush.safetensors', weight: 1 }] }), () => {}, new AbortController().signal);
    expect(f.received[0].lora).toEqual([{ path: '@b/krea2_darkbrush.safetensors', multiplier: 1 }]);
    await f.close();
  });
});

import { encodePng, decodePng } from '../src/outputs/png.ts';
import { deflateSync } from 'node:zlib';

const b64png = (w: number, h: number, fill: (i: number) => number[] = () => [120, 120, 120, 255]) => {
  const px = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) px.set(fill(i), i * 4);
  return encodePng(w, h, px).toString('base64');
};

describe('PNG decode', () => {
  it('decodes what encodePng wrote', () => {
    const px = new Uint8Array(3 * 2 * 4).map((_, i) => (i * 37) % 256);
    const d = decodePng(encodePng(3, 2, px));
    expect([d.width, d.height]).toEqual([3, 2]);
    expect([...d.rgba]).toEqual([...px]);
  });
  it('rejects interlaced and 16-bit PNGs', () => {
    const png = encodePng(2, 2, new Uint8Array(16));
    const inter = Buffer.from(png);
    inter[8 + 8 + 12] = 1;
    expect(() => decodePng(inter)).toThrow(/interlaced/i);
    const deep = Buffer.from(png);
    deep[8 + 8 + 8] = 16;
    expect(() => decodePng(deep)).toThrow(/8-bit/);
    expect(() => decodePng(Buffer.from('nope'))).toThrow(/PNG/);
    void deflateSync;
  });
});

describe('inpaint and uncrop', () => {
  const init = b64png(64, 64);
  const mask = b64png(64, 64, (i) => (i % 64 < 32 ? [255, 255, 255, 255] : [0, 0, 0, 0]));
  const jobOf = async (p: Record<string, unknown>) => job({ modelId: 'z-image-turbo', initImage: init, ...p });

  it('inpaint needs a PNG mask the size of the image', async () => {
    expect((await jobOf({ mode: 'inpaint' })).statusCode).toBe(400);
    expect((await jobOf({ mode: 'inpaint', mask: b64png(32, 32, () => [255, 255, 255, 255]) })).json().error).toMatch(/same size/);
    expect((await jobOf({ mode: 'inpaint', mask: Buffer.from('not a png').toString('base64') })).statusCode).toBe(400);
  });
  it('inpaint refuses an image over 4096 px before decoding it', async () => {
    const big = Buffer.from(encodePng(1, 1, new Uint8Array(4)));
    big.writeUInt32BE(5000, 16);
    const m = Buffer.from(encodePng(1, 1, new Uint8Array(4).fill(255)));
    m.writeUInt32BE(5000, 16);
    const r = await job({ modelId: 'z-image-turbo', mode: 'inpaint', initImage: big.toString('base64'), mask: m.toString('base64') });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toMatch(/4096/);
  });
  it('refuses an empty mask', async () => {
    const r = await jobOf({ mode: 'inpaint', mask: b64png(64, 64, () => [0, 0, 0, 255]) });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toMatch(/Paint over/);
  });
  it('uncrop refuses a canvas over 4096 px', async () => {
    const big = Buffer.from(encodePng(1, 1, new Uint8Array(4)));
    big.writeUInt32BE(4000, 16);
    const r = await job({ modelId: 'z-image-turbo', mode: 'uncrop', initImage: big.toString('base64'), uncrop: { left: 512, right: 0, top: 0, bottom: 0 } });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toMatch(/4096/);
    expect((await jobOf({ mode: 'uncrop', uncrop: { left: 0, right: 0, top: 0, bottom: 0 } })).statusCode).toBe(400);
  });
  it('refuses inpaint on an edit-only model', async () => {
    const r = await job({ modelId: 'qwen-image-edit-2509', mode: 'inpaint', initImage: init, mask });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toMatch(/cannot inpaint or uncrop/);
  });
  it('sends a 1-channel mask_image', async () => {
    const f = await fakeSdServer([{ id: 'ck', name: 'sdxl.safetensors', category: 'checkpoints', root: '/m', relative_path: 'checkpoints/sdxl.safetensors' }]);
    const sd = new SdAdapter({ url: f.url, pollMs: 5 });
    const gray = encodePng(2, 2, new Uint8Array(16).fill(255), 1);
    await sd.generate({ kind: 'img', manifestId: 'sdxl', variantId: 'fp16', recipe: 'sdxl', prompt: 'x', width: 2, height: 2, steps: 1, cfg: 1, seed: 1, files: { model: '/m/checkpoints/sdxl.safetensors' }, initImage: encodePng(2, 2, new Uint8Array(16)), maskImage: gray }, () => {}, new AbortController().signal);
    const sent = Buffer.from(f.received[0].mask_image, 'base64');
    expect(sent[8 + 8 + 9]).toBe(0);
    await f.close();
  });
});
