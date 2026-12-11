import { describe, expect, it } from 'vitest';
import { detectArch } from '../src/library/arch.ts';

type T = { name: string; shape?: number[] };
const t = (name: string, shape?: number[]): T => ({ name, shape });

const SD1_UNET = [t('model.diffusion_model.input_blocks.0.0.weight', [320, 4, 3, 3]), t('model.diffusion_model.input_blocks.1.1.transformer_blocks.0.attn2.to_k.weight', [320, 768])];
const SD1_CLIP = [t('cond_stage_model.transformer.text_model.embeddings.token_embedding.weight', [49408, 768])];
const VAE = [t('first_stage_model.decoder.conv_in.weight', [512, 4, 3, 3])];
const SDXL = [
  t('model.diffusion_model.input_blocks.0.0.weight', [320, 4, 3, 3]), t('model.diffusion_model.label_emb.0.0.weight', [1280, 2816]),
  t('conditioner.embedders.0.transformer.text_model.embeddings.token_embedding.weight'), t('conditioner.embedders.1.model.token_embedding.weight'),
  ...VAE,
];
const FLUX = [t('double_blocks.0.img_attn.qkv.weight', [9216, 3072]), t('single_blocks.0.linear1.weight'), t('img_in.weight', [3072, 64])];

describe('detectArch', () => {
  it('knows SD 1.x and SDXL checkpoints, and their inpainting versions', () => {
    expect(detectArch([...SD1_UNET, ...SD1_CLIP, ...VAE])).toEqual({ arch: 'sd1', single: true });
    expect(detectArch([t('model.diffusion_model.input_blocks.0.0.weight', [320, 9, 3, 3]), ...SD1_CLIP, ...VAE]).arch).toBe('sd1-inpaint');
    expect(detectArch(SDXL)).toEqual({ arch: 'sdxl', single: true });
    expect(detectArch(SDXL.map((x) => (x.name.endsWith('input_blocks.0.0.weight') ? t(x.name, [320, 9, 3, 3]) : x))).arch).toBe('sdxl-inpaint');
  });

  it('tells SD 2.x and the SDXL refiner apart, so they can be reported as not supported', () => {
    expect(detectArch([t('model.diffusion_model.input_blocks.0.0.weight', [320, 4, 3, 3]), t('cond_stage_model.model.token_embedding.weight'), ...VAE]).arch).toBe('sd2');
    expect(detectArch([t('model.diffusion_model.input_blocks.0.0.weight', [384, 4, 3, 3]), t('model.diffusion_model.label_emb.0.0.weight'), t('conditioner.embedders.0.model.token_embedding.weight'), ...VAE]).arch).toBe('sdxl-refiner');
  });

  it('knows FLUX dev, schnell, Fill and Chroma diffusion models, with or without a prefix', () => {
    expect(detectArch([...FLUX, t('guidance_in.in_layer.weight')])).toEqual({ arch: 'flux-dev', single: false });
    expect(detectArch(FLUX).arch).toBe('flux-schnell');
    expect(detectArch([...FLUX.map((x) => t(`model.diffusion_model.${x.name}`, x.shape)), t('model.diffusion_model.guidance_in.in_layer.weight')]).arch).toBe('flux-dev');
    expect(detectArch([t('double_blocks.0.img_attn.qkv.weight'), t('img_in.weight', [3072, 384]), t('guidance_in.in_layer.weight')]).arch).toBe('flux-fill');
    expect(detectArch([...FLUX, t('distilled_guidance_layer.in_proj.weight')]).arch).toBe('chroma');
  });

  it('marks a FLUX file that carries its own text encoders and VAE as all-in-one', () => {
    expect(detectArch([...FLUX.map((x) => t(`model.diffusion_model.${x.name}`, x.shape)), t('model.diffusion_model.guidance_in.in_layer.weight'), t('text_encoders.t5xxl.transformer.shared.weight'), t('vae.decoder.conv_in.weight')])).toEqual({ arch: 'flux-dev-aio', single: true });
  });

  it('knows Qwen-Image, Z-Image, Wan and SD3 diffusion models', () => {
    expect(detectArch([t('transformer_blocks.0.img_mod.1.weight'), t('txt_norm.weight'), t('img_in.weight')]).arch).toBe('qwen-image');
    expect(detectArch([t('cap_embedder.1.weight', [3840, 2560]), t('noise_refiner.0.attention.qkv.weight'), t('layers.0.attention.qkv.weight')]).arch).toBe('z-image');
    expect(detectArch([t('cap_embedder.1.weight', [2304, 2304]), t('noise_refiner.0.attention.qkv.weight')]).arch).toBeNull();
    expect(detectArch([t('patch_embedding.weight', [1536, 16, 1, 2, 2]), t('blocks.0.self_attn.q.weight')]).arch).toBe('wan-1.3b');
    expect(detectArch([t('patch_embedding.weight', [3072, 48, 1, 2, 2]), t('blocks.0.self_attn.q.weight')]).arch).toBe('wan-5b');
    expect(detectArch([t('patch_embedding.weight', [5120, 36, 1, 2, 2]), t('blocks.0.self_attn.q.weight'), t('img_emb.proj.0.weight')]).arch).toBe('wan-14b');
    expect(detectArch([t('joint_blocks.0.x_block.attn.qkv.weight')]).arch).toBe('sd3');
  });

  it('knows Krea 2, Qwen Image 2.1, Ideogram 4, MOSS Image and MiniMax H3, from tensor names in the real files', () => {
    expect(detectArch([t('blocks.0.attn.wq.weight', [6144, 6144]), t('txtfusion.refiner_blocks.0.attn.wq.weight'), t('first.weight', [6144, 64])]).arch).toBe('krea2');
    // Qwen Image 2.1 and the NoctQ finetune: txt_in.in_layer, no txt_norm. Must not read as Qwen-Image 1.
    expect(detectArch([t('txt_in.in_layer.weight', [4096, 4096]), t('transformer_blocks.0.img_mlp.out.weight'), t('img_in.weight', [4096, 64])]).arch).toBe('qwen-image-21');
    expect(detectArch([t('llm_cond_proj.weight'), t('embed_image_indicator.weight', [2, 4608]), t('layers.0.attention.norm_q.weight')]).arch).toBe('ideogram4');
    expect(detectArch([t('shared_block_modulation.weight'), t('text_embedder.blocks.0.ffn_up.weight'), t('layers.0.q_norm.weight')]).arch).toBe('moss-image');
    expect(detectArch([t('video_patch_proj.weight'), t('audio_patch_proj.weight'), t('blocks.0.attn.q_norm.weight')]).arch).toBe('minimax-h3');
  });

  it('calls a LoRA a LoRA, in kohya, diffusers and ai-toolkit naming, even when it carries model layer names', () => {
    expect(detectArch([t('lora_unet_down_blocks_0.lora_down.weight')])).toEqual({ arch: 'lora', single: false });
    expect(detectArch([t('diffusion_model.blocks.0.attn.gate.lora_down.weight'), t('diffusion_model.txtfusion.refiner_blocks.0.attn.wq.lora_up.weight')]).arch).toBe('lora');
    expect(detectArch([t('transformer.img_in.lora_A.weight'), t('transformer.final_layer.linear.lora_B.weight')]).arch).toBe('lora');
  });

  it('returns null for anything else, such as a text encoder', () => {
    expect(detectArch([t('encoder.block.0.layer.0.SelfAttention.q.weight')]).arch).toBeNull();
  });
});
