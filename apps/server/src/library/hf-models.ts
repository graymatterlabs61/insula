import { existsSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { UNFILTERED_NAME, type ModelManifest } from '@graymatterlabs/core';
import { quantFromName } from './gguf.ts';

/** One repo from https://huggingface.co/api/models with the HF_EXPAND fields (checked against the live API 2026-12-11). */
export interface HfModel {
  id: string;
  gated?: boolean | string;
  downloads?: number;
  createdAt?: string;
  gguf?: { total?: number; architecture?: string; context_length?: number; chat_template?: string };
  siblings?: { rfilename: string }[];
  cardData?: { license?: string };
  tags?: string[];
}

/** Fields asked for with expand[]=…, so one listing call carries everything hfManifest needs. */
export const HF_EXPAND = ['gguf', 'siblings', 'gated', 'createdAt', 'downloads', 'cardData', 'tags'];

/** The quants offered for a repo, best first. */
export const HF_QUANTS = ['Q8_0', 'Q6_K', 'Q4_K_M'] as const;
type HfQuant = (typeof HF_QUANTS)[number];

const QUALITY: Record<HfQuant, number> = { Q8_0: 95, Q6_K: 90, Q4_K_M: 72 };
const BPW: Record<HfQuant, number> = { Q8_0: 8.5, Q6_K: 6.56, Q4_K_M: 4.85 };
const SPLIT = /-\d{5}-of-\d{5}\.gguf$/i;

/** Each offered quant's file in the repo: single .gguf files only, no split parts, no vision projectors. */
export function hfQuantFiles(m: HfModel): Partial<Record<HfQuant, string>> {
  const out: Partial<Record<HfQuant, string>> = {};
  for (const { rfilename: path } of m.siblings ?? []) {
    const name = posix.basename(path);
    if (!/\.gguf$/i.test(name) || SPLIT.test(name) || /mmproj/i.test(name)) continue;
    const q = quantFromName(name) as HfQuant | null;
    if (q && (HF_QUANTS as readonly string[]).includes(q) && !out[q]) out[q] = path;
  }
  return out;
}

/**
 * An Insula manifest for a Hugging Face GGUF repo, or null when Insula can't offer it: gated, no size, no single-file
 * quant, or no chat template. Without a template the repo is not a chat model (TTS parts, LoRA adapters), or Hugging
 * Face summarized a side file and the size is wrong.
 */
export function hfManifest(m: HfModel): ModelManifest | null {
  const total = m.gguf?.total;
  if (m.gated || !total || !m.gguf?.chat_template) return null;
  const files = hfQuantFiles(m);
  const quants = HF_QUANTS.filter((q) => files[q]);
  if (!quants.length) return null;
  const [owner, repo = owner] = m.id.split('/');
  const slug = 'hf-' + m.id.toLowerCase().replace('/', '--').replace(/[^a-z0-9.-]/g, '-');
  const ctxMax = m.gguf?.context_length ?? 8192;
  const active = repo.match(/-A(\d+(?:\.\d+)?)B/i);
  const url = `https://huggingface.co/${m.id}`;
  return {
    id: slug,
    // ponytail: bartowski names repos <Org>_<Model>-GGUF; other quantizers drop the org.
    name: (owner.toLowerCase() === 'bartowski' ? repo.replace(/^[^_]+_/, '') : repo).replace(/-GGUF$/i, ''),
    publisher: owner,
    description: 'From Hugging Face. Not checked by Insula.',
    modality: 'llm',
    tasks: ['chat'],
    engine: 'llama',
    status: 'ready',
    // ponytail: shape unknown until the header is read; same fallback as local-models.ts.
    llm: { n_layers: 32, n_kv_heads: 8, head_dim: 128, ctx_max: ctxMax, ctx_default: Math.min(ctxMax, 16384), ...(active ? { active_params_b: Number(active[1]) } : {}) },
    params_b: Math.round((total / 1e9) * 100) / 100,
    content: UNFILTERED_NAME.test([m.id, ...(m.tags ?? [])].join(' ')) || m.tags?.includes('not-for-all-audiences') ? 'unfiltered' : 'unknown',
    license: { id: m.cardData?.license ?? 'unknown', url, commercial_use: 'conditional', outputs_commercial: 'conditional' },
    gated: false,
    source: url,
    common_files: [],
    variants: quants.map((q) => ({
      id: q.toLowerCase(),
      label: q,
      quality: QUALITY[q],
      files: [{ role: 'model', repo: m.id, path: files[q]!, bytes: Math.round((total * BPW[q]) / 8), dest: `llm/${slug}` }],
    })),
    tags: ['untested'],
    verified: false,
  };
}

/** Architecture names llama.cpp knows, from the `{ LLM_ARCH_X, "name" }` table in src/llama-arch.cpp. */
export function parseLlamaArchs(src: string): string[] {
  return [...new Set([...src.matchAll(/\{\s*LLM_ARCH_\w+\s*,\s*"([^"]+)"\s*\}/g)].map((x) => x[1]))].sort();
}

/** The pinned llama.cpp's architectures (catalog/engine/llm-archs.json); empty when the file is missing. */
export function loadLlmArchs(catalogDir: string): Set<string> {
  const p = join(catalogDir, 'engine', 'llm-archs.json');
  if (!existsSync(p)) return new Set();
  return new Set((JSON.parse(readFileSync(p, 'utf8')) as { archs: string[] }).archs);
}
