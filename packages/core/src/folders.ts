export type Category =
  | 'checkpoints' | 'diffusion_models' | 'text_encoders' | 'vae' | 'loras' | 'controlnet'
  | 'upscale_models' | 'clip_vision' | 'embeddings' | 'audio_encoders' | 'tokenizers' | 'llm' | 'safety';

/** 'torch' marks legacy .ckpt/.pt/.pth/.bin files. Insula lists them but never downloads or loads them itself. */
/** 'json' is only a tokenizer.json inside a tokenizers folder (MOSS Image needs one); other JSON is ignored. */
export type FileFormat = 'safetensors' | 'gguf' | 'torch' | 'onnx' | 'json';

/** The Insula home tree (spec section 8). Names match ComfyUI and sd-server categories. */
export const MODEL_CATEGORIES: Category[] = [
  'checkpoints', 'diffusion_models', 'text_encoders', 'vae', 'loras', 'controlnet',
  'upscale_models', 'clip_vision', 'embeddings', 'audio_encoders', 'tokenizers', 'llm', 'safety',
];

export const STANDARD_DIRS: string[] = [
  'models',
  ...MODEL_CATEGORIES.map((c) => `models/${c}`),
  'models/audio', 'models/3d', 'models/recipes',
  'outputs', 'engines', 'logs',
];

/** Directory names (lower-case) recognized when adopting other tools' folders. */
const ALIASES: Record<string, Category> = {
  checkpoints: 'checkpoints', 'stable-diffusion': 'checkpoints', stablediffusion: 'checkpoints',
  diffusion_models: 'diffusion_models', unet: 'diffusion_models', diffusionmodels: 'diffusion_models',
  text_encoders: 'text_encoders', clip: 'text_encoders', textencoders: 'text_encoders', t5: 'text_encoders',
  vae: 'vae', 'vae-approx': 'vae', vae_approx: 'vae',
  loras: 'loras', lora: 'loras', lycoris: 'loras',
  controlnet: 'controlnet',
  upscale_models: 'upscale_models', esrgan: 'upscale_models', realesrgan: 'upscale_models', upscalers: 'upscale_models', swinir: 'upscale_models',
  clip_vision: 'clip_vision',
  embeddings: 'embeddings', textualinversion: 'embeddings',
  audio_encoders: 'audio_encoders',
  tokenizers: 'tokenizers', tokenizer: 'tokenizers',
  llm: 'llm',
  safety: 'safety',
};

const FORMATS: Record<string, FileFormat> = {
  '.safetensors': 'safetensors', '.sft': 'safetensors', '.gguf': 'gguf',
  '.ckpt': 'torch', '.pt': 'torch', '.pth': 'torch', '.bin': 'torch', '.onnx': 'onnx', '.json': 'json',
};

export interface Classified {
  category: Category | null;
  ext: string;
  format: FileFormat | null;
}

/** Classify a model file by its containing directories (deepest first), then by extension. */
export function classifyPath(relPath: string): Classified {
  const parts = relPath.replace(/\\/g, '/').split('/').filter(Boolean);
  const name = parts[parts.length - 1] ?? '';
  const dot = name.lastIndexOf('.');
  const ext = dot >= 0 ? name.slice(dot).toLowerCase() : '';
  const format = FORMATS[ext] ?? null;
  if (!format) return { category: null, ext, format: null };
  for (let i = parts.length - 2; i >= 0; i--) {
    const c = ALIASES[parts[i].toLowerCase()];
    if (c) {
      if (c === 'safety' && format !== 'onnx') continue;
      if ((c === 'tokenizers') !== (format === 'json')) continue;
      return { category: c, ext, format };
    }
  }
  if (format === 'json') return { category: null, ext, format: null };
  if (format === 'gguf') return { category: 'llm', ext, format };
  return { category: null, ext, format };
}
