/**
 * Fills `bytes` and `sha256` for every file in catalog/*.yaml from the Hugging Face API
 * (tree listing: `size` and `lfs.oid`), and sets `verified: true` when every file resolved.
 * Usage: npm run catalog:sync [-- --check]   (--check fails if anything is stale, for CI)
 */
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, dirname, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDocument, YAMLSeq, YAMLMap } from 'yaml';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'catalog');
const check = process.argv.includes('--check');
const token = process.env.HF_TOKEN;

type TreeEntry = { type: string; path: string; size?: number; lfs?: { oid: string; size: number } };
const cache = new Map<string, Promise<TreeEntry[]>>();

const shas = new Map<string, Promise<string | null>>();
/** Commit SHA of a repo's main branch, so downloads stay pinned to the exact files the catalog was checked against. */
function commitSha(repo: string): Promise<string | null> {
  if (!shas.has(repo)) {
    shas.set(
      repo,
      fetch(`https://huggingface.co/api/models/${repo}/revision/main`, { headers: token ? { authorization: `Bearer ${token}` } : {} })
        .then(async (r) => (r.ok ? ((await r.json()) as { sha?: string }).sha ?? null : null))
        .catch(() => null),
    );
  }
  return shas.get(repo)!;
}

function listDir(repo: string, dir: string, revision = 'main'): Promise<TreeEntry[]> {
  const key = `${repo}@${revision}:${dir}`;
  if (!cache.has(key)) {
    const url = `https://huggingface.co/api/models/${repo}/tree/${revision}${dir ? '/' + dir.split('/').map(encodeURIComponent).join('/') : ''}`;
    cache.set(
      key,
      fetch(url, { headers: token ? { authorization: `Bearer ${token}` } : {} }).then(async (r) => {
        if (!r.ok) throw new Error(`${r.status} ${url}`);
        return (await r.json()) as TreeEntry[];
      }),
    );
  }
  return cache.get(key)!;
}

let stale = 0;
let failed = 0;
for (const name of (await readdir(root)).filter((f) => f.endsWith('.yaml')).sort()) {
  const path = join(root, name);
  const doc = parseDocument(await readFile(path, 'utf8'));
  const fileNodes: YAMLMap[] = [];
  const common = doc.get('common_files') as YAMLSeq | undefined;
  for (const n of common?.items ?? []) fileNodes.push(n as YAMLMap);
  for (const v of (doc.get('variants') as YAMLSeq).items as YAMLMap[]) {
    for (const n of (v.get('files') as YAMLSeq).items) fileNodes.push(n as YAMLMap);
  }
  let allOk = true;
  for (const f of fileNodes) {
    const repo = String(f.get('repo'));
    const p = String(f.get('path'));
    if (!f.get('revision')) {
      const pinned = await commitSha(repo);
      if (pinned) {
        f.set('revision', pinned);
        stale++;
      }
    }
    const rev = f.get('revision') ? String(f.get('revision')) : 'main';
    try {
      const entries = await listDir(repo, posix.dirname(p) === '.' ? '' : posix.dirname(p), rev);
      const e = entries.find((x) => x.path === p);
      if (!e) throw new Error(`not found: ${repo}/${p}`);
      const bytes = e.lfs?.size ?? e.size ?? 0;
      const sha = e.lfs?.oid;
      if (f.get('bytes') !== bytes || (sha && f.get('sha256') !== sha)) {
        stale++;
        f.set('bytes', bytes);
        if (sha) f.set('sha256', sha);
      }
    } catch (err) {
      allOk = false;
      failed++;
      console.error(`  ${name}: ${(err as Error).message}`);
    }
  }
  if (doc.get('verified') !== allOk) {
    stale++;
    doc.set('verified', allOk);
  }
  if (!check) await writeFile(path, doc.toString({ lineWidth: 0 }));
  console.log(`${allOk ? 'ok ' : 'ERR'} ${name}`);
}
console.log(`${stale} field(s) ${check ? 'stale' : 'updated'}, ${failed} file(s) unresolved`);
if (check && (stale || failed)) process.exit(1);
