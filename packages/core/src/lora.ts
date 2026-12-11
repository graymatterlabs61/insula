/**
 * LoRA files: read the safetensors header, tell which model family a LoRA was trained for, and pull
 * its trigger words. Only the header is read; the weights never are.
 */

import { UNFILTERED_NAME } from './safety.ts';

export type LoraArch = 'sd15' | 'sdxl' | 'flux' | 'flux2' | 'chroma' | 'zimage' | 'qwenimage' | 'wan' | 'krea2' | 'moss';

export interface SafetensorsHeader {
  metadata: Record<string, string>;
  tensors: string[];
  /** Shape of each tensor, outermost dimension first. */
  shapes: Record<string, number[]>;
}

/** Headers above this size are refused; real LoRA headers are well under it. */
export const MAX_HEADER_BYTES = 64 * 1024 * 1024;

/** Reads the 8-byte little-endian length and the JSON header that follows. Null if the bytes are not a safetensors header. */
export function parseSafetensorsHeader(buf: Uint8Array): SafetensorsHeader | null {
  if (buf.length < 8) return null;
  const n = new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getBigUint64(0, true);
  if (n <= 1n || n > BigInt(MAX_HEADER_BYTES) || Number(n) + 8 > buf.length) return null;
  let obj: unknown;
  try {
    obj = JSON.parse(new TextDecoder().decode(buf.subarray(8, 8 + Number(n))));
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const rec = obj as Record<string, unknown>;
  const meta: Record<string, string> = {};
  const raw = rec.__metadata__;
  if (raw && typeof raw === 'object') for (const [k, v] of Object.entries(raw)) if (typeof v === 'string') meta[k] = v;
  const tensors = Object.keys(rec).filter((k) => k !== '__metadata__');
  const shapes: Record<string, number[]> = {};
  for (const t of tensors) {
    const shape = (rec[t] as { shape?: unknown } | null)?.shape;
    if (Array.isArray(shape) && shape.every((n) => typeof n === 'number')) shapes[t] = shape as number[];
  }
  return { metadata: meta, tensors, shapes };
}

/** Byte count to read from the start of a file to get its whole header, or null if the first 8 bytes are not a length. */
export function headerLength(first8: Uint8Array): number | null {
  if (first8.length < 8) return null;
  const n = new DataView(first8.buffer, first8.byteOffset, 8).getBigUint64(0, true);
  return n <= 1n || n > BigInt(MAX_HEADER_BYTES) ? null : Number(n) + 8;
}

const FROM_TEXT: Array<[RegExp, LoraArch]> = [
  [/moss/i, 'moss'],
  [/flux[-._ ]?2|klein/i, 'flux2'],
  [/chroma/i, 'chroma'],
  [/flux/i, 'flux'],
  [/z[-_ ]?image/i, 'zimage'],
  [/qwen[-_ ]?image/i, 'qwenimage'],
  [/\bwan/i, 'wan'],
  [/krea/i, 'krea2'],
  [/xl/i, 'sdxl'],
  [/^sd_v1|stable-diffusion-v1|sd[-_ ]?1\.?5/i, 'sd15'],
];

function fromText(s: string | undefined): LoraArch | null {
  if (!s) return null;
  for (const [re, a] of FROM_TEXT) if (re.test(s)) return a;
  return null;
}

function fromTensors(t: string[]): LoraArch | null {
  const has = (re: RegExp) => t.some((k) => re.test(k));
  if (has(/lora_te2_|text_encoder_2|conditioner\.embedders\.1/)) return 'sdxl';
  if (has(/double_blocks|single_blocks|single_transformer_blocks/)) return 'flux';
  if (has(/\bblocks\.\d+\.cross_attn/) && has(/\bblocks\.\d+\.self_attn/)) return 'wan';
  // Krea 2: a text-fusion transformer, or single-stream blocks with gated attention (blocks.N.attn.gate / blocks_N_attn_gate).
  if (has(/text_fusion|txtfusion/) || has(/blocks[._]\d+[._]attn[._]gate/)) return 'krea2';
  // MOSS Image: layers.N.proj.{q,k,v,o,ffn_up_gate,ffn_down}.
  if (has(/layers[._]\d+[._]proj[._]ffn_up_gate/)) return 'moss';
  if (has(/lora_unet_input_blocks|lora_unet_output_blocks/)) return 'sdxl';
  if (has(/lora_unet_down_blocks|lora_te_text_model|unet\.down_blocks/)) return 'sd15';
  return null;
}

function triggers(meta: Record<string, string>): string[] {
  const phrase = meta['modelspec.trigger_phrase'] ?? meta.trigger;
  if (phrase) return phrase.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 8);
  const raw = meta.ss_tag_frequency;
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const counts = new Map<string, number>();
  if (parsed && typeof parsed === 'object') {
    for (const set of Object.values(parsed as Record<string, unknown>)) {
      if (!set || typeof set !== 'object') continue;
      for (const [tag, n] of Object.entries(set as Record<string, unknown>)) {
        const t = tag.trim();
        if (t && typeof n === 'number' && Number.isFinite(n)) counts.set(t, (counts.get(t) ?? 0) + n);
      }
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8).map(([t]) => t);
}

export function loraInfo(h: SafetensorsHeader): { arch: LoraArch | null; triggers: string[]; unfiltered: boolean } {
  const m = h.metadata;
  const arch = fromText(m['modelspec.architecture']) ?? fromText(m.ss_base_model_version) ?? fromText(m.base_model) ?? fromTensors(h.tensors);
  // ponytail: metadata text match, like model names; a renamed LoRA with clean metadata slips through.
  return { arch, triggers: triggers(m), unfiltered: UNFILTERED_NAME.test(JSON.stringify(m)) };
}

/** Catalog `arch` values to the LoRA family that fits them. */
export const MODEL_LORA_FAMILY: Record<string, LoraArch> = {
  sd15: 'sd15', sdxl: 'sdxl', flux: 'flux', chroma: 'chroma', flux2klein: 'flux2', zimage: 'zimage', qwenimage: 'qwenimage', wan14b: 'wan', wan5b: 'wan', krea2: 'krea2', 'moss-image': 'moss',
};

/** true: made for this model family. false: made for another one. null: cannot tell, allowed with a warning. */
export function loraCompatible(lora: LoraArch | null, modelArch: string | undefined): boolean | null {
  if (!lora || !modelArch) return null;
  const fam = MODEL_LORA_FAMILY[modelArch];
  if (!fam) return null;
  if (lora === fam) return lora === 'wan' ? null : true;
  if ((lora === 'flux' && fam === 'chroma') || (lora === 'chroma' && fam === 'flux')) return null;
  return false;
}

export const LORA_ARCH_LABEL: Record<LoraArch, string> = {
  sd15: 'SD 1.5', sdxl: 'SDXL', flux: 'Flux.1', flux2: 'Flux.2', chroma: 'Chroma', zimage: 'Z-Image', qwenimage: 'Qwen Image', wan: 'Wan', krea2: 'Krea 2', moss: 'MOSS Image',
};
