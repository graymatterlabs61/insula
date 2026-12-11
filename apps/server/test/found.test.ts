import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadCatalog } from '../src/catalog.ts';
import { openDb, type Db } from '../src/db.ts';
import { EventBus } from '../src/events.ts';
import { Library } from '../src/library/service.ts';
import type { FoundFolder } from '../src/library/sources.ts';
import { ggufBytes } from './gguf-fixture.ts';

const tmp = mkdtempSync(join(tmpdir(), 'insula-found-'));
const home = join(tmp, 'insula');
const comfy = join(tmp, 'ComfyUI', 'models');
const ollama = join(tmp, 'ollama');
const lmstudio = join(tmp, 'lmstudio', 'models');

function safetensors(path: string, tensors: Record<string, number[]>, meta: Record<string, string> = {}, size = 0) {
  const obj: Record<string, unknown> = { __metadata__: meta };
  for (const [k, shape] of Object.entries(tensors)) obj[k] = { dtype: 'F16', shape, data_offsets: [0, 2] };
  const json = new TextEncoder().encode(JSON.stringify(obj));
  const buf = new Uint8Array(8 + json.length + 2);
  new DataView(buf.buffer).setBigUint64(0, BigInt(json.length), true);
  buf.set(json, 8);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, buf);
  if (size) truncateSync(path, size);
}

const chat = ggufBytes({
  meta: {
    'general.architecture': 'llama', 'general.name': 'Tiny Llama', 'general.size_label': '1B', 'general.file_type': { u32: 15 },
    'llama.block_count': { u32: 16 }, 'llama.context_length': { u32: 8192 }, 'llama.embedding_length': { u32: 2048 },
    'llama.attention.head_count': { u32: 32 }, 'llama.attention.head_count_kv': { u32: 8 }, 'tokenizer.ggml.model': 'gpt2', 'tokenizer.chat_template': 'x',
  },
  tensors: [],
});

let db: Db;
let hidden: string[] = [];
let enabled = true;
const found: FoundFolder[] = [
  { app: 'ComfyUI', path: comfy, kind: 'folder', via: 'default folder' },
  { app: 'Ollama', path: ollama, kind: 'ollama', llmOnly: true, via: 'default folder' },
  { app: 'LM Studio', path: lmstudio, kind: 'folder', category: 'llm', only: ['gguf'], llmOnly: true, via: 'default folder' },
];
let lib: Library;

beforeAll(async () => {
  mkdirSync(join(home, 'models'), { recursive: true });
  safetensors(join(comfy, 'checkpoints', 'myXL.safetensors'), {
    'model.diffusion_model.input_blocks.0.0.weight': [320, 4, 3, 3], 'model.diffusion_model.label_emb.0.0.weight': [1280, 2816],
    'conditioner.embedders.0.transformer.x': [1], 'conditioner.embedders.1.model.x': [1], 'first_stage_model.decoder.x': [1],
  }, {}, 200_000_000);
  safetensors(join(comfy, 'loras', 'style.safetensors'), { 'lora_unet_input_blocks_1.lora_down.weight': [4, 4] }, { ss_base_model_version: 'sdxl_base_v1-0' });
  mkdirSync(join(ollama, 'blobs'), { recursive: true });
  writeFileSync(join(ollama, 'blobs', `sha256-${'a'.repeat(64)}`), chat);
  mkdirSync(join(ollama, 'manifests', 'registry.ollama.ai', 'library', 'tiny'), { recursive: true });
  writeFileSync(join(ollama, 'manifests', 'registry.ollama.ai', 'library', 'tiny', '1b'), JSON.stringify({ layers: [{ mediaType: 'application/vnd.ollama.image.model', digest: `sha256:${'a'.repeat(64)}` }] }));
  mkdirSync(join(lmstudio, 'pub', 'repo'), { recursive: true });
  writeFileSync(join(lmstudio, 'pub', 'repo', 'Tiny-Q4_K_M.gguf'), chat);
  writeFileSync(join(lmstudio, 'pub', 'repo', 'weights.safetensors'), 'not for llama.cpp');

  db = openDb(join(home, 'insula.db'));
  const { manifests } = await loadCatalog(join(import.meta.dirname, '..', '..', '..', 'catalog'));
  lib = new Library({ home, db, bus: new EventBus(), catalog: () => manifests, findApps: () => found, others: () => ({ enabled, hidden }) });
  await lib.scan();
});
afterAll(async () => {
  await lib.close();
  db.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe('models found in other apps', () => {
  it('turns their files into models and LoRAs, labeled with the app', () => {
    const names = lib.localModels().map((m) => [m.manifest.name, m.local.app]).sort();
    expect(names).toEqual([['Tiny Llama', 'LM Studio'], ['myXL', 'ComfyUI'], ['tiny:1b', 'Ollama']]);
    expect(lib.loras().map((l) => [l.name, l.app])).toEqual([['style', 'ComfyUI']]);
    const xl = lib.localModels().find((m) => m.manifest.name === 'myXL')!;
    expect(lib.variant(xl.manifest.id, 'local')?.complete).toBe(true);
    expect(lib.installed(xl.manifest.id)).toEqual({ local: true });
  });

  it('gives the image engine only folders that can hold image models', () => {
    expect(lib.sdDirs()).toEqual([join(home, 'models'), comfy]);
  });

  it('gives the image engine the parent of a category folder too, since it only looks inside checkpoints/, vae/...', async () => {
    const shared = join(tmp, 'Shared', 'models');
    mkdirSync(join(shared, 'checkpoints'), { recursive: true });
    found.push({ app: 'ComfyUI', path: join(shared, 'checkpoints'), kind: 'folder', category: 'checkpoints', via: 'shared_model_paths.yaml' });
    await lib.scan();
    expect(lib.sdDirs()).toEqual([join(home, 'models'), comfy, join(shared, 'checkpoints'), shared]);
    found.pop();
    await lib.scan();
  });

  it('skips formats an app folder cannot use', () => {
    expect(lib.files().some((f) => f.name === 'weights.safetensors')).toBe(false);
  });

  it('sums up each app with its folders and counts', () => {
    expect(lib.summary().found).toEqual([
      { app: 'ComfyUI', enabled: true, folders: [{ path: comfy, via: 'default folder' }], models: 1, loras: 1 },
      { app: 'Ollama', enabled: true, folders: [{ path: ollama, via: 'default folder' }], models: 1, loras: 0 },
      { app: 'LM Studio', enabled: true, folders: [{ path: lmstudio, via: 'default folder' }], models: 1, loras: 0 },
    ]);
  });

  it('stops using an app the user turned off, but still lists it', async () => {
    hidden = ['ComfyUI'];
    await lib.scan();
    expect(lib.localModels().map((m) => m.local.app).sort()).toEqual(['LM Studio', 'Ollama']);
    expect(lib.loras()).toEqual([]);
    expect(lib.sdDirs()).toEqual([join(home, 'models')]);
    expect(lib.summary().found[0]).toMatchObject({ app: 'ComfyUI', enabled: false, models: 0, loras: 0 });
    hidden = [];
  });

  it('looks at no other app when the user turns the whole feature off', async () => {
    enabled = false;
    await lib.scan();
    expect(lib.localModels()).toEqual([]);
    expect(lib.summary().found).toEqual([]);
    enabled = true;
    await lib.scan();
    expect(lib.localModels()).toHaveLength(3);
  });
});
