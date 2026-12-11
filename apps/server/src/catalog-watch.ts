/**
 * The weekly catalog watch (scripts/catalog-watch.ts, run by .github/workflows/catalog-watch.yml). Script-only code,
 * like catalog-feed.ts's publish half: the app never imports it.
 *
 * draft: new chat GGUFs from known quantizers (and OpenRouter launches) become catalog/<id>.yaml drafts.
 * finish: after catalog:sync pins them, drafts that failed are removed and the PR body is written.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';
import type { ModelManifest } from '@graymatterlabs/core';
import { loadCatalog } from './catalog.ts';
import { ggufModel, httpRangeSource, readGgufFrom, type GgufModel } from './library/gguf.ts';
import { HF_EXPAND, hfManifest, loadLlmArchs, type HfModel } from './library/hf-models.ts';

export const QUANTIZERS = ['unsloth', 'bartowski', 'ggml-org', 'lmstudio-community'];

export interface OpenRouterModel {
  id: string;
  created: number;
  hugging_face_id?: string | null;
}

export interface Drafted {
  id: string;
  downloads?: number;
}

const DAY = 86_400_000;
const HF = 'https://huggingface.co/api/models';
const EXPAND = HF_EXPAND.map((f) => `expand[]=${f}`).join('&');
const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9.-]/g, '-');

/**
 * New, runnable, not-yet-listed chat repos from the known quantizers, one per model, at most `max`. `taken` holds
 * draft ids already used (catalog ids and file names); those are skipped before they count toward the cap.
 */
export function pickCandidates(o: { listings: HfModel[]; archs: Set<string>; catalogRepos: Set<string>; taken?: Set<string>; ignore: Set<string>; now: number; max?: number }): HfModel[] {
  const ignore = new Set([...o.ignore].map((x) => x.toLowerCase()));
  const seen = new Set(o.taken);
  const out: HfModel[] = [];
  for (const l of o.listings) {
    if (out.length >= (o.max ?? 5)) break;
    if (!QUANTIZERS.includes(l.id.split('/')[0].toLowerCase())) continue;
    if (!(o.now - Date.parse(l.createdAt ?? '') <= 30 * DAY)) continue;
    if (!o.archs.has(l.gguf?.architecture ?? '') || (l.gguf?.total ?? Infinity) > 40e9) continue;
    if (o.catalogRepos.has(l.id) || ignore.has(l.id.toLowerCase())) continue;
    const m = hfManifest(l);
    if (!m || seen.has(slug(m.name))) continue;
    seen.add(slug(m.name));
    out.push(l);
  }
  return out;
}

/** Model names of open models OpenRouter added in the last 30 days: the launch-day signal. */
export function openRouterSearches(models: OpenRouterModel[], now: number): string[] {
  const names = models.filter((m) => m.hugging_face_id && now / 1000 - m.created <= 30 * 86_400).map((m) => m.hugging_face_id!.split('/').pop()!);
  return [...new Set(names)];
}

/** A catalog YAML draft from an Untested manifest: real id and folder, Q4_K_M and Q8_0, shape from the header, no pins (catalog:sync adds them). */
export function draftYaml(m: ModelManifest, shape: GgufModel | null): string {
  const id = slug(m.name);
  const llm = m.llm!;
  const ctxMax = shape?.ctxMax ?? llm.ctx_max;
  const draft = {
    ...m,
    id,
    description: `Drafted by catalog-watch from ${m.source}. Check before merging.`,
    tasks: ['chat', ...(shape?.thinking ? ['reasoning'] : []), ...(shape?.tools ? ['tools'] : [])],
    llm: { ...llm, n_layers: shape?.layers ?? llm.n_layers, n_kv_heads: shape?.headsKv ?? llm.n_kv_heads, head_dim: shape?.headDim ?? llm.head_dim, ctx_max: ctxMax, ctx_default: Math.min(ctxMax, 16384) },
    variants: m.variants
      .filter((v) => v.id === 'q4_k_m' || v.id === 'q8_0')
      .map((v) => ({ ...v, files: v.files.map(({ bytes: _bytes, ...f }) => ({ ...f, dest: `llm/${id}` })) })),
    tags: [],
  };
  return stringify(draft, { lineWidth: 0 });
}

/** Engine recipes no catalog model uses. Checkpoint, inpainting, ControlNet and edit recipes are reached through other models. */
export function missingRecipes(recipes: string[], catalog: ModelManifest[]): string[] {
  const used = new Set(catalog.map((m) => m.sd?.recipe).filter(Boolean));
  return recipes.filter((r) => !used.has(r) && !/-(checkpoint|inpainting|controlnet|edit)$/.test(r));
}

const gb = (b: number) => `${(b / 1e9).toFixed(1)} GB`;

export function prBody(added: ModelManifest[], dropped: { id: string; reason: string }[], downloads: Record<string, number> = {}): string {
  const rows = added.map((m) => {
    const q4 = m.variants.find((v) => v.id === 'q4_k_m') ?? m.variants[0];
    const size = q4 ? gb(q4.files.reduce((s, f) => s + f.bytes, 0)) : '—';
    const licence = m.license.id === 'unknown' ? 'unknown (none on the model card, check)' : m.license.id;
    return `| ${m.name} | ${size} | ${m.params_b}B | ${downloads[m.id]?.toLocaleString('en-US') ?? '—'} | ${licence} | [${m.source.replace('https://huggingface.co/', '')}](${m.source}) |`;
  });
  return [
    'New chat models found by the weekly catalog watch. Each file is pinned and hash-checked by `catalog:sync`.',
    'Check the name, publisher, description and licence, then merge. Merging signs and publishes the list.',
    '',
    '| Model | Size (Q4_K_M) | Params | Downloads | Licence | Link |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows,
    '',
    ...(dropped.length ? ['**Left out**', '', ...dropped.map((d) => `- \`${d.id}\`: ${d.reason}`), ''] : []),
    'To keep a model from coming back, add its repo to `catalog/watch-ignore.txt`.',
    '',
  ].join('\n');
}

/** Body of the "Engine supports, catalog lacks" issue; empty when there is nothing to list. */
export function issueBody(missing: string[]): string {
  if (!missing.length) return '';
  return [
    'The image and video engine can run these recipes (`catalog/engine/sd-recipes.json`), but no catalog file uses them.',
    'Each needs a YAML written by hand: the file choices need judgement.',
    '',
    ...missing.map((r) => `- [ ] \`${r}\``),
    '',
    '_Updated weekly by catalog-watch._',
    '',
  ].join('\n');
}

const repoSet = (catalog: ModelManifest[]) => new Set(catalog.flatMap((m) => [...m.common_files, ...m.variants.flatMap((v) => v.files)].map((f) => f.repo)));
const readIgnore = (path: string) =>
  new Set(existsSync(path) ? readFileSync(path, 'utf8').split(/\r?\n/).map((l) => l.replace(/#.*/, '').trim()).filter(Boolean) : []);

export async function runDraft(d: { root: string; fetchImpl: typeof fetch; writeFile: (path: string, text: string) => Promise<void>; now: number }): Promise<{ drafted: string[] }> {
  const catalogDir = join(d.root, 'catalog');
  const { manifests } = await loadCatalog(catalogDir);
  const get = async (url: string): Promise<unknown> => {
    try {
      const r = await d.fetchImpl(url, { signal: AbortSignal.timeout(30_000) });
      return r.ok ? await r.json() : null;
    } catch {
      return null;
    }
  };
  const list = (j: unknown) => (Array.isArray(j) ? (j as HfModel[]) : []);

  // OpenRouter launches first, then each quantizer's trending list, interleaved by rank.
  const listings: HfModel[] = [];
  const or = (await get('https://openrouter.ai/api/v1/models')) as { data?: OpenRouterModel[] } | null;
  for (const name of openRouterSearches(Array.isArray(or?.data) ? or.data : [], d.now)) {
    for (const q of QUANTIZERS) listings.push(...list(await get(`${HF}?search=${encodeURIComponent(name)}&author=${q}&filter=gguf&sort=trendingScore&limit=5&${EXPAND}`)));
  }
  const trending = await Promise.all(QUANTIZERS.map(async (q) => list(await get(`${HF}?author=${q}&filter=gguf&sort=trendingScore&limit=30&${EXPAND}`))));
  for (let i = 0; i < 30; i++) for (const t of trending) if (t[i]) listings.push(t[i]);

  // Another quantizer's copy of a model the catalog already has gets the same id: never overwrite it.
  const taken = new Set([...manifests.flatMap((m) => [m.id, slug(m.name)]), ...readdirSync(catalogDir).filter((f) => f.endsWith('.yaml')).map((f) => f.slice(0, -5))]);
  const candidates = pickCandidates({
    listings, archs: loadLlmArchs(catalogDir), catalogRepos: repoSet(manifests), taken, ignore: readIgnore(join(catalogDir, 'watch-ignore.txt')), now: d.now,
  });
  const drafted: Drafted[] = [];
  for (const c of candidates) {
    const m = hfManifest(c)!;
    const id = slug(m.name);
    const file = (m.variants.find((v) => v.id === 'q4_k_m') ?? m.variants[0]).files[0];
    const header = await readGgufFrom(httpRangeSource(`https://huggingface.co/${c.id}/resolve/main/${file.path.split('/').map(encodeURIComponent).join('/')}`, d.fetchImpl));
    const shape = header ? ggufModel(header) : null;
    if (shape && shape.kind !== 'llm') continue;
    await d.writeFile(join(catalogDir, `${id}.yaml`), draftYaml(m, shape));
    drafted.push({ id, downloads: c.downloads });
  }

  const recipes = JSON.parse(readFileSync(join(catalogDir, 'engine', 'sd-recipes.json'), 'utf8')) as { recipes: { id: string }[] };
  await d.writeFile(join(d.root, '.catalog-watch', 'issue.md'), issueBody(missingRecipes(recipes.recipes.map((r) => r.id), manifests)));
  await d.writeFile(join(d.root, '.catalog-watch', 'drafted.json'), JSON.stringify(drafted));
  return { drafted: drafted.map((x) => x.id) };
}

export async function runFinish(d: {
  root: string;
  drafted: Drafted[];
  rm: (path: string) => Promise<void>;
  writeFile: (path: string, text: string) => Promise<void>;
}): Promise<{ added: string[]; dropped: { id: string; reason: string }[] }> {
  const catalogDir = join(d.root, 'catalog');
  const { manifests, errors } = await loadCatalog(catalogDir);
  const added: ModelManifest[] = [];
  const dropped: { id: string; reason: string }[] = [];
  for (const { id } of d.drafted) {
    const m = manifests.find((x) => x.id === id);
    const reason = !m
      ? (errors.find((e) => e.startsWith(`${id}.yaml:`))?.slice(id.length + 6) ?? 'failed the catalog schema')
      : !m.verified ? 'its files could not be pinned on Hugging Face (catalog:sync)' : null;
    if (reason) {
      await d.rm(join(catalogDir, `${id}.yaml`));
      dropped.push({ id, reason: reason.trim() });
    } else added.push(m!);
  }
  const downloads = Object.fromEntries(d.drafted.filter((x) => x.downloads !== undefined).map((x) => [x.id, x.downloads!]));
  await d.writeFile(join(d.root, '.catalog-watch', 'pr.md'), prBody(added, dropped, downloads));
  // The workflow stages only these, so other YAMLs catalog:sync touched never ride along.
  await d.writeFile(join(d.root, '.catalog-watch', 'kept.txt'), added.map((m) => `catalog/${m.id}.yaml\n`).join(''));
  return { added: added.map((m) => m.id), dropped };
}
