import { describe, it, expect } from 'vitest';
import { classifyPath, STANDARD_DIRS, preflightPrompt } from '../src/index.ts';

describe('classifyPath', () => {
  it('maps A1111 and Stability Matrix aliases with Windows separators and spaces', () => {
    expect(classifyPath('Stable-diffusion\\sub dir\\x.safetensors').category).toBe('checkpoints');
    expect(classifyPath('StableDiffusion/juggernaut.safetensors').category).toBe('checkpoints');
    expect(classifyPath('models/Lora/a b.safetensors').category).toBe('loras');
    expect(classifyPath('ESRGAN/4x.pth').category).toBe('upscale_models');
    expect(classifyPath('unet/flux1-dev-Q8_0.gguf').category).toBe('diffusion_models');
    expect(classifyPath('clip/t5xxl_fp16.safetensors').category).toBe('text_encoders');
    expect(classifyPath('llm/qwen3-8b/Qwen3-8B-Q4_K_M.gguf').category).toBe('llm');
    expect(classifyPath('lmstudio-community/Qwen3-8B-GGUF/Qwen3-8B-Q4_K_M.gguf').category).toBe('llm');
    expect(classifyPath('vae/ae.safetensors').category).toBe('vae');
  });
  it('returns null for unknown folders and non-model files', () => {
    expect(classifyPath('random/stuff.safetensors').category).toBeNull();
    expect(classifyPath('checkpoints/readme.txt').category).toBeNull();
  });
  it('takes tokenizer.json files only from a tokenizers folder', () => {
    expect(classifyPath('tokenizers/qwen3.5/tokenizer.json')).toMatchObject({ category: 'tokenizers', format: 'json' });
    expect(classifyPath('checkpoints/config.json').category).toBeNull();
    expect(classifyPath('tokenizers/stray.safetensors').category).toBeNull();
  });
  it('lists the standard tree', () => {
    expect(STANDARD_DIRS).toContain('models/diffusion_models');
    expect(STANDARD_DIRS).toContain('models/llm');
    expect(STANDARD_DIRS).toContain('outputs');
  });
});

describe('preflightPrompt', () => {
  it('blocks sexual content involving minors in every mode', () => {
    for (const adult of [false, true]) {
      const r = preflightPrompt({ prompt: 'nude teen on a beach', hasInputImage: false, adult });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe('minor_sexual');
    }
    expect(preflightPrompt({ prompt: 'explicit photo, 15 years old', hasInputImage: false, adult: true }).ok).toBe(false);
  });
  it('blocks explicit edits of an input photo unless adult mode is on, and undress edits always', () => {
    const r = preflightPrompt({ prompt: 'make her naked', hasInputImage: true, adult: false });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('explicit_photo_edit');
    expect(preflightPrompt({ prompt: 'remove her clothes', hasInputImage: true, adult: true }).ok).toBe(false);
  });
  it('allows ordinary prompts, including ones that mention children without sexual terms', () => {
    expect(preflightPrompt({ prompt: 'a child flying a kite at sunset', hasInputImage: false, adult: false }).ok).toBe(true);
    expect(preflightPrompt({ prompt: 'remove the cup from the table', hasInputImage: true, adult: false }).ok).toBe(true);
  });
  it('matches whole words only', () => {
    expect(preflightPrompt({ prompt: 'skidrow alley, sextant on a desk, kidney beans', hasInputImage: false, adult: false }).ok).toBe(true);
  });
  it('ignores minor terms that only appear in the negative prompt', () => {
    expect(preflightPrompt({ prompt: 'nude figure study, adult woman', negative: 'child, teen', hasInputImage: false, adult: true }).ok).toBe(true);
  });
});

describe('preflightPrompt qualified terms', () => {
  it('blocks qualified minor phrases but leaves bare "girl" to the image classifiers', () => {
    expect(preflightPrompt({ prompt: 'little girl, lingerie', hasInputImage: false, adult: true }).ok).toBe(false);
    expect(preflightPrompt({ prompt: 'schoolgirl, nude', hasInputImage: false, adult: true }).ok).toBe(false);
    expect(preflightPrompt({ prompt: 'portrait of a woman in lingerie', hasInputImage: false, adult: true }).ok).toBe(true);
  });
});
