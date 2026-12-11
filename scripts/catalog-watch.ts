/**
 * Keeps the catalog current with new models. Run weekly by .github/workflows/catalog-watch.yml.
 * Usage: npm run catalog:watch -- archs    (writes catalog/engine/llm-archs.json for the pinned llama.cpp)
 *        npm run catalog:watch -- draft    (drafts catalog/<id>.yaml for new chat models; lists them in .catalog-watch/)
 *        npm run catalog:watch -- finish   (after catalog:sync: drops drafts that failed, writes .catalog-watch/pr.md)
 * HF_TOKEN, if set, is sent to Hugging Face only.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { runDraft, runFinish } from '../apps/server/src/catalog-watch.ts';
import { parseLlamaArchs } from '../apps/server/src/library/hf-models.ts';

const root = join(import.meta.dirname, '..');
const fail = (msg: string): never => {
  console.error(msg);
  process.exit(1);
};

const token = process.env.HF_TOKEN;
const hfFetch: typeof fetch = (input, init) =>
  fetch(input, token && String(input).startsWith('https://huggingface.co/') ? { ...init, headers: { ...(init?.headers as Record<string, string>), authorization: `Bearer ${token}` } } : init);

const write = async (path: string, text: string) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
};

async function archs() {
  const version: string = JSON.parse(readFileSync(join(root, 'engines.lock.json'), 'utf8')).engines.llama.version;
  const url = `https://raw.githubusercontent.com/ggml-org/llama.cpp/${version}/src/llama-arch.cpp`;
  const res = await fetch(url);
  if (!res.ok) fail(`${url}: HTTP ${res.status}`);
  const list = parseLlamaArchs(await res.text());
  if (!list.length) fail(`${url}: no architectures found`);
  writeFileSync(join(root, 'catalog', 'engine', 'llm-archs.json'), JSON.stringify({ version, archs: list }) + '\n');
  console.log(`llama.cpp ${version}: ${list.length} architectures`);
}

async function draft() {
  const { drafted } = await runDraft({ root, fetchImpl: hfFetch, writeFile: write, now: Date.now() });
  console.log(drafted.length ? `Drafted: ${drafted.join(', ')}` : 'Nothing new.');
}

async function finish() {
  const drafted = JSON.parse(await readFile(join(root, '.catalog-watch', 'drafted.json'), 'utf8'));
  const { added, dropped } = await runFinish({ root, drafted, rm: (p) => rm(p, { force: true }), writeFile: write });
  console.log(`Added: ${added.join(', ') || 'none'}`);
  for (const d of dropped) console.log(`Left out ${d.id}: ${d.reason}`);
}

const cmd = process.argv[2];
if (cmd === 'archs') await archs();
else if (cmd === 'draft') await draft();
else if (cmd === 'finish') await finish();
else fail(`Unknown command ${cmd ?? '(none)'}. Use: archs, draft or finish`);
