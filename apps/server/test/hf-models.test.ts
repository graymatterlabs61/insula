import { describe, expect, it } from 'vitest';
import { ManifestSchema } from '@graymatterlabs/core';
import { HF_EXPAND, hfManifest, parseLlamaArchs, type HfModel } from '../src/library/hf-models.ts';

const TEMPLATE = "{% for m in messages %}{{ m.content }}{% endfor %}";

// Shaped like a real https://huggingface.co/api/models listing with expand[]=gguf,siblings,gated,createdAt,downloads,cardData.
const listing = (o: Partial<HfModel> & { id: string; files: string[] }): HfModel => ({
  gated: false,
  downloads: 1000,
  createdAt: '2026-12-01T00:00:00.000Z',
  gguf: { total: 7e9, architecture: 'qwen3', context_length: 40960, chat_template: TEMPLATE },
  cardData: { license: 'apache-2.0' },
  siblings: [{ rfilename: '.gitattributes' }, ...o.files.map((rfilename) => ({ rfilename }))],
  ...o,
});

describe('hfManifest', () => {
  it('builds a manifest from a listing', () => {
    const m = hfManifest(listing({ id: 'unsloth/Foo-7B-GGUF', files: ['Foo-7B-Q4_K_M.gguf', 'Foo-7B-Q8_0.gguf', 'BF16/Foo-7B-BF16-00001-of-00002.gguf', 'BF16/Foo-7B-BF16-00002-of-00002.gguf', 'mmproj-F16.gguf'] }))!;
    expect(m.id).toBe('hf-unsloth--foo-7b-gguf');
    expect(m.name).toBe('Foo-7B');
    expect(m.publisher).toBe('unsloth');
    expect(m.variants.map((v) => v.id)).toEqual(['q8_0', 'q4_k_m']);
    const q4 = m.variants.find((v) => v.id === 'q4_k_m')!.files[0];
    expect(q4).toMatchObject({ repo: 'unsloth/Foo-7B-GGUF', path: 'Foo-7B-Q4_K_M.gguf', bytes: Math.round((7e9 * 4.85) / 8), dest: 'llm/hf-unsloth--foo-7b-gguf' });
    expect(m.content).toBe('unknown');
    expect(m.llm!.ctx_max).toBe(40960);
    expect(m.tags).toEqual(['untested']);
    expect(ManifestSchema.safeParse(m).success).toBe(true);
  });

  it('split-only repo gives null', () => {
    expect(hfManifest(listing({ id: 'a/Big-GGUF', files: ['Q4_K_M/Big-Q4_K_M-00001-of-00003.gguf', 'Q8_0/Big-Q8_0-00001-of-00004.gguf'] }))).toBeNull();
  });

  it('gated repo gives null', () => {
    expect(hfManifest(listing({ id: 'a/Gated-GGUF', gated: 'manual', files: ['Gated-Q4_K_M.gguf'] }))).toBeNull();
  });

  it('listing with no parameter count gives null', () => {
    expect(hfManifest(listing({ id: 'a/NoInfo-GGUF', gguf: {}, files: ['NoInfo-Q4_K_M.gguf'] }))).toBeNull();
  });

  it('listing with no chat template gives null', () => {
    // Real trending repos, 2026-12-11: TTS parts and a LoRA adapter. Hugging Face summarizes a side file, so no template and a tiny total.
    expect(hfManifest(listing({ id: 'herimor/voxtream3', gguf: { total: 32511040, architecture: 'llama', context_length: 2048 }, files: ['dep_former-q8_0.gguf'] }))).toBeNull();
    expect(hfManifest(listing({ id: 'a/Qwen4-35B-A3B-Pi-LoRA', gguf: { total: 102400, architecture: 'qwen4exp' }, files: ['adapter-Q8_0.gguf'] }))).toBeNull();
  });

  it('adult names and Hugging Face adult tags are unfiltered', () => {
    // Names the final review found on the live shelf and in the watch dry run, 2026-12-11.
    for (const id of ['nokeepai/Inkling-2-Mini-Unbound-GGUF', 'x/Qwen3-8B-Heretic-GGUF', 'x/Foo-7B-Derestricted-GGUF', 'x/Lewd-7B-GGUF', 'x/Foo-ERP-7B-GGUF']) {
      expect(hfManifest(listing({ id, files: ['M-Q4_K_M.gguf'] }))!.content, id).toBe('unfiltered');
    }
    for (const tag of ['not-for-all-audiences', 'uncensored', 'abliterated', 'nsfw']) {
      expect(hfManifest(listing({ id: 'x/Plain-7B-GGUF', tags: ['gguf', tag], files: ['M-Q4_K_M.gguf'] }))!.content, tag).toBe('unfiltered');
    }
    expect(hfManifest(listing({ id: 'x/Plain-7B-GGUF', tags: ['gguf', 'conversational'], files: ['M-Q4_K_M.gguf'] }))!.content).toBe('unknown');
    expect(HF_EXPAND).toContain('tags');
  });

  it('uncensored name is unfiltered, and an A3B name sets active parameters', () => {
    const m = hfManifest(listing({ id: 'x/Qwen4-35B-A3B-Uncensored-GGUF', gguf: { total: 35e9, architecture: 'qwen4exp', chat_template: TEMPLATE }, files: ['Qwen4-35B-A3B-Uncensored-Q4_K_M.gguf'] }))!;
    expect(m.content).toBe('unfiltered');
    expect(m.llm!.active_params_b).toBe(3);
  });
});

describe('parseLlamaArchs', () => {
  it('parses llama archs', () => {
    expect(parseLlamaArchs('{ LLM_ARCH_LLAMA, "llama" },\n { LLM_ARCH_QWEN3, "qwen3" },{ LLM_ARCH_LLAMA, "llama" }')).toEqual(['llama', 'qwen3']);
  });
});
