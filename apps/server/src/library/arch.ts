/** Model families Insula can tell from a file's tensor names and shapes. */
export type DetectedArch =
  | 'sd1' | 'sd1-inpaint' | 'sd2' | 'sdxl' | 'sdxl-inpaint' | 'sdxl-refiner' | 'sd3'
  | 'flux-dev' | 'flux-schnell' | 'flux-fill' | 'flux-dev-aio' | 'flux-schnell-aio' | 'chroma'
  | 'qwen-image' | 'z-image' | 'wan-1.3b' | 'wan-5b' | 'wan-14b'
  | 'krea2' | 'qwen-image-21' | 'ideogram4' | 'moss-image' | 'minimax-h3' | 'lora';

export interface ArchResult {
  arch: DetectedArch | null;
  /** True when the file also holds its text encoders and VAE, so it runs on its own. */
  single: boolean;
}

const PREFIXES = ['model.diffusion_model.', 'diffusion_model.', 'model.'];

/** Which model family a checkpoint or diffusion-model file is, from its tensor names (and a few shapes). */
export function detectArch(tensors: { name: string; shape?: number[] }[]): ArchResult {
  const shapes = new Map<string, number[] | undefined>();
  for (const t of tensors) {
    shapes.set(t.name, t.shape);
    for (const p of PREFIXES) if (t.name.startsWith(p)) shapes.set(t.name.slice(p.length), t.shape);
  }
  const names = [...shapes.keys()];
  const has = (n: string) => shapes.has(n);
  const any = (prefix: string) => names.some((n) => n.startsWith(prefix));
  const hasEncoders = any('cond_stage_model.') || any('conditioner.') || any('text_encoders.');
  const hasVae = any('first_stage_model.') || any('vae.');
  const result = (arch: DetectedArch | null, single = false): ArchResult => ({ arch, single });
  // A LoRA saved into a model folder: say so instead of reading its layer names as a model.
  if (names.some((n) => /[._]lora[._](up|down|A|B)\b/.test(n))) return result('lora');

  if (any('double_blocks.0.')) {
    if (any('distilled_guidance_layer.')) return result('chroma');
    if (shapes.get('img_in.weight')?.[1] === 384) return result('flux-fill');
    const dev = has('guidance_in.in_layer.weight');
    if (hasEncoders && hasVae) return result(dev ? 'flux-dev-aio' : 'flux-schnell-aio', true);
    return result(dev ? 'flux-dev' : 'flux-schnell');
  }

  if (has('input_blocks.0.0.weight')) {
    const inpaint = shapes.get('input_blocks.0.0.weight')?.[1] === 9;
    const single = hasEncoders && hasVae;
    if (has('label_emb.0.0.weight')) {
      if (any('conditioner.embedders.0.model.') && !any('conditioner.embedders.1.')) return result('sdxl-refiner', single);
      return result(inpaint ? 'sdxl-inpaint' : 'sdxl', single);
    }
    if (any('cond_stage_model.model.')) return result('sd2', single);
    if (any('cond_stage_model.transformer.')) return result(inpaint ? 'sd1-inpaint' : 'sd1', single);
    const ctx = shapes.get('input_blocks.1.1.transformer_blocks.0.attn2.to_k.weight')?.[1];
    if (ctx === 768) return result(inpaint ? 'sd1-inpaint' : 'sd1');
    if (ctx === 1024) return result('sd2');
    return result(null);
  }

  if (any('joint_blocks.0.')) return result('sd3', hasEncoders && hasVae);
  // Qwen Image 2.1 and its finetunes: a two-layer text input (txt_in.in_layer) where Qwen-Image 1 has one linear.
  if (has('txt_in.in_layer.weight') && any('transformer_blocks.0.img_mlp.')) return result('qwen-image-21');
  if (has('transformer_blocks.0.img_mod.1.weight') && has('txt_norm.weight')) return result('qwen-image');
  if (any('txtfusion.') && any('blocks.0.attn.wq')) return result('krea2');
  if (has('llm_cond_proj.weight') || any('embed_image_indicator.')) return result('ideogram4');
  if (has('shared_block_modulation.weight') && any('text_embedder.blocks.0.')) return result('moss-image');
  if (has('video_patch_proj.weight') && has('audio_patch_proj.weight')) return result('minimax-h3');
  if (any('noise_refiner.0.') && shapes.get('cap_embedder.1.weight')?.[0] === 3840) return result('z-image');
  if (has('patch_embedding.weight') && any('blocks.0.self_attn.')) {
    const dim = shapes.get('patch_embedding.weight')?.[0];
    if (dim === 1536 && !any('img_emb.')) return result('wan-1.3b');
    if (dim === 3072) return result('wan-5b');
    if (dim === 5120) return result('wan-14b');
  }
  return result(null);
}
