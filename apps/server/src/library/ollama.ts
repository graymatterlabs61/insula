import { opendir, readFile, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import type { LocalFile } from './scan.ts';

const MODEL = 'application/vnd.ollama.image.model';
const PROJECTOR = 'application/vnd.ollama.image.projector';

interface Layer {
  mediaType?: unknown;
  digest?: unknown;
}

/** "sha256:<64 hex>" to its blob path; anything else (a path, a short hash) is refused. */
function blob(dir: string, digest: unknown): string | null {
  const m = typeof digest === 'string' ? digest.match(/^sha256:([a-f0-9]{64})$/) : null;
  return m ? join(dir, 'blobs', `sha256-${m[1]}`) : null;
}

/** "registry.ollama.ai/library/qwen3/8b" to "qwen3:8b", the name Ollama shows. */
function refName(parts: string[]): string {
  const name = `${parts.slice(0, -1).join('/')}:${parts[parts.length - 1]}`;
  return name.replace(/^registry\.ollama\.ai\/library\//, '').replace(/^registry\.ollama\.ai\//, '');
}

/**
 * Ollama's models as chat-model files: each manifest under manifests/ points to a GGUF blob (and maybe a vision
 * projector). Blobs are used in place; Insula never copies or renames them.
 */
export async function readOllama(dir: string): Promise<LocalFile[]> {
  const manifests = join(dir, 'manifests');
  const out: LocalFile[] = [];
  const queue: { path: string; depth: number }[] = [{ path: manifests, depth: 0 }];
  let seen = 0;
  while (queue.length) {
    const { path, depth } = queue.shift()!;
    let handle;
    try {
      handle = await opendir(path);
    } catch {
      continue;
    }
    for await (const ent of handle) {
      if (++seen > 10000) return out;
      const full = join(path, ent.name);
      if (ent.isDirectory()) {
        if (depth < 5) queue.push({ path: full, depth: depth + 1 });
        continue;
      }
      if (!ent.isFile()) continue;
      let layers: Layer[];
      try {
        const s = await stat(full);
        if (s.size > 1_000_000) continue;
        const j = JSON.parse(await readFile(full, 'utf8')) as { layers?: unknown };
        if (!Array.isArray(j.layers)) continue;
        layers = j.layers as Layer[];
      } catch {
        continue;
      }
      const model = blob(dir, layers.find((l) => l.mediaType === MODEL)?.digest);
      if (!model) continue;
      try {
        const s = await stat(model);
        if (!s.isFile()) continue;
        const proj = blob(dir, layers.find((l) => l.mediaType === PROJECTOR)?.digest);
        const name = refName(relative(manifests, full).split(sep));
        out.push({
          root: dir, path: model, rel: `manifests/${name}`, name, size: s.size, mtimeMs: s.mtimeMs, category: 'llm', format: 'gguf', app: 'Ollama',
          ...(proj ? { mmproj: proj } : {}),
        });
      } catch {
        /* blob missing: the model was half-deleted */
      }
    }
  }
  return out;
}
