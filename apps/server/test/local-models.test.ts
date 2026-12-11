import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { ManifestSchema, type ModelManifest, type SafetensorsHeader } from '@graymatterlabs/core';
import { loadCatalog } from '../src/catalog.ts';
import { loadRecipes } from '../src/engines/recipes.ts';
import type { GgufFile } from '../src/library/gguf.ts';
import { buildLocalModels, companionStem, engineFiles, launchPath, paramsFromLabel, splitPart, type HeaderReader } from '../src/library/local-models.ts';
import type { LocalFile } from '../src/library/scan.ts';

const recipes = loadRecipes(join(import.meta.dirname, '..', '..', '..', 'catalog'));
let catalog: ModelManifest[] = [];
beforeAll(async () => {
  catalog = (await loadCatalog(join(import.meta.dirname, '..', '..', '..', 'catalog'))).manifests;
});

const GB = 1e9;
const COMFY = '/home/nil/ComfyUI/models';
const LMS = '/home/nil/.lmstudio/models';
const OLLAMA = '/home/nil/.ollama/models';

function file(root: string, rel: string, o: Partial<LocalFile> = {}): LocalFile {
  const name = rel.split('/').pop()!;
  return { root, path: `${root}/${rel}`, rel, name, size: 4 * GB, mtimeMs: 1, category: 'checkpoints', format: name.endsWith('.gguf') ? 'gguf' : 'safetensors', ...o };
}

const chatGguf = (o: Record<string, unknown> = {}): GgufFile => ({
  version: 3,
  meta: {
    'general.architecture': 'qwen3', 'general.name': 'Qwen3 8B', 'general.size_label': '8B', 'general.file_type': 15,
    'qwen3.block_count': 36, 'qwen3.context_length': 40960, 'qwen3.embedding_length': 4096, 'qwen3.attention.head_count': 32,
    'qwen3.attention.head_count_kv': 8, 'tokenizer.ggml.model': 'gpt2', 'tokenizer.chat_template': '{{x}}', ...o,
  } as GgufFile['meta'],
  arrays: {},
  tensors: [],
});

function reader(o: { gguf?: Record<string, GgufFile | null>; st?: Record<string, { name: string; shape?: number[] | undefined }[]>; sizes?: Record<string, number> }): HeaderReader {
  return {
    gguf: async (p) => o.gguf?.[p] ?? null,
    safetensors: async (p) => {
      const t = o.st?.[p];
      if (!t) return null;
      return { metadata: {}, tensors: t.map((x) => x.name), shapes: Object.fromEntries(t.filter((x) => x.shape).map((x) => [x.name, x.shape!])) } satisfies SafetensorsHeader;
    },
    size: async (p) => o.sizes?.[p] ?? 1,
  };
}

const SDXL = [
  { name: 'model.diffusion_model.input_blocks.0.0.weight', shape: [320, 4, 3, 3] }, { name: 'model.diffusion_model.label_emb.0.0.weight' },
  { name: 'conditioner.embedders.0.transformer.x' }, { name: 'conditioner.embedders.1.model.x' }, { name: 'first_stage_model.decoder.x' },
];
const FLUX_DEV = [{ name: 'double_blocks.0.img_attn.qkv.weight' }, { name: 'img_in.weight', shape: [3072, 64] }, { name: 'guidance_in.in_layer.weight' }];

const sdRoots = new Set([COMFY]);

describe('buildLocalModels: chat models', () => {
  it('turns an LM Studio GGUF and the vision projector next to it into one chat model', async () => {
    const m = file(LMS, 'lmstudio-community/Qwen3-8B-GGUF/Qwen3-8B-Q4_K_M.gguf', { category: 'llm', app: 'LM Studio', size: 5 * GB });
    const proj = file(LMS, 'lmstudio-community/Qwen3-8B-GGUF/mmproj-Qwen3-8B-F16.gguf', { category: 'llm', app: 'LM Studio', size: 0.6 * GB });
    const { models, notUsable } = await buildLocalModels({ files: [m, proj], used: new Set(), catalog, sdRoots, read: reader({ gguf: { [m.path]: chatGguf() } }) });
    expect(notUsable).toEqual([]);
    expect(models).toHaveLength(1);
    const x = models[0];
    expect(x.manifest).toMatchObject({
      name: 'Qwen3 8B', publisher: 'LM Studio', modality: 'llm', engine: 'llama', tasks: ['chat', 'vision'], params_b: 8, content: 'unknown',
      llm: { n_layers: 36, n_kv_heads: 8, head_dim: 128, ctx_max: 40960, ctx_default: 16384 },
    });
    expect(x.manifest.variants).toEqual([expect.objectContaining({ id: 'local', label: 'Q4_K_M' })]);
    expect(x.variant.files.map((f) => [f.role, f.local?.path])).toEqual([['model', m.path], ['mmproj', proj.path]]);
    expect(x.variant.complete).toBe(true);
    expect(x.local).toEqual({ app: 'LM Studio', path: m.path });
  });

  it('adds tools and thinking when the chat template supports them', async () => {
    const QWEN3 = "{%- if tools %}<|im_start|>system\n# Tools\n{{- tools | tojson }}{%- endif %}{%- if enable_thinking is defined and enable_thinking is false %}<think>\n\n</think>{%- endif %}";
    const m = file(LMS, 'q/Qwen3-8B-GGUF/Qwen3-8B-Q4_K_M.gguf', { category: 'llm', app: 'LM Studio', size: 5 * GB });
    const proj = file(LMS, 'q/Qwen3-8B-GGUF/mmproj-Qwen3-8B-F16.gguf', { category: 'llm', app: 'LM Studio', size: 0.6 * GB });
    const { models } = await buildLocalModels({ files: [m, proj], used: new Set(), catalog, sdRoots, read: reader({ gguf: { [m.path]: chatGguf({ 'tokenizer.chat_template': QWEN3 }) } }) });
    expect(models[0].manifest.tasks).toEqual(['chat', 'vision', 'tools', 'reasoning']);
    const plain = await buildLocalModels({ files: [m], used: new Set(), catalog, sdRoots, read: reader({ gguf: { [m.path]: chatGguf() } }) });
    expect(plain.models[0].manifest.tasks).toEqual(['chat']);
  });

  it('names Ollama models the way Ollama does and pairs their projector', async () => {
    const f = file(OLLAMA, 'manifests/qwen3:8b', { name: 'qwen3:8b', path: `${OLLAMA}/blobs/sha256-a`, category: 'llm', format: 'gguf', app: 'Ollama', mmproj: `${OLLAMA}/blobs/sha256-b` });
    const { models } = await buildLocalModels({ files: [f], used: new Set(), catalog, sdRoots, read: reader({ gguf: { [f.path]: chatGguf() }, sizes: { [`${OLLAMA}/blobs/sha256-b`]: 7 } }) });
    expect(models[0].manifest.name).toBe('qwen3:8b');
    expect(models[0].variant.files[1]).toMatchObject({ role: 'mmproj', bytes: 7, local: { path: `${OLLAMA}/blobs/sha256-b` } });
  });

  it('says when a chat model file has no chat template, and marks abliterated models Unfiltered', async () => {
    const f = file(LMS, 'x/Some-Model-abliterated-Q8_0.gguf', { category: 'llm', app: 'LM Studio' });
    const g = chatGguf({ 'general.name': undefined, 'general.size_label': undefined, 'tokenizer.chat_template': undefined, 'general.file_type': 7 });
    const { models } = await buildLocalModels({ files: [f], used: new Set(), catalog, sdRoots, read: reader({ gguf: { [f.path]: g } }) });
    expect(models[0].manifest.name).toBe('Some-Model-abliterated');
    expect(models[0].manifest.content).toBe('unfiltered');
    expect(models[0].manifest.description).toMatch(/no chat template/);
    expect(models[0].manifest.params_b).toBeCloseTo((4 * GB * 8) / 8.5 / 1e9, 1);
  });

  it('skips files the catalog already knows, and reports files it cannot read', async () => {
    const known = file(LMS, 'unsloth/Qwen3-8B-Q4_K_M.gguf', { category: 'llm' });
    const broken = file(LMS, 'broken.gguf', { category: 'llm', app: 'LM Studio' });
    const { models, notUsable } = await buildLocalModels({ files: [known, broken], used: new Set([known.path]), catalog, sdRoots, read: reader({ gguf: { [known.path]: chatGguf() } }) });
    expect(models).toEqual([]);
    expect(notUsable).toEqual([{ path: broken.path, name: 'broken.gguf', app: 'LM Studio', reason: 'Insula could not read this file. It may be damaged or still downloading.' }]);
  });

  it('lists an embedding GGUF in the Library with only the embedding task', async () => {
    const emb = file(LMS, 'nomic-ai/nomic-embed-text-v1.5-GGUF/nomic-embed-text-v1.5.f16.gguf', { category: 'llm', app: 'LM Studio', size: 0.27 * GB });
    const proj = file(LMS, 'nomic-ai/nomic-embed-text-v1.5-GGUF/mmproj-x-F16.gguf', { category: 'llm', app: 'LM Studio', size: 0.1 * GB });
    const g: GgufFile = { version: 3, meta: { 'general.architecture': 'nomic-bert', 'nomic-bert.pooling_type': 1, 'tokenizer.ggml.model': 'bert' }, arrays: {}, tensors: [] };
    const { models, notUsable } = await buildLocalModels({ files: [emb, proj], used: new Set(), catalog, sdRoots, read: reader({ gguf: { [emb.path]: g } }) });
    expect(notUsable).toEqual([]);
    expect(models).toHaveLength(1);
    expect(models[0].manifest).toMatchObject({
      modality: 'llm', engine: 'llama', tasks: ['embedding'], content: 'unknown',
      description: 'Found in LM Studio. Embedding model: it turns text into numbers for search and cannot chat.',
    });
    expect(models[0].variant.files.map((f) => f.role)).toEqual(['model']);
    expect(ManifestSchema.safeParse(models[0].manifest).success).toBe(true);
  });

  const SPLIT_DIR = 'unsloth/Qwen4-35B-A3B-GGUF';
  const part = (n: number, size: number) => file(LMS, `${SPLIT_DIR}/Qwen4-35B-A3B-UD-IQ3_XXS-0000${n}-of-00002.gguf`, { category: 'llm', app: 'LM Studio', size });
  const qwen4 = chatGguf({ 'general.name': 'Qwen4 35B A3B', 'general.size_label': undefined, 'general.file_type': 23 });

  it('turns the parts of a split GGUF into one chat model that launches from part 1', async () => {
    const p1 = part(1, 17 * GB);
    const p2 = part(2, 11.5 * GB);
    const { models, notUsable } = await buildLocalModels({ files: [p2, p1], used: new Set(), catalog, sdRoots, read: reader({ gguf: { [p1.path]: qwen4 } }) });
    expect(notUsable).toEqual([]);
    expect(models).toHaveLength(1);
    const files = models[0].variant.files;
    expect(files.map((f) => [f.role, f.name])).toEqual([['model', p1.name], ['model', p2.name]]);
    expect(launchPath(files.map((f) => f.local!.path))?.endsWith('-00001-of-00002.gguf')).toBe(true);
    expect(models[0].local.path).toBe(p1.path);
    expect(models[0].manifest.params_b).toBeCloseTo((28.5 * GB * 8) / 3.06 / 1e9, 1);
    expect(ManifestSchema.safeParse(models[0].manifest).success).toBe(true);
  });

  it('does not list a split model with a part missing, and says which part', async () => {
    const p1 = part(1, 17 * GB);
    const { models, notUsable } = await buildLocalModels({ files: [p1], used: new Set(), catalog, sdRoots, read: reader({ gguf: { [p1.path]: qwen4 } }) });
    expect(models).toEqual([]);
    expect(notUsable).toEqual([{ path: p1.path, name: p1.name, app: 'LM Studio', reason: 'Part 2 of 2 is missing. Finish the download or copy every part into the same folder.' }]);
  });

  it('gives a file the same model ID every time', async () => {
    const f = file(LMS, 'a/b.gguf', { category: 'llm' });
    const once = await buildLocalModels({ files: [f], used: new Set(), catalog, sdRoots, read: reader({ gguf: { [f.path]: chatGguf() } }) });
    const twice = await buildLocalModels({ files: [f], used: new Set(), catalog, sdRoots, read: reader({ gguf: { [f.path]: chatGguf() } }) });
    expect(once.models[0].manifest.id).toMatch(/^local-[a-f0-9]{10}$/);
    expect(twice.models[0].manifest.id).toBe(once.models[0].manifest.id);
  });
});

describe('buildLocalModels: image models', () => {
  it('turns an SDXL checkpoint into an image model, with the SDXL VAE when it is there', async () => {
    const ck = file(COMFY, 'checkpoints/ponyDiffusionV6XL.safetensors', { app: 'ComfyUI', size: 6.9 * GB });
    const vae = file(COMFY, 'vae/sdxl_vae.safetensors', { category: 'vae', size: 0.33 * GB });
    const { models } = await buildLocalModels({ files: [ck, vae], used: new Set([vae.path]), catalog, sdRoots, read: reader({ st: { [ck.path]: SDXL } }) });
    expect(models[0].manifest).toMatchObject({ name: 'ponyDiffusionV6XL', modality: 'image', engine: 'sd', arch: 'sdxl', tasks: ['t2i', 'i2i'], sd: { recipe: 'sdxl-checkpoint', defaults: { width: 1024, height: 1024 } } });
    expect(models[0].variant.files.map((f) => f.role)).toEqual(['model', 'vae']);
  });

  it('reports SD 2.x checkpoints as not supported', async () => {
    const ck = file(COMFY, 'checkpoints/v2-1_768.safetensors', { app: 'ComfyUI' });
    const st = [{ name: 'model.diffusion_model.input_blocks.0.0.weight', shape: [320, 4, 3, 3] }, { name: 'cond_stage_model.model.x' }, { name: 'first_stage_model.x' }];
    const { models, notUsable } = await buildLocalModels({ files: [ck], used: new Set(), catalog, sdRoots, read: reader({ st: { [ck.path]: st } }) });
    expect(models).toEqual([]);
    expect(notUsable[0].reason).toBe('Stable Diffusion 2 checkpoints are not supported yet.');
  });

  it('builds a FLUX dev model from a diffusion model plus the text encoders and VAE it finds, under other file names', async () => {
    const unet = file(COMFY, 'diffusion_models/flux1-dev-Q5_K_S.gguf', { category: 'diffusion_models', app: 'ComfyUI', size: 8 * GB });
    const t5 = file(COMFY, 'text_encoders/t5xxl_fp8_e4m3fn_scaled.safetensors', { category: 'text_encoders', size: 5 * GB });
    const clip = file(COMFY, 'clip/clip_l.safetensors', { category: 'text_encoders', size: 0.25 * GB });
    const ae = file(COMFY, 'vae/ae.safetensors', { category: 'vae', size: 0.33 * GB });
    const g: GgufFile = { version: 3, meta: { 'general.architecture': 'flux', 'general.file_type': 16 }, arrays: {}, tensors: FLUX_DEV.map((x) => ({ name: x.name, shape: x.shape ?? [] })) };
    const { models, notUsable } = await buildLocalModels({ files: [unet, t5, clip, ae], used: new Set([clip.path, ae.path]), catalog, sdRoots, read: reader({ gguf: { [unet.path]: g } }) });
    expect(notUsable).toEqual([]);
    expect(models[0].manifest).toMatchObject({ name: 'flux1-dev-Q5_K_S', arch: 'flux', sd: { recipe: 'flux1-dev' } });
    expect(Object.fromEntries(models[0].variant.files.map((f) => [f.role, f.local?.name]))).toEqual({
      diffusion_model: 'flux1-dev-Q5_K_S.gguf', clip_l: 'clip_l.safetensors', vae: 'ae.safetensors', t5xxl: 't5xxl_fp8_e4m3fn_scaled.safetensors',
    });
  });

  it('uses the Kontext recipe for a FLUX dev file named Kontext', async () => {
    const unet = file(COMFY, 'diffusion_models/flux1-kontext-dev.safetensors', { category: 'diffusion_models' });
    const others = ['text_encoders/t5xxl_fp16.safetensors', 'text_encoders/clip_l.safetensors', 'vae/ae.safetensors'].map((r) => file(COMFY, r, { category: r.startsWith('vae') ? 'vae' : 'text_encoders' }));
    const { models } = await buildLocalModels({ files: [unet, ...others], used: new Set(), catalog, sdRoots, read: reader({ st: { [unet.path]: FLUX_DEV } }) });
    expect(models[0].manifest.sd?.recipe).toBe('flux1-kontext');
    expect(models[0].manifest.tasks).toContain('edit');
  });

  it('says which file is missing, and never borrows a text encoder the image engine cannot see', async () => {
    const unet = file(COMFY, 'diffusion_models/flux1-dev.safetensors', { category: 'diffusion_models', app: 'ComfyUI' });
    const clip = file(COMFY, 'text_encoders/clip_l.safetensors', { category: 'text_encoders' });
    const ae = file(COMFY, 'vae/ae.safetensors', { category: 'vae' });
    const t5Elsewhere = file(LMS, 'text_encoders/t5xxl_fp16.safetensors', { category: 'text_encoders' });
    const { models, notUsable } = await buildLocalModels({ files: [unet, clip, ae, t5Elsewhere], used: new Set(), catalog, sdRoots, read: reader({ st: { [unet.path]: FLUX_DEV } }) });
    expect(models).toEqual([]);
    expect(notUsable).toEqual([{ path: unet.path, name: 'flux1-dev.safetensors', app: 'ComfyUI', reason: 'Needs a T5-XXL text encoder, such as t5xxl_fp16.safetensors, in a text_encoders folder.' }]);
  });
});

describe('helpers', () => {
  it('reads parameter counts from GGUF size labels', () => {
    expect(paramsFromLabel('8B')).toEqual({ total: 8 });
    expect(paramsFromLabel('30B-A3B')).toEqual({ total: 30, active: 3 });
    expect(paramsFromLabel('8x7B')).toEqual({ total: 56, active: 14 });
    expect(paramsFromLabel('270M')).toEqual({ total: 0.27 });
    expect(paramsFromLabel('big')).toBeNull();
  });

  it('engineFiles gives the chat engine part 1 of a split model and the projector', () => {
    const files = [
      { role: 'model', local: { path: '/m/q-00002-of-00002.gguf' } },
      { role: 'mmproj', local: { path: '/m/mmproj-q.gguf' } },
      { role: 'model', local: { path: '/m/q-00001-of-00002.gguf' } },
    ];
    expect(engineFiles(files)).toEqual({ model: '/m/q-00001-of-00002.gguf', mmproj: '/m/mmproj-q.gguf' });
    expect(engineFiles([{ role: 'model', local: null }])).toEqual({});
  });

  it('engineFiles gives no model while a part is missing or the parts sit in different folders', () => {
    // Part 2 still downloading: llama.cpp would fail to load, after the arbiter already unloaded other models.
    expect(engineFiles([{ role: 'model', local: { path: '/m/q-00001-of-00002.gguf' } }, { role: 'model', local: null }]).model).toBeUndefined();
    // llama.cpp looks for the other parts beside part 1 only.
    expect(engineFiles([{ role: 'model', local: { path: '/a/q-00001-of-00002.gguf' } }, { role: 'model', local: { path: '/b/q-00002-of-00002.gguf' } }]).model).toBeUndefined();
  });

  it('launchPath picks part 1 regardless of order', () => {
    expect(launchPath(['/m/a-00002-of-00002.gguf', '/m/a-00001-of-00002.gguf'])).toBe('/m/a-00001-of-00002.gguf');
    expect(launchPath(['/m/one.gguf'])).toBe('/m/one.gguf');
    expect(launchPath([])).toBeUndefined();
    expect(splitPart('x-00003-of-00010.GGUF')).toEqual({ part: 3, of: 10 });
    expect(splitPart('x.gguf')).toBeNull();
  });

  it('reduces encoder file names to the part that names the model', () => {
    expect(companionStem('t5xxl_fp8_e4m3fn_scaled.safetensors')).toBe('t5xxl');
    expect(companionStem('Qwen3-4B-Instruct-2507-Q8_0.gguf')).toBe('qwen34binstruct2507');
    expect(companionStem('qwen_3_4b.safetensors')).toBe('qwen34b');
    expect(companionStem('clip_l.safetensors')).toBe('clipl');
    expect(companionStem('umt5_xxl_fp8_e4m3fn_scaled.safetensors')).toBe('umt5xxl');
  });
});

describe('buildLocalModels: families the catalog does not list yet', () => {
  const KREA = [{ name: 'blocks.0.attn.wq.weight', shape: [6144, 6144] }, { name: 'txtfusion.refiner_blocks.0.attn.wq.weight' }];
  const IDEO = [{ name: 'llm_cond_proj.weight' }, { name: 'embed_image_indicator.weight', shape: [2, 4608] }];
  const enc = (rel: string) => file(COMFY, rel, { category: rel.split('/')[0] as LocalFile['category'], size: 5 * GB });

  it('runs a Krea 2 Turbo file with the Qwen3-VL 4B encoder and Qwen Image VAE from ComfyUI', async () => {
    const m = file(COMFY, 'diffusion_models/krea2_coloss_turbo_nsfw_int8_convrot.safetensors', { category: 'diffusion_models', size: 13 * GB });
    const files = [m, enc('text_encoders/qwen3vl_4b_fp8_scaled.safetensors'), enc('text_encoders/qwen3vl_8b_fp8_scaled.safetensors'), enc('vae/qwen_image_vae.safetensors'), enc('vae/qwen_image_2.1_vae_bf16.safetensors')];
    const { models, notUsable } = await buildLocalModels({ files, used: new Set(), catalog, sdRoots, recipes, read: reader({ st: { [m.path]: KREA } }) });
    expect(notUsable).toEqual([]);
    expect(models[0].manifest).toMatchObject({ arch: 'krea2', engine: 'sd', content: 'unfiltered', sd: { recipe: 'krea2-turbo', defaults: { steps: 8, cfg: 1 } } });
    expect(models[0].variant.files.map((f) => [f.role, f.name])).toEqual([
      ['diffusion_model', 'krea2_coloss_turbo_nsfw_int8_convrot.safetensors'], ['llm', 'qwen3vl_4b_fp8_scaled.safetensors'], ['vae', 'qwen_image_vae.safetensors'],
    ]);
  });

  it('pairs Ideogram 4 with its unconditional half, and does not list that half as a model', async () => {
    const m = file(COMFY, 'diffusion_models/ideogram4_fp8_scaled.safetensors', { category: 'diffusion_models', size: 9 * GB });
    const u = file(COMFY, 'diffusion_models/ideogram4_unconditional_fp8_scaled.safetensors', { category: 'diffusion_models', size: 9 * GB });
    const files = [m, u, enc('text_encoders/qwen3vl_8b_int8_convrot.safetensors'), enc('vae/flux2-vae.safetensors'), enc('vae/flux2-vae_small.safetensors')];
    const { models, notUsable } = await buildLocalModels({ files, used: new Set(), catalog, sdRoots, recipes, read: reader({ st: { [m.path]: IDEO, [u.path]: IDEO } }) });
    expect(notUsable).toEqual([]);
    expect(models).toHaveLength(1);
    expect(Object.fromEntries(models[0].variant.files.map((f) => [f.role, f.name]))).toEqual({
      diffusion_model: 'ideogram4_fp8_scaled.safetensors', uncond_diffusion_model: 'ideogram4_unconditional_fp8_scaled.safetensors',
      llm: 'qwen3vl_8b_int8_convrot.safetensors', vae: 'flux2-vae.safetensors',
    });
  });

  it('runs MOSS Image with its Qwen 3.5 encoder and tokenizer.json, using the engine recipe defaults', async () => {
    const m = file(COMFY, 'diffusion_models/moss_image_sft_int8_convrot.safetensors', { category: 'diffusion_models', size: 6 * GB });
    const tok = file(COMFY, 'tokenizers/qwen3.5/tokenizer.json', { category: 'tokenizers', format: 'json', size: 20e6 });
    const other = file(COMFY, 'tokenizers/other/tokenizer.json', { category: 'tokenizers', format: 'json', size: 10e6 });
    const files = [m, other, tok, enc('text_encoders/qwen3.5_9b_fp8_scaled.safetensors'), enc('vae/flux2-vae.safetensors')];
    const MOSS = [{ name: 'shared_block_modulation.weight' }, { name: 'text_embedder.blocks.0.attn.weight' }];
    const { models, notUsable } = await buildLocalModels({ files, used: new Set(), catalog, sdRoots, recipes, read: reader({ st: { [m.path]: MOSS } }) });
    expect(notUsable).toEqual([]);
    expect(models[0].manifest).toMatchObject({ content: 'unknown', arch: 'moss-image', sd: { recipe: 'moss-image-sft', defaults: { steps: 20, cfg: 3, width: 1024, height: 1024 } } });
    expect(models[0].variant.files.map((f) => [f.role, f.local?.path])).toEqual([
      ['diffusion_model', m.path], ['llm', `${COMFY}/text_encoders/qwen3.5_9b_fp8_scaled.safetensors`], ['tokenizer', tok.path], ['vae', `${COMFY}/vae/flux2-vae.safetensors`],
    ]);
  });

  it('pairs Wan 2.2 14B low-noise with its high-noise half as one video model', async () => {
    const low = file(COMFY, 'diffusion_models/wan2.2_t2v_low_noise_14B_fp8_scaled.safetensors', { category: 'diffusion_models', size: 14 * GB });
    const high = file(COMFY, 'diffusion_models/wan2.2_t2v_high_noise_14B_fp16.safetensors', { category: 'diffusion_models', size: 28 * GB });
    const WAN = [{ name: 'patch_embedding.weight', shape: [5120, 16, 1, 2, 2] }, { name: 'blocks.0.self_attn.q.weight' }];
    const files = [low, high, enc('text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors'), enc('vae/wan_2.1_vae.safetensors')];
    const { models, notUsable } = await buildLocalModels({ files, used: new Set(), catalog, sdRoots, recipes, read: reader({ st: { [low.path]: WAN, [high.path]: WAN } }) });
    expect(notUsable).toEqual([]);
    expect(models).toHaveLength(1);
    expect(models[0].manifest).toMatchObject({ modality: 'video', tasks: ['t2v'], sd: { recipe: 'wan22-t2v', defaults: { frames: 33, fps: 16 } } });
    expect(Object.fromEntries(models[0].variant.files.map((f) => [f.role, f.name]))).toMatchObject({ high_noise_diffusion_model: high.name, t5xxl: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors' });
  });

  it('says why instead of hiding a file: a missing encoder, an unknown model, a LoRA in a model folder', async () => {
    const krea = file(COMFY, 'diffusion_models/krea2_turbo_fp8_scaled.safetensors', { category: 'diffusion_models', size: 13 * GB });
    const odd = file(COMFY, 'diffusion_models/mystery.safetensors', { category: 'diffusion_models', size: 2 * GB });
    const lora = file(COMFY, 'diffusion_models/krea2_turbo_lora_rank_64_bf16.safetensors', { category: 'diffusion_models', size: 0.5 * GB });
    const read = reader({ st: { [krea.path]: KREA, [odd.path]: [{ name: 'foo.weight' }], [lora.path]: [{ name: 'diffusion_model.blocks.0.attn.gate.lora_down.weight' }] } });
    const { models, notUsable } = await buildLocalModels({ files: [krea, odd, lora], used: new Set(), catalog, sdRoots, recipes, read });
    expect(models).toEqual([]);
    expect(notUsable.map((n) => [n.name, n.reason.split(',')[0].split('.')[0]])).toEqual([
      ['krea2_turbo_fp8_scaled.safetensors', 'Needs a text encoder'],
      ['mystery.safetensors', 'Insula could not tell which kind of model this is'],
      ['krea2_turbo_lora_rank_64_bf16.safetensors', 'This is a LoRA'],
    ]);
  });

  it('needs the engine recipe list for these families', async () => {
    const m = file(COMFY, 'diffusion_models/krea2_turbo_fp8_scaled.safetensors', { category: 'diffusion_models', size: 13 * GB });
    const { models, notUsable } = await buildLocalModels({ files: [m], used: new Set(), catalog, sdRoots, read: reader({ st: { [m.path]: [{ name: 'blocks.0.attn.wq.weight' }, { name: 'txtfusion.x' }] } }) });
    expect(models).toEqual([]);
    expect(notUsable[0].reason).toBe('The image engine in this version of Insula cannot run this model.');
  });
});
