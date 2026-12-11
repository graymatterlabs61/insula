import { open, type FileHandle } from 'node:fs/promises';

export type GgufValue = string | number | boolean | number[] | string[];

export interface GgufFile {
  version: number;
  /** Scalars and arrays of up to 64 entries. */
  meta: Record<string, GgufValue>;
  /** Lengths of the arrays too long to keep (tokenizer vocabularies and such). */
  arrays: Record<string, number>;
  /** Tensor names and shapes, outermost dimension first (PyTorch order). */
  tensors: { name: string; shape: number[] }[];
}

const SMALL_ARRAY = 64;
const CHUNK = 1 << 20;

class Truncated extends Error {}

/** Where header bytes come from. A FileHandle already fits; httpRangeSource reads a file on a server. */
export type GgufSource = { read(buffer: Uint8Array, offset: number, length: number, position: number): Promise<{ bytesRead: number }> };

/** Reads a remote file with HTTP Range requests, one per chunk, so only the header is fetched. Any failure reads as end of file. */
export function httpRangeSource(url: string, fetchImpl: typeof fetch = fetch): GgufSource {
  return {
    async read(buffer, offset, length, position) {
      try {
        const r = await fetchImpl(url, { headers: { range: `bytes=${position}-${position + length - 1}` }, signal: AbortSignal.timeout(30_000) });
        if (r.status !== 206 && r.status !== 200) return { bytesRead: 0 };
        // A server that ignores Range sends the whole file from byte 0, which is only right for the first read.
        if (r.status === 200 && position !== 0) return { bytesRead: 0 };
        const got = new Uint8Array(await r.arrayBuffer()).subarray(0, length);
        buffer.set(got, offset);
        return { bytesRead: got.length };
      } catch {
        return { bytesRead: 0 };
      }
    },
  };
}

/** Reads a file forward in 1 MB chunks, so a 300 000-entry vocabulary costs a few reads, not 300 000. */
class Reader {
  private buf = new Uint8Array(0);
  private at = 0;
  private pos = 0;
  total = 0;

  constructor(private src: GgufSource, private limit: number) {}

  private async need(n: number) {
    if (this.at + n <= this.buf.length) return;
    const rest = this.buf.subarray(this.at);
    const want = Math.max(n, CHUNK);
    if (this.total + want > this.limit + CHUNK) throw new Truncated('header too large');
    const next = new Uint8Array(rest.length + want);
    next.set(rest);
    const { bytesRead } = await this.src.read(next, rest.length, want, this.pos);
    this.pos += bytesRead;
    this.total += bytesRead;
    this.buf = next.subarray(0, rest.length + bytesRead);
    this.at = 0;
    if (this.buf.length < n) throw new Truncated('file ends early');
  }
  private view(n: number) {
    const v = new DataView(this.buf.buffer, this.buf.byteOffset + this.at, n);
    this.at += n;
    return v;
  }
  async u8() {
    await this.need(1);
    return this.view(1).getUint8(0);
  }
  async u32() {
    await this.need(4);
    return this.view(4).getUint32(0, true);
  }
  async u64() {
    await this.need(8);
    const n = this.view(8).getBigUint64(0, true);
    if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw new Truncated('count too large');
    return Number(n);
  }
  async bytes(n: number) {
    await this.need(n);
    const b = this.buf.subarray(this.at, this.at + n);
    this.at += n;
    return b;
  }
  async str() {
    const n = await this.u64();
    if (n > 64 * 1024 * 1024) throw new Truncated('string too long');
    return new TextDecoder().decode(await this.bytes(n));
  }
  async skip(n: number) {
    while (n > 0) {
      const step = Math.min(n, CHUNK);
      await this.need(step);
      this.at += step;
      n -= step;
    }
  }
}

const SIZE: Record<number, number> = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };

async function scalar(r: Reader, type: number): Promise<string | number | boolean> {
  switch (type) {
    case 0: return r.u8();
    case 1: return ((await r.u8()) << 24) >> 24;
    case 2: case 3: {
      const b = await r.bytes(2);
      const v = new DataView(b.buffer, b.byteOffset, 2);
      return type === 2 ? v.getUint16(0, true) : v.getInt16(0, true);
    }
    case 4: return r.u32();
    case 5: return (await r.u32()) | 0;
    case 6: {
      const b = await r.bytes(4);
      return new DataView(b.buffer, b.byteOffset, 4).getFloat32(0, true);
    }
    case 7: return (await r.u8()) !== 0;
    case 8: return r.str();
    case 10: return r.u64();
    case 11: {
      const b = await r.bytes(8);
      return Number(new DataView(b.buffer, b.byteOffset, 8).getBigInt64(0, true));
    }
    case 12: {
      const b = await r.bytes(8);
      return new DataView(b.buffer, b.byteOffset, 8).getFloat64(0, true);
    }
    default: throw new Truncated(`unknown value type ${type}`);
  }
}

/**
 * Reads a GGUF file's metadata and tensor list without reading its weights. Null when the file is not GGUF v2 or v3,
 * or its header is cut short or larger than maxBytes.
 */
export async function readGguf(path: string, o: { maxBytes?: number; maxTensors?: number } = {}): Promise<GgufFile | null> {
  let fh: FileHandle | undefined;
  try {
    fh = await open(path, 'r');
    return await readGgufFrom(fh, o);
  } catch {
    return null;
  } finally {
    await fh?.close();
  }
}

/** readGguf for any byte source: a file handle, or httpRangeSource for a file on Hugging Face. */
export async function readGgufFrom(src: GgufSource, o: { maxBytes?: number; maxTensors?: number } = {}): Promise<GgufFile | null> {
  try {
    const r = new Reader(src, o.maxBytes ?? 128 * 1024 * 1024);
    const magic = new TextDecoder().decode(await r.bytes(4));
    if (magic !== 'GGUF') return null;
    const version = await r.u32();
    if (version !== 2 && version !== 3) return null;
    const nTensors = await r.u64();
    const nKv = await r.u64();
    const meta: GgufFile['meta'] = {};
    const arrays: GgufFile['arrays'] = {};
    for (let i = 0; i < nKv; i++) {
      const key = await r.str();
      const type = await r.u32();
      if (type !== 9) {
        meta[key] = await scalar(r, type);
        continue;
      }
      const inner = await r.u32();
      const n = await r.u64();
      if (n <= SMALL_ARRAY && inner !== 9) {
        const vals: (string | number | boolean)[] = [];
        for (let j = 0; j < n; j++) vals.push(await scalar(r, inner));
        meta[key] = vals as number[] | string[];
        continue;
      }
      arrays[key] = n;
      if (inner === 8) for (let j = 0; j < n; j++) await r.skip(await r.u64());
      else if (SIZE[inner]) await r.skip(n * SIZE[inner]);
      else throw new Truncated('nested arrays are not supported');
    }
    const tensors: GgufFile['tensors'] = [];
    const keep = Math.min(nTensors, o.maxTensors ?? 4096);
    for (let i = 0; i < keep; i++) {
      const name = await r.str();
      const nd = await r.u32();
      if (nd > 8) return null;
      const dims: number[] = [];
      for (let j = 0; j < nd; j++) dims.push(await r.u64());
      await r.u32();
      await r.u64();
      tensors.push({ name, shape: dims.reverse() });
    }
    return { version, meta, arrays, tensors };
  } catch {
    return null;
  }
}

/** GGUF general.file_type values (llama.cpp's llama_ftype) as quant names. */
const FTYPE: Record<number, string> = {
  0: 'F32', 1: 'F16', 2: 'Q4_0', 3: 'Q4_1', 7: 'Q8_0', 8: 'Q5_0', 9: 'Q5_1', 10: 'Q2_K', 11: 'Q3_K_S', 12: 'Q3_K_M', 13: 'Q3_K_L',
  14: 'Q4_K_S', 15: 'Q4_K_M', 16: 'Q5_K_S', 17: 'Q5_K_M', 18: 'Q6_K', 19: 'IQ2_XXS', 20: 'IQ2_XS', 21: 'Q2_K_S', 22: 'IQ3_XS',
  23: 'IQ3_XXS', 24: 'IQ1_S', 25: 'IQ4_NL', 26: 'IQ3_S', 27: 'IQ3_M', 28: 'IQ2_S', 29: 'IQ2_M', 30: 'IQ4_XS', 31: 'IQ1_M',
  32: 'BF16', 36: 'TQ1_0', 37: 'TQ2_0', 38: 'MXFP4',
};

/** Quant name from a file name, for files whose header does not say. */
export function quantFromName(name: string): string | null {
  const m = name.match(/(?:^|[-_.])((?:IQ|Q)\d_(?:K_[SML]|K|\d|XXS|XS|S|M|NL)|BF16|F16|F32|MXFP4)(?=[-_.]|$)/i);
  return m ? m[1].toUpperCase() : null;
}

export interface GgufModel {
  kind: 'llm' | 'mmproj' | 'embedding' | 'diffusion' | 'other';
  arch: string;
  name: string | null;
  sizeLabel: string | null;
  quant: string | null;
  layers: number | null;
  ctxMax: number | null;
  headsKv: number | null;
  headDim: number | null;
  experts: number | null;
  expertsUsed: number | null;
  /** False means llama-server falls back to a generic chat format. */
  chatTemplate: boolean;
  /** The chat template takes a tool list, so the model can call tools. */
  tools: boolean;
  /** The chat template has a reasoning block or switch. */
  thinking: boolean;
}

/**
 * What a chat template supports, read from its text: a `tools` variable, and thinking. A model thinks when the
 * template has a thinking switch or opens a think block in the generation prompt. Templates that only strip think
 * blocks out of past messages (Qwen3 Instruct 2507) do not count.
 */
export function templateCaps(template: string): { tools: boolean; thinking: boolean } {
  const gen = template.lastIndexOf('add_generation_prompt');
  return {
    tools: /\btools\b/.test(template),
    thinking: /enable_thinking|reasoning_effort/.test(template) || (gen >= 0 && template.slice(gen).includes('<think>')),
  };
}

const DIFFUSION_ARCHS = new Set(['flux', 'sd1', 'sd2', 'sdxl', 'sd3', 'aura', 'hidream', 'wan', 'ltxv', 'hyvid', 'cosmos', 'lumina2', 'qwen_image', 'chroma']);

/** What a GGUF file holds, and the shape numbers Insula needs to grade a chat model. */
export function ggufModel(g: GgufFile): GgufModel {
  const m = g.meta;
  const arch = String(m['general.architecture'] ?? '');
  const num = (k: string): number | null => {
    const v = m[`${arch}.${k}`];
    if (typeof v === 'number') return v;
    if (Array.isArray(v) && v.length && typeof v[0] === 'number') return Math.max(...(v as number[]));
    return null;
  };
  const str = (k: string) => (typeof m[k] === 'string' && (m[k] as string).trim() ? (m[k] as string).trim() : null);
  const ft = typeof m['general.file_type'] === 'number' ? FTYPE[m['general.file_type'] as number] ?? null : null;
  let kind: GgufModel['kind'] = 'other';
  if (m['general.type'] === 'mmproj' || arch === 'clip') kind = 'mmproj';
  else if (m[`${arch}.pooling_type`] !== undefined || /bert|t5encoder/.test(arch)) kind = 'embedding';
  else if (m['tokenizer.ggml.model'] !== undefined) kind = 'llm';
  else if (DIFFUSION_ARCHS.has(arch) || g.tensors.some((t) => /^(double_blocks|input_blocks|joint_blocks|transformer_blocks|blocks)\.0\./.test(t.name))) kind = 'diffusion';
  const heads = num('attention.head_count');
  const embd = num('embedding_length');
  return {
    kind,
    arch,
    name: str('general.name'),
    sizeLabel: str('general.size_label'),
    quant: ft,
    layers: num('block_count'),
    ctxMax: num('context_length'),
    headsKv: num('attention.head_count_kv') ?? heads,
    headDim: num('attention.key_length') ?? (heads && embd ? Math.round(embd / heads) : null),
    experts: num('expert_count'),
    expertsUsed: num('expert_used_count'),
    chatTemplate: typeof m['tokenizer.chat_template'] === 'string',
    ...(typeof m['tokenizer.chat_template'] === 'string' ? templateCaps(m['tokenizer.chat_template']) : { tools: false, thinking: false }),
  };
}
