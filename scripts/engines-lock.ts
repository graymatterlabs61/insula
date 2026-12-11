/**
 * Pins the latest upstream engine releases into engines.lock.json, with SHA-256 digests from
 * the GitHub releases API (`asset.digest`). Upstream assets only: GML builds and hosts nothing.
 * Usage: npm run engines:lock   (set GITHUB_TOKEN to avoid rate limits)
 */
import { writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

type Asset = { name: string; browser_download_url: string; digest?: string | null };
const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'engines.lock.json');
const headers: Record<string, string> = { accept: 'application/vnd.github+json', ...(process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}) };

/** Asset-name patterns per machine key. First match wins. */
const PATTERNS: Record<'llama' | 'sd', Record<string, RegExp[]>> = {
// Anchored on the engine's own prefix: upstream also ships cudart-* runtime zips whose names contain the same
// platform words, and those hold DLLs, not the server binary.
  llama: {
    'windows-x64-cuda': [/^llama-.*bin-win-cuda-12[\d.]*-x64\.zip$/i, /^llama-.*bin-win-cuda.*-x64\.zip$/i],
    'windows-x64-vulkan': [/^llama-.*bin-win-vulkan-x64\.zip$/i],
    'windows-x64-cpu': [/^llama-.*bin-win-cpu-x64\.zip$/i],
    'windows-arm64-cpu': [/^llama-.*bin-win-cpu-arm64\.zip$/i],
    'macos-arm64-metal': [/^llama-.*bin-macos-arm64\.(zip|tar\.gz)$/i],
    'macos-x64-cpu': [/^llama-.*bin-macos-x64\.(zip|tar\.gz)$/i],
    'linux-x64-vulkan': [/^llama-.*bin-ubuntu-vulkan-x64\.(zip|tar\.gz)$/i],
    'linux-x64-cpu': [/^llama-.*bin-ubuntu-x64\.(zip|tar\.gz)$/i],
  },
  sd: {
    'windows-x64-cuda': [/^sd-.*win-cuda12-x64\.zip$/i, /^sd-.*win-cuda.*-x64\.zip$/i],
    'windows-x64-vulkan': [/^sd-.*win-vulkan-x64\.zip$/i],
    'windows-x64-cpu': [/^sd-.*win-cpu-x64\.zip$/i, /^sd-.*win-avx2-x64\.zip$/i],
    'macos-arm64-metal': [/^sd-.*darwin.*arm64\.zip$/i, /^sd-.*macos.*arm64\.zip$/i],
    'linux-x64-vulkan': [/^sd-.*linux.*x86_64-vulkan\.zip$/i],
    'linux-x64-cpu': [/^sd-.*linux-ubuntu-[\d.]+-x86_64\.zip$/i],
  },
};

/** CUDA runtime DLLs to unpack next to the Windows CUDA binary. */
const EXTRAS: Record<'llama' | 'sd', Record<string, RegExp>> = {
  llama: { 'windows-x64-cuda': /^cudart-llama-.*win-cuda-12[\d.]*-x64\.zip$/i },
  sd: { 'windows-x64-cuda': /^cudart-sd-.*win-cu12-x64\.zip$/i },
};

/** Newest release that carries platform binaries. Not /releases/latest: since late 2026 llama.cpp's "latest" is an
 * app release with no binaries, and the per-build bNNNN binaries ship as pre-releases. */
async function latest(repo: string): Promise<{ tag: string; assets: Asset[] }> {
  const r = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=30`, { headers });
  if (!r.ok) throw new Error(`${repo}: ${r.status} ${await r.text()}`);
  const list = (await r.json()) as { tag_name: string; draft: boolean; published_at: string; assets: Asset[] }[];
  // Skip builds under 6 hours old: CI may still be uploading their binaries.
  const settled = (x: { published_at: string }) => Date.now() - Date.parse(x.published_at) > 6 * 3600_000;
  const rel = list.find((x) => !x.draft && settled(x) && x.assets.some((a) => /\.(zip|tar\.gz)$/i.test(a.name)));
  if (!rel) throw new Error(`${repo}: no release with binaries in the last 30`);
  return { tag: rel.tag_name, assets: rel.assets };
}

const toLock = (a: Asset) => ({ name: a.name, url: a.browser_download_url, sha256: a.digest?.startsWith('sha256:') ? a.digest.slice(7) : null });

const engines: Record<string, unknown> = {};
for (const [engine, repo] of [['llama', 'ggml-org/llama.cpp'], ['sd', 'leejet/stable-diffusion.cpp']] as const) {
  const rel = await latest(repo);
  const assets: Record<string, unknown> = {};
  const extras: Record<string, unknown[]> = {};
  for (const [key, pats] of Object.entries(PATTERNS[engine])) {
    const a = pats.map((p) => rel.assets.find((x) => p.test(x.name))).find(Boolean);
    if (a) assets[key] = toLock(a);
    else console.warn(`  ${engine}: no asset for ${key} in ${rel.tag} (users on that platform set a custom binary path)`);
    const xp = EXTRAS[engine][key];
    if (a && xp) {
      const x = rel.assets.find((y) => xp.test(y.name));
      if (x) extras[key] = [toLock(x)];
      else throw new Error(`${engine}: ${key} needs its CUDA runtime zip and ${rel.tag} has none matching ${xp}`);
    }
  }
  engines[engine] = { version: rel.tag, repo, assets, extras };
  console.log(`${engine}: ${rel.tag}, ${Object.keys(assets).length} platform builds`);
}
await writeFile(out, JSON.stringify({ generatedAt: new Date().toISOString(), engines }, null, 2) + '\n');
console.log(`wrote ${out}`);
