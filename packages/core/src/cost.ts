/**
 * Per-architecture cost coefficients for diffusion models. Estimates at 1 megapixel,
 * one sampling pass, flash attention on. For video, "per MP" means per megapixel per
 * latent frame chunk (frames / 4 + 1). Measured runs on the user's machine replace them.
 */
export const ACT_MB_PER_MP: Record<string, number> = {
  sd15: 1200, sdxl: 1100, sd3: 1200, flux: 1400, chroma: 1400, zimage: 1200, flux2klein: 1000,
  qwenimage: 2200, pixart: 900, wan5b: 260, wan14b: 420, hunyuanvideo: 380, ltx: 200, esrgan: 600, generic: 1500,
  // ponytail: ASSUMED from the nearest measured family by width (Krea 2 ~ FLUX, Qwen Image 2.1 ~ Z-Image, Ideogram 4 ~ Chroma); a bench run replaces them.
  krea2: 1400, qwenimage21: 1200, ideogram4: 1400,
};

export const TFLOP_PER_STEP_1MP: Record<string, number> = {
  sd15: 3.5, sdxl: 4.5, sd3: 20, flux: 110, chroma: 80, zimage: 60, flux2klein: 40,
  qwenimage: 200, pixart: 6, wan5b: 11, wan14b: 33, hunyuanvideo: 22, ltx: 8, esrgan: 1, generic: 50,
  krea2: 110, qwenimage21: 60, ideogram4: 80,
};

export const BACKEND_EFF = { cuda: 0.4, rocm: 0.3, metal: 0.3, vulkan: 0.25, cpu: 0.3 } as const;

/**
 * Share of memory bandwidth a decode step turns into tokens. moe multiplies it for mixture-of-experts models:
 * routing, the always-on attention and shared weights, and small expert matmuls keep them well below the
 * dense-model rate (community reports put Qwen3 30B-A3B Q4_K_M near 100-160 tok/s on an RTX 3090).
 */
export const LLM_EFF = { gpu: 0.6, cpu: 0.45, moe: 0.5 } as const;

/** System RAM bandwidth when we cannot measure it. Dual-channel DDR4/DDR5 territory. */
export const DEFAULT_CPU_BANDWIDTH_GBS = 50;

export const DIFFUSION_ROLES = new Set(['diffusion_model', 'high_noise_diffusion_model', 'uncond_diffusion_model', 'model', 'control_net']);
export const ENCODER_ROLES = new Set(['llm', 'llm_vision', 't5xxl', 'umt5', 'clip_l', 'clip_g', 'clip_vision', 'tokenizer', 'embeddings_connectors', 'audio_encoder']);
export const VAE_ROLES = new Set(['vae', 'tae', 'audio_vae']);
