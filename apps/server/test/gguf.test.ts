import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ggufModel, httpRangeSource, readGguf, readGgufFrom, templateCaps } from '../src/library/gguf.ts';
import { ggufBytes } from './gguf-fixture.ts';

const dir = mkdtempSync(join(tmpdir(), 'insula-gguf-'));
const file = (name: string, bytes: Uint8Array) => {
  const p = join(dir, name);
  writeFileSync(p, bytes);
  return p;
};

describe('readGguf', () => {
  it('reads metadata, skips big arrays, and lists tensors in PyTorch shape order', async () => {
    const p = file('qwen.gguf', ggufBytes({
      meta: {
        'general.architecture': 'qwen3',
        'general.name': 'Qwen3 8B',
        'general.size_label': '8B',
        'general.file_type': { u32: 15 },
        'qwen3.block_count': { u32: 36 },
        'qwen3.context_length': { u32: 40960 },
        'qwen3.embedding_length': { u32: 4096 },
        'qwen3.attention.head_count': { u32: 32 },
        'qwen3.attention.head_count_kv': { u32: 8 },
        'tokenizer.ggml.model': 'gpt2',
        'tokenizer.ggml.tokens': Array.from({ length: 5000 }, (_, i) => `tok${i}`),
        'tokenizer.chat_template': '{% for m in messages %}{{ m.content }}{% endfor %}',
      },
      tensors: [{ name: 'token_embd.weight', dims: [4096, 151936] }],
    }));
    const g = await readGguf(p);
    expect(g).not.toBeNull();
    expect(g!.meta['general.architecture']).toBe('qwen3');
    expect(g!.meta['qwen3.block_count']).toBe(36);
    expect(g!.meta['tokenizer.ggml.tokens']).toBeUndefined();
    expect(g!.arrays['tokenizer.ggml.tokens']).toBe(5000);
    expect(g!.tensors).toEqual([{ name: 'token_embd.weight', shape: [151936, 4096] }]);
  });

  it('keeps short number arrays, such as per-layer KV head counts', async () => {
    const p = file('swa.gguf', ggufBytes({ meta: { 'general.architecture': 'gemma3', 'gemma3.attention.head_count_kv': { u32s: [4, 4, 8] } }, tensors: [] }));
    expect((await readGguf(p))!.meta['gemma3.attention.head_count_kv']).toEqual([4, 4, 8]);
  });

  it('returns null for a file that is not GGUF or is cut short', async () => {
    expect(await readGguf(file('not.gguf', new TextEncoder().encode('hello world, not a model')))).toBeNull();
    const full = ggufBytes({ meta: { 'general.architecture': 'llama', 'general.name': 'x'.repeat(200) }, tensors: [] });
    expect(await readGguf(file('cut.gguf', full.subarray(0, 60)))).toBeNull();
  });
});

describe('ggufModel', () => {
  it('reads a chat model', async () => {
    const p = file('chat.gguf', ggufBytes({
      meta: {
        'general.architecture': 'llama', 'general.name': 'Llama 3.1 8B Instruct', 'general.file_type': { u32: 15 },
        'llama.block_count': { u32: 32 }, 'llama.context_length': { u32: 131072 }, 'llama.embedding_length': { u32: 4096 },
        'llama.attention.head_count': { u32: 32 }, 'llama.attention.head_count_kv': { u32: 8 }, 'tokenizer.ggml.model': 'gpt2',
      },
      tensors: [],
    }));
    expect(ggufModel((await readGguf(p))!)).toEqual({
      kind: 'llm', arch: 'llama', name: 'Llama 3.1 8B Instruct', sizeLabel: null, quant: 'Q4_K_M',
      layers: 32, ctxMax: 131072, headsKv: 8, headDim: 128, experts: null, expertsUsed: null, chatTemplate: false, tools: false, thinking: false,
    });
  });

  it('tells vision projectors, embedding models and diffusion models apart from chat models', async () => {
    const mmproj = await readGguf(file('mm.gguf', ggufBytes({ meta: { 'general.architecture': 'clip', 'general.type': 'mmproj' }, tensors: [] })));
    const embed = await readGguf(file('emb.gguf', ggufBytes({ meta: { 'general.architecture': 'nomic-bert', 'tokenizer.ggml.model': 'bert', 'nomic-bert.pooling_type': { u32: 1 } }, tensors: [] })));
    const flux = await readGguf(file('flux.gguf', ggufBytes({ meta: { 'general.architecture': 'flux', 'general.file_type': { u32: 7 } }, tensors: [{ name: 'double_blocks.0.img_attn.qkv.weight', dims: [3072, 9216] }] })));
    expect(ggufModel(mmproj!).kind).toBe('mmproj');
    expect(ggufModel(embed!).kind).toBe('embedding');
    expect(ggufModel(flux!).kind).toBe('diffusion');
  });
});

describe('quantFromName', () => {
  it('reads the quant from common GGUF file names', async () => {
    const { quantFromName } = await import('../src/library/gguf.ts');
    expect(quantFromName('Qwen3-8B-Q4_K_M.gguf')).toBe('Q4_K_M');
    expect(quantFromName('gemma-3-12b-it-IQ4_XS.gguf')).toBe('IQ4_XS');
    expect(quantFromName('flux1-dev-q8_0.gguf')).toBe('Q8_0');
    expect(quantFromName('model.BF16.gguf')).toBe('BF16');
    expect(quantFromName('my-model.gguf')).toBeNull();
  });
});

const QWEN3 = "{%- if tools %}<|im_start|>system\n# Tools\n{{- tools | tojson }}{%- endif %}{%- if enable_thinking is defined and enable_thinking is false %}<think>\n\n</think>{%- endif %}";
const GPT_OSS = "{%- if tools -%}{{- render_tools(tools) }}{%- endif -%}Reasoning: {{ reasoning_effort | default('medium') }}";
const PLAIN = "{% for message in messages %}<|im_start|>{{ message.role }}\n{{ message.content }}<|im_end|>\n{% endfor %}";

describe('templateCaps', () => {
  it('reads tools and thinking from real template shapes', () => {
    expect(templateCaps(QWEN3)).toEqual({ tools: true, thinking: true });
    expect(templateCaps(GPT_OSS)).toEqual({ tools: true, thinking: true });
    expect(templateCaps(PLAIN)).toEqual({ tools: false, thinking: false });
  });

  it('does not call a model thinking when its template only strips old think blocks', () => {
    const INSTRUCT_2507 = "{%- if '</think>' in content %}{%- set reasoning_content = content.split('</think>')[0].split('<think>')[-1] %}{%- endif %}{%- if add_generation_prompt %}{{- '<|im_start|>assistant\n' }}{%- endif %}";
    const THINKING_2507 = "{%- if '</think>' in content %}{%- set reasoning_content = '' %}{%- endif %}{%- if add_generation_prompt %}{{- '<|im_start|>assistant\n<think>\n' }}{%- endif %}";
    expect(templateCaps(INSTRUCT_2507).thinking).toBe(false);
    expect(templateCaps(THINKING_2507).thinking).toBe(true);
  });
});

describe('readGgufFrom', () => {
  it('reads a header over HTTP ranges', async () => {
    // A vocabulary big enough that the header spans several 1 MB reads.
    const bytes = ggufBytes({
      meta: { 'general.architecture': 'qwen3', 'qwen3.block_count': { u32: 28 }, 'tokenizer.ggml.model': 'gpt2', 'tokenizer.ggml.tokens': Array.from({ length: 200_000 }, (_, i) => `token-${i}`) },
      tensors: [{ name: 'token_embd.weight', dims: [1024, 200000] }],
    });
    const ranges: string[] = [];
    const fake = (async (_url: string, init?: RequestInit) => {
      const range = new Headers(init?.headers).get('range') ?? '';
      ranges.push(range);
      const [, a, b] = range.match(/^bytes=(\d+)-(\d+)$/)!;
      return new Response(bytes.slice(Number(a), Number(b) + 1), { status: 206 });
    }) as typeof fetch;
    const fromHttp = await readGgufFrom(httpRangeSource('https://x/f.gguf', fake));
    const fromFile = await readGguf(file('range.gguf', bytes));
    expect(fromHttp).not.toBeNull();
    expect(fromHttp!.meta).toEqual(fromFile!.meta);
    expect(fromHttp!.tensors).toEqual(fromFile!.tensors);
    expect(ranges[0]).toMatch(/^bytes=0-/);
    expect(ranges.length).toBeGreaterThan(1);
  });

  it('a failed range request reads as a cut-short file', async () => {
    const fake = (async () => new Response('nope', { status: 404 })) as typeof fetch;
    expect(await readGgufFrom(httpRangeSource('https://x/f.gguf', fake))).toBeNull();
  });
});
