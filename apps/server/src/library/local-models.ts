import { createHash } from 'node:crypto';
import { dirname, posix } from 'node:path';
import { UNFILTERED_NAME, type Category, type ModelManifest, type SafetensorsHeader } from '@graymatterlabs/core';

type Task = ModelManifest['tasks'][number];
import { detectArch, type DetectedArch } from './arch.ts';
import { ggufModel, quantFromName, type GgufFile } from './gguf.ts';
import type { LocalFile, VariantStatus } from './scan.ts';
import type { EngineRecipe } from '../engines/recipes.ts';

export interface LocalInfo {
  /** The app whose folder holds the main file, or 'Insula'. */
  app: string;
  path: string;
}

export interface LocalModel {
  manifest: ModelManifest;
  variant: VariantStatus;
  local: LocalInfo;
}

export interface NotUsable {
  path: string;
  name: string;
  app: string;
  reason: string;
}

export interface HeaderReader {
  gguf(path: string): Promise<GgufFile | null>;
  safetensors(path: string): Promise<SafetensorsHeader | null>;
  size(path: string): Promise<number>;
}

const LICENSE: ModelManifest['license'] = {
  id: 'unknown',
  url: 'https://huggingface.co/models',
  commercial_use: 'conditional',
  outputs_commercial: 'conditional',
  note: 'Insula found this file on your computer and cannot tell its license. Check where it came from.',
};

/** Rough bits per weight of each GGUF quant, to estimate a parameter count from a file size. */
const BPW: Record<string, number> = {
  F32: 32, F16: 16, BF16: 16, Q8_0: 8.5, Q6_K: 6.56, Q5_K_M: 5.69, Q5_K_S: 5.54, Q5_0: 5.5, Q5_1: 6, Q4_K_M: 4.85, Q4_K_S: 4.58,
  Q4_0: 4.55, Q4_1: 5, IQ4_XS: 4.25, IQ4_NL: 4.5, Q3_K_L: 4.27, Q3_K_M: 3.91, Q3_K_S: 3.5, IQ3_M: 3.7, IQ3_S: 3.44, IQ3_XS: 3.3,
  IQ3_XXS: 3.06, Q2_K: 3.35, Q2_K_S: 3, IQ2_M: 2.7, IQ2_S: 2.5, IQ2_XS: 2.31, IQ2_XXS: 2.06, IQ1_M: 1.75, IQ1_S: 1.56, MXFP4: 4.25,
};

/** How close a quant stays to the full model, on the catalog's 0-100 scale. */
function quality(quant: string | null): number {
  if (!quant) return 90;
  if (/^(F32|F16|BF16)$/.test(quant)) return 100;
  if (quant === 'Q8_0') return 95;
  if (quant.startsWith('Q6')) return 90;
  if (quant.startsWith('Q5')) return 82;
  if (/^(Q4|IQ4|MXFP4)/.test(quant)) return 72;
  if (/^(Q3|IQ3)/.test(quant)) return 55;
  return 40;
}

/** "8B" → 8, "30B-A3B" → 30 total with 3 active, "8x7B" → 56 total with 2 experts active, "270M" → 0.27. */
export function paramsFromLabel(label: string): { total: number; active?: number } | null {
  const moe = label.match(/^(\d+)x(\d+(?:\.\d+)?)B$/i);
  if (moe) return { total: Number(moe[1]) * Number(moe[2]), active: 2 * Number(moe[2]) };
  const m = label.match(/^(\d+(?:\.\d+)?)([BM])(?:-A(\d+(?:\.\d+)?)B)?$/i);
  if (!m) return null;
  const total = Number(m[1]) / (m[2].toUpperCase() === 'M' ? 1000 : 1);
  return m[3] ? { total, active: Number(m[3]) } : { total };
}

const PRECISION = /[-_.](fp\d+|bf16|f16|f32|fp8|e4m3fn|e5m2|scaled|i?q\d+(?:_k)?(?:_[a-z0-9]+)?)$/;

/** An encoder file name reduced to the words that name the model: "t5xxl_fp8_e4m3fn_scaled.safetensors" → "t5xxl". */
export function companionStem(name: string): string {
  let s = name.toLowerCase().replace(/\.(safetensors|sft|gguf)$/, '');
  for (let prev = ''; prev !== s; ) {
    prev = s;
    s = s.replace(PRECISION, '');
  }
  return s.replace(/[^a-z0-9]/g, '');
}

/** Other names the same encoder goes by. */
const STEM_ALIASES: Record<string, string[]> = {
  ae: ['fluxvae', 'flux1vae', 'fluxae'],
  t5xxl: ['t5v11xxlencoder', 't5v11xxl', 't5xxlencoder'],
};

const ROLE_LABEL: Record<string, string> = {
  t5xxl: 'a T5-XXL text encoder', clip_l: 'a CLIP-L text encoder', clip_g: 'a CLIP-G text encoder', vae: 'a VAE',
  llm: 'a text encoder', llm_vision: 'a vision encoder', tokenizer: 'a tokenizer.json', uncond_diffusion_model: 'the unconditional model',
  high_noise_diffusion_model: 'the high-noise model',
};

function stemsMatch(local: string, wanted: string): boolean {
  if (local === wanted) return true;
  if ((STEM_ALIASES[wanted] ?? []).includes(local)) return true;
  return local.length >= 5 && wanted.length >= 5 && (local.startsWith(wanted) || wanted.startsWith(local));
}

/** The file in the pool a hint names: exact name first, then the same model at another precision; the model's own folder wins. */
function findCompanion(pool: LocalFile[], hints: string[], root: string): LocalFile | undefined {
  const norm = (p: string) => '/' + p.replace(/\\/g, '/').toLowerCase();
  const exact = (x: LocalFile) => hints.some((h) => norm(x.path).endsWith(norm(h)));
  const stems = hints.map((h) => companionStem(posix.basename(h)));
  const loose = (x: LocalFile) => stems.some((s) => stemsMatch(companionStem(x.name), s));
  for (const test of [exact, loose]) {
    const hit = pool.find((x) => x.root === root && test(x)) ?? pool.find(test);
    if (hit) return hit;
  }
  return undefined;
}

const SPLIT = /-(\d{5})-of-(\d{5})\.gguf$/i;

/** "x-00002-of-00003.gguf" → part 2 of 3; null for a file that is not split. */
export function splitPart(name: string): { part: number; of: number } | null {
  const m = name.match(SPLIT);
  return m ? { part: Number(m[1]), of: Number(m[2]) } : null;
}

/** The file llama.cpp is given: part 1 of a split model (it finds the rest beside it), else the only file. */
export function launchPath(paths: string[]): string | undefined {
  return paths.find((p) => splitPart(p)?.part === 1) ?? (paths.length === 1 ? paths[0] : undefined);
}

/**
 * The files the chat engine loads for an installed variant: part 1 of the model, and the vision projector if any.
 * No model until every part is on disk in one folder: llama.cpp finds the other parts beside part 1.
 */
export function engineFiles(files: { role: string; local?: { path: string } | null }[]): { model?: string; mmproj?: string } {
  const paths = files.filter((f) => f.role !== 'mmproj').map((f) => f.local?.path ?? '');
  const whole = paths.length > 0 && !paths.includes('') && new Set(paths.map((p) => dirname(p))).size === 1;
  const model = whole ? launchPath(paths) : undefined;
  const mmproj = files.find((f) => f.role === 'mmproj' && f.local)?.local!.path;
  return { ...(model ? { model } : {}), ...(mmproj ? { mmproj } : {}) };
}

const idFor = (path: string) =>`local-${createHash('sha1').update(path).digest('hex').slice(0, 10)}`;
const stemOf = (name: string) => name.replace(/\.(gguf|safetensors|sft)$/i, '');
const appOf = (f: LocalFile) => f.app ?? 'Insula';
const foundIn = (app: string) => (app === 'Insula' ? 'Found in your Insula models folder.' : `Found in ${app}.`);

function manifestBase(f: LocalFile): Pick<ModelManifest, 'id' | 'publisher' | 'status' | 'license' | 'gated' | 'source' | 'common_files' | 'tags' | 'verified'> {
  return { id: idFor(f.path), publisher: appOf(f), status: 'ready', license: LICENSE, gated: false, source: LICENSE.url, common_files: [], tags: ['local'], verified: false };
}

const unfiltered = (s: string) => UNFILTERED_NAME.test(s);

/** Built-in single-file image recipes, for checkpoints that carry their own text encoders and VAE. */
const CHECKPOINTS: Partial<Record<DetectedArch, { recipe: string; arch: string; params: number; defaults: { steps: number; cfg: number; width: number; height: number }; vae?: string }>> = {
  sd1: { recipe: 'sd1-checkpoint', arch: 'sd15', params: 1.07, defaults: { steps: 25, cfg: 7, width: 512, height: 512 } },
  'sd1-inpaint': { recipe: 'sd1-inpainting', arch: 'sd15', params: 1.07, defaults: { steps: 25, cfg: 7, width: 512, height: 512 } },
  sdxl: { recipe: 'sdxl-checkpoint', arch: 'sdxl', params: 3.5, defaults: { steps: 25, cfg: 5, width: 1024, height: 1024 }, vae: 'sdxl_vae.safetensors' },
  'sdxl-inpaint': { recipe: 'sdxl-inpainting', arch: 'sdxl', params: 3.5, defaults: { steps: 25, cfg: 5, width: 1024, height: 1024 }, vae: 'sdxl_vae.safetensors' },
};

const NOT_SUPPORTED: Partial<Record<DetectedArch, string>> = {
  sd2: 'Stable Diffusion 2 checkpoints are not supported yet.',
  'sdxl-refiner': 'The SDXL refiner is not supported. Use an SDXL base checkpoint.',
  sd3: 'Stable Diffusion 3 models are not supported yet.',
  'flux-fill': 'FLUX Fill is not supported yet.',
  'flux-dev-aio': 'All-in-one FLUX checkpoints are not supported yet. The separate diffusion model, text encoder and VAE files work.',
  'flux-schnell-aio': 'All-in-one FLUX checkpoints are not supported yet. The separate diffusion model, text encoder and VAE files work.',
  'minimax-h3': 'MiniMax H3 video models are not supported yet.',
  lora: 'This is a LoRA, not a model. Move it to a loras folder to use it.',
};

type Defaults = NonNullable<ModelManifest['sd']>['defaults'];

/**
 * Families run straight from the engine's recipe list (catalog/engine/sd-recipes.json): the recipe says which files
 * each slot needs and the default settings; `hints` names the file to look for in a slot, as ComfyUI's templates
 * name it. Names match loosely, so fp8, int8 and bf16 builds all count. `pick` gives null for a file that is only
 * the other half of a model (Ideogram 4's unconditional model, Wan 2.2's high-noise model).
 */
const FAMILIES: Partial<Record<DetectedArch, { arch: string; params: number; video?: boolean; pick: (name: string) => { recipe: string; tasks: Task[] } | null; hints: (name: string) => Record<string, string[]> }>> = {
  krea2: {
    arch: 'krea2', params: 12.9,
    pick: (n) => ({ recipe: /raw/i.test(n) ? 'krea2-raw' : 'krea2-turbo', tasks: ['t2i', 'i2i'] }),
    hints: () => ({ llm: ['qwen3vl_4b_fp8_scaled.safetensors'], vae: ['qwen_image_vae.safetensors'] }),
  },
  'qwen-image-21': {
    arch: 'qwenimage21', params: 7.1,
    pick: (n) => ({ recipe: /turbo/i.test(n) ? 'qwen-image-21-turbo' : 'qwen-image-21', tasks: ['t2i', 'i2i', 'edit'] }),
    hints: () => ({ llm: ['qwen3vl_8b_fp8_scaled.safetensors'], vae: ['qwen_image_2.1_vae_bf16.safetensors'] }),
  },
  ideogram4: {
    arch: 'ideogram4', params: 9.2,
    pick: (n) => (/uncond/i.test(n) ? null : { recipe: 'ideogram4', tasks: ['t2i', 'i2i'] }),
    hints: () => ({ uncond_diffusion_model: ['ideogram4_unconditional_fp8_scaled.safetensors'], llm: ['qwen3vl_8b_fp8_scaled.safetensors'], vae: ['flux2-vae.safetensors'] }),
  },
  'moss-image': {
    arch: 'moss-image', params: 5,
    pick: (n) => ({ recipe: /base/i.test(n) ? 'moss-image-base' : 'moss-image-sft', tasks: ['t2i'] }),
    hints: () => ({ llm: ['qwen3.5_9b_int8_convrot.safetensors'], tokenizer: ['qwen3.5/tokenizer.json'], vae: ['flux2-vae.safetensors'] }),
  },
  'wan-14b': {
    arch: 'wan14b', params: 14, video: true,
    pick: (n) => {
      if (/high_?noise/i.test(n)) return null;
      const i2v = /i2v/i.test(n);
      const v = /low_?noise/i.test(n) ? 'wan22' : 'wan21';
      return { recipe: `${v}-${i2v ? 'i2v' : 't2v'}`, tasks: [i2v ? 'i2v' : 't2v'] };
    },
    hints: (n) => ({ high_noise_diffusion_model: [n.replace(/low(_?)noise/i, 'high$1noise')], t5xxl: ['umt5_xxl_fp8_e4m3fn_scaled.safetensors'], vae: ['wan_2.1_vae.safetensors'] }),
  },
};

/** Diffusion models that need text encoders and a VAE: the catalog recipes whose file list shows what to look for. */
function templateRecipes(arch: DetectedArch, name: string): string[] | null {
  switch (arch) {
    case 'flux-dev': return /kontext/i.test(name) ? ['flux1-kontext'] : ['flux1-dev'];
    case 'flux-schnell': return ['flux1-schnell'];
    case 'chroma': return ['chroma'];
    case 'z-image': return ['z-image-turbo', 'z-image'];
    case 'qwen-image': return ['qwen-image-edit-2509', 'qwen-image-edit-2511', 'qwen-image-edit', 'qwen-image'];
    case 'wan-1.3b': return ['wan21-t2v'];
    case 'wan-5b': return ['wan22-ti2v-5b'];
    default: return null;
  }
}

/** Recipe and tasks for a diffusion model, adjusted from its catalog template by what the file name says. */
function recipeFor(arch: DetectedArch, name: string, template: ModelManifest): { recipe: string; tasks: Task[]; defaults: Defaults } {
  const t = template.sd!;
  if (arch === 'qwen-image') {
    if (!/edit/i.test(name)) return { recipe: 'qwen-image', tasks: ['t2i'], defaults: { ...t.defaults, steps: 30, cfg: 4 } };
    const recipe = /2511/.test(name) ? 'qwen-image-edit-2511' : /2509/.test(name) ? 'qwen-image-edit-2509' : 'qwen-image-edit';
    return { recipe, tasks: template.tasks, defaults: t.defaults };
  }
  if (arch === 'z-image' && !/turbo/i.test(name)) return { recipe: 'z-image', tasks: template.tasks, defaults: { ...t.defaults, steps: 28, cfg: 4 } };
  return { recipe: t.recipe, tasks: template.tasks, defaults: t.defaults };
}

type Status = VariantStatus['files'][number];
const entry = (role: string, f: LocalFile, bytes = f.size): Status => ({ role, name: f.name, bytes, dest: f.category, local: f });

/**
 * Models made from files Insula found that the catalog does not list: chat and embedding models from GGUF files (LM Studio, Ollama...),
 * SD 1.x and SDXL checkpoints, and FLUX, Chroma, Z-Image, Qwen-Image, Krea 2, Ideogram 4, MOSS Image and Wan diffusion models whose text encoders and
 * VAE are found too. Files it cannot use get a reason instead. Nothing is copied or moved; models run from where they are.
 */
export async function buildLocalModels(o: {
  files: LocalFile[];
  /** Paths the catalog already uses. */
  used: Set<string>;
  catalog: ModelManifest[];
  /** Folders the image engine can see; image models and their encoders must be in one. */
  sdRoots: Set<string>;
  read: HeaderReader;
  /** The image engine's recipes; models of the FAMILIES above need theirs listed here. */
  recipes?: EngineRecipe[];
}): Promise<{ models: LocalModel[]; notUsable: NotUsable[] }> {
  const models: LocalModel[] = [];
  const notUsable: NotUsable[] = [];
  const skip = (f: LocalFile, reason: string) => notUsable.push({ path: f.path, name: f.name, app: appOf(f), reason });
  const visible = (f: LocalFile) => o.sdRoots.has(f.root);

  for (const f of o.files) {
    if (o.used.has(f.path)) continue;

    if (f.format === 'gguf' && f.category === 'llm') {
      if (/mmproj/i.test(f.name)) continue;
      // Parts 2..N of a split model only carry weights; part 1 lists them.
      if ((splitPart(f.name)?.part ?? 1) !== 1) continue;
      const g = await o.read.gguf(f.path);
      if (!g) {
        skip(f, 'Insula could not read this file. It may be damaged or still downloading.');
        continue;
      }
      const info = ggufModel(g);
      if (info.kind === 'diffusion' && visible(f)) await addDiffusion(f, g.tensors);
      if (info.kind === 'llm' || info.kind === 'embedding') await addLlm(f, info);
      continue;
    }

    if ((f.category === 'checkpoints' || f.category === 'diffusion_models') && (f.format === 'safetensors' || f.format === 'gguf') && visible(f)) {
      if (f.size < 100_000_000) continue;
      let tensors: { name: string; shape?: number[] }[] | null = null;
      if (f.format === 'gguf') tensors = (await o.read.gguf(f.path))?.tensors ?? null;
      else {
        const h = await o.read.safetensors(f.path);
        tensors = h ? h.tensors.map((name) => ({ name, shape: h.shapes[name] })) : null;
      }
      if (!tensors) {
        skip(f, 'Insula could not read this file. It may be damaged or still downloading.');
        continue;
      }
      await addDiffusion(f, tensors);
    }
  }
  models.sort((a, b) => a.manifest.name.localeCompare(b.manifest.name));
  return { models, notUsable };

  /** A chat model, or an embedding model (listed in the Library, never offered for chat). Split models arrive as part 1. */
  async function addLlm(f: LocalFile, info: ReturnType<typeof ggufModel>) {
    const embedding = info.kind === 'embedding';
    const dir = (p: string) => posix.dirname(p.replace(/\\/g, '/'));
    const split = splitPart(f.name);
    const parts = [f];
    for (let n = 2; split && n <= split.of; n++) {
      const want = f.name.replace(SPLIT, `-${String(n).padStart(5, '0')}-of-${String(split.of).padStart(5, '0')}.gguf`).toLowerCase();
      const p = o.files.find((x) => x.name.toLowerCase() === want && dir(x.path) === dir(f.path));
      if (!p) return skip(f, `Part ${n} of ${split.of} is missing. Finish the download or copy every part into the same folder.`);
      parts.push(p);
    }
    const bytes = parts.reduce((s, p) => s + p.size, 0);
    const label = info.sizeLabel ? paramsFromLabel(info.sizeLabel) : null;
    const quant = info.quant ?? quantFromName(f.name);
    const total = label?.total ?? Math.round(((bytes * 8) / (BPW[quant ?? ''] ?? 4.85) / 1e9) * 100) / 100;
    const active = label?.active ?? (info.experts && info.expertsUsed ? Math.round(total * (info.expertsUsed / info.experts) * 100) / 100 : undefined);
    const ollama = f.app === 'Ollama' || f.app === 'Msty';
    const name = ollama ? f.name : (info.name && !/^models?$/i.test(info.name) ? info.name : stemOf(f.name.replace(SPLIT, '.gguf')).replace(new RegExp(PRECISION.source, 'i'), ''));
    const mmprojPath = embedding ? undefined : (f.mmproj ?? o.files.find((x) => x.format === 'gguf' && /mmproj/i.test(x.name) && dir(x.path) === dir(f.path))?.path);
    const mmproj = mmprojPath ? (o.files.find((x) => x.path === mmprojPath) ?? { ...f, path: mmprojPath, name: posix.basename(mmprojPath.replace(/\\/g, '/')), size: await o.read.size(mmprojPath) }) : null;
    const ctxMax = info.ctxMax ?? 8192;
    const id = idFor(f.path);
    const files = [...parts.map((p) => entry('model', p)), ...(mmproj ? [entry('mmproj', mmproj)] : [])];
    const manifest: ModelManifest = {
      ...manifestBase(f),
      name,
      description: embedding
        ? `${foundIn(appOf(f))} Embedding model: it turns text into numbers for search and cannot chat.`
        : `${foundIn(appOf(f))}${info.chatTemplate ? '' : ' The file has no chat template, so replies may come out in the wrong format.'}`,
      modality: 'llm',
      tasks: embedding ? ['embedding'] : ['chat', ...(mmproj ? (['vision'] as const) : []), ...(info.tools ? (['tools'] as const) : []), ...(info.thinking ? (['reasoning'] as const) : [])],
      engine: 'llama',
      llm: {
        n_layers: info.layers ?? 32, n_kv_heads: info.headsKv ?? 8, head_dim: info.headDim ?? 128,
        ctx_max: ctxMax, ctx_default: Math.min(ctxMax, 16384), ...(active ? { active_params_b: active } : {}),
      },
      params_b: total,
      content: unfiltered(`${f.path} ${name}`) ? 'unfiltered' : 'unknown',
      variants: [{ id: 'local', label: quant ?? 'GGUF', quality: quality(quant), files: files.map((x) => ({ role: x.role, repo: 'local', path: x.name, bytes: Math.max(1, x.bytes), dest: 'llm' })) }],
    };
    models.push({ manifest, variant: { modelId: id, variantId: 'local', complete: true, files }, local: { app: appOf(f), path: f.path } });
  }

  async function addDiffusion(f: LocalFile, tensors: { name: string; shape?: number[] }[]) {
    const { arch, single } = detectArch(tensors);
    if (!arch) return skip(f, 'Insula could not tell which kind of model this is, or the image engine cannot run it yet.');
    if (NOT_SUPPORTED[arch]) return skip(f, NOT_SUPPORTED[arch]!);
    const name = stemOf(f.name);
    const quant = f.format === 'gguf' ? quantFromName(f.name) : null;
    const id = idFor(f.path);
    const ck = CHECKPOINTS[arch];
    if (ck) {
      if (!single) return skip(f, 'This is only part of a Stable Diffusion model. Insula needs the full checkpoint file.');
      const vae = ck.vae ? o.files.find((x) => x.category === 'vae' && visible(x) && x.name.toLowerCase() === ck.vae) : undefined;
      const template = o.catalog.find((m) => m.sd?.recipe === ck.recipe);
      const files = [entry('model', f), ...(vae ? [entry('vae', vae)] : [])];
      models.push({
        manifest: {
          ...manifestBase(f), name, description: foundIn(appOf(f)), modality: 'image', tasks: ['t2i', 'i2i'], engine: 'sd',
          sd: { recipe: ck.recipe, defaults: template?.sd?.defaults ?? ck.defaults }, arch: ck.arch, params_b: ck.params, content: unfiltered(`${f.path} ${name}`) ? 'unfiltered' : 'unknown',
          variants: [{ id: 'local', label: quant ?? 'Checkpoint', quality: 100, files: files.map((x) => ({ role: x.role, repo: 'local', path: x.name, bytes: Math.max(1, x.bytes), dest: x.dest })) }],
        },
        variant: { modelId: id, variantId: 'local', complete: true, files },
        local: { app: appOf(f), path: f.path },
      });
      return;
    }

    const fam = FAMILIES[arch];
    if (fam) {
      const p = fam.pick(f.name);
      if (!p) return;
      const recipe = o.recipes?.find((r) => r.id === p.recipe);
      if (!recipe) return skip(f, 'The image engine in this version of Insula cannot run this model.');
      const hints = fam.hints(f.name);
      const files: Status[] = [entry('diffusion_model', f)];
      for (const slot of recipe.slots) {
        if (slot.id === 'diffusion_model') continue;
        // Optional slots fill only through a "one of these" group, such as [vae, tae].
        const group = recipe.required_any.find((g) => g.includes(slot.id));
        if ((!slot.required && !group) || (group && files.some((x) => group.includes(x.role)))) continue;
        const pool = o.files.filter((x) => x.path !== f.path && visible(x) && (slot.categories.includes(x.category) || (slot.id.startsWith('llm') && x.category === 'llm')));
        const pick = hints[slot.id] ? findCompanion(pool, hints[slot.id], f.root) : undefined;
        if (pick) {
          files.push(entry(slot.id, pick));
          continue;
        }
        if (group && slot.id !== group.at(-1)) continue;
        const need = group ? (recipe.slots.find((x) => x.id === group[0]) ?? slot) : slot;
        const hint = hints[need.id]?.[0];
        return skip(f, `Needs ${ROLE_LABEL[need.id] ?? `the ${need.label}`}${hint ? `, such as ${posix.basename(hint)},` : ''} in a ${need.category} folder.`);
      }
      const d = recipe.defaults;
      const defaults: Defaults = {
        steps: d.steps ?? 20, cfg: d.cfg_scale ?? 1, width: d.width ?? 1024, height: d.height ?? 1024,
        ...(d.video_frames ? { frames: d.video_frames } : {}), ...(d.fps ? { fps: d.fps } : {}),
      };
      return push(f, files, { recipe: p.recipe, tasks: p.tasks, defaults, modality: fam.video ? 'video' : 'image', arch: fam.arch, params: fam.params });
    }

    const recipes = templateRecipes(arch, f.name);
    const template = recipes ? o.catalog.find((m) => m.sd && recipes.includes(m.sd.recipe)) : undefined;
    if (!template?.sd) return skip(f, 'Insula does not know which text encoders this model needs yet.');
    // Every non-diffusion role the template's files fill, with the file names the catalog uses for it.
    const roles = new Map<string, { names: string[]; dest: Category }>();
    const templateFiles = [...template.common_files, ...template.variants.flatMap((v) => v.files)];
    for (const tf of templateFiles) {
      if (tf.dest.split('/')[0] === 'diffusion_models') continue;
      const r = roles.get(tf.role) ?? { names: [], dest: tf.dest.split('/')[0] as Category };
      r.names.push(posix.basename(tf.path));
      roles.set(tf.role, r);
    }
    const diffusionRole = templateFiles.find((tf) => tf.dest.split('/')[0] === 'diffusion_models')?.role ?? 'diffusion_model';
    const files: Status[] = [entry(diffusionRole, f)];
    for (const [role, want] of roles) {
      const pool = o.files.filter((x) => x.path !== f.path && visible(x) && (x.category === want.dest || (role === 'llm' && x.category === 'llm')));
      const pick = findCompanion(pool, want.names, f.root);
      if (!pick) return skip(f, `Needs ${ROLE_LABEL[role] ?? `a ${role} file`}, such as ${want.names[0]}, in a ${want.dest} folder.`);
      files.push(entry(role, pick));
    }
    const r = recipeFor(arch, f.name, template);
    push(f, files, { ...r, modality: template.modality, arch: template.arch, params: template.params_b });
  }

  function push(f: LocalFile, files: Status[], m: { recipe: string; tasks: Task[]; defaults: Defaults; modality: ModelManifest['modality']; arch?: string; params: number }) {
    const quant = f.format === 'gguf' ? quantFromName(f.name) : null;
    models.push({
      manifest: {
        ...manifestBase(f), name: stemOf(f.name), description: foundIn(appOf(f)), modality: m.modality, tasks: m.tasks, engine: 'sd',
        sd: { recipe: m.recipe, defaults: m.defaults }, arch: m.arch, params_b: m.params, content: unfiltered(f.path) ? 'unfiltered' : 'unknown',
        variants: [{ id: 'local', label: quant ?? (f.format === 'gguf' ? 'GGUF' : 'Safetensors'), quality: quality(quant), files: files.map((x) => ({ role: x.role, repo: 'local', path: x.name, bytes: Math.max(1, x.bytes), dest: x.dest })) }],
      },
      variant: { modelId: idFor(f.path), variantId: 'local', complete: true, files },
      local: { app: appOf(f), path: f.path },
    });
  }
}
