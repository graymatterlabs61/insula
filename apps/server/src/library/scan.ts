import { opendir, realpath, stat } from 'node:fs/promises';
import { basename, join, relative, resolve, sep, posix } from 'node:path';
import { classifyPath, type Category, type FileFormat, type ModelManifest } from '@graymatterlabs/core';

export interface LocalFile {
  root: string;
  path: string;
  rel: string;
  name: string;
  size: number;
  mtimeMs: number;
  category: Category;
  format: FileFormat;
  /** The app whose folder holds the file, for files found in other apps' folders. */
  app?: string;
  /** Ollama models: the vision projector blob that goes with this model. */
  mmproj?: string;
}

/** A folder to scan. A bare string is a folder whose files name their own category. */
export interface RootSpec {
  path: string;
  /** Files whose path names no category get this one. */
  category?: Category;
  /** Only these formats count. */
  only?: FileFormat[];
  app?: string;
}

export interface Skipped {
  path: string;
  reason: 'loop' | 'depth' | 'limit' | 'unreadable';
}

export interface ScanResult {
  files: LocalFile[];
  skipped: Skipped[];
}

const SKIP_DIRS = new Set(['node_modules', '.git', '__pycache__', '.cache', '.venv', 'venv', '.trash', '$recycle.bin']);

/**
 * Walk model roots breadth-first. Never follows a directory twice (symlink loops), stops at
 * maxDepth and maxFiles, and records everything it skipped so the UI can say so.
 */
export async function scanRoots(
  roots: (string | RootSpec)[],
  o: { maxFiles?: number; maxDepth?: number; maxEntries?: number; timeBudgetMs?: number; signal?: AbortSignal } = {},
): Promise<ScanResult> {
  const maxFiles = o.maxFiles ?? 50000;
  const maxDepth = o.maxDepth ?? 8;
  // Every directory entry counts, model or not: a folder of a million thumbnails must not hang the scan.
  const maxEntries = o.maxEntries ?? 200000;
  const deadline = Date.now() + (o.timeBudgetMs ?? 60000);
  const files: LocalFile[] = [];
  const skipped: Skipped[] = [];
  const seen = new Set<string>();
  let limited = false;
  let entries = 0;

  for (const spec of roots.map((r) => (typeof r === 'string' ? { path: r } : r))) {
    const root = spec.path;
    let real: string;
    try {
      real = await realpath(root);
    } catch {
      skipped.push({ path: root, reason: 'unreadable' });
      continue;
    }
    if (seen.has(real)) continue;
    seen.add(real);
    const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
    while (queue.length) {
      const { dir, depth } = queue.shift()!;
      let handle;
      try {
        handle = await opendir(dir);
      } catch {
        skipped.push({ path: dir, reason: 'unreadable' });
        continue;
      }
      for await (const ent of handle) {
        if (o.signal?.aborted) {
          limited = true;
          break;
        }
        const full = join(dir, ent.name);
        if (++entries > maxEntries || Date.now() > deadline) {
          skipped.push({ path: dir, reason: 'limit' });
          limited = true;
          break;
        }
        if (ent.name.startsWith('.') || SKIP_DIRS.has(ent.name.toLowerCase())) continue;
        let isDir = ent.isDirectory();
        let isFile = ent.isFile();
        if (ent.isSymbolicLink()) {
          try {
            const s = await stat(full);
            isDir = s.isDirectory();
            isFile = s.isFile();
          } catch {
            skipped.push({ path: full, reason: 'unreadable' });
            continue;
          }
        }
        if (isDir) {
          let r: string;
          try {
            r = await realpath(full);
          } catch {
            skipped.push({ path: full, reason: 'unreadable' });
            continue;
          }
          if (seen.has(r)) {
            skipped.push({ path: full, reason: 'loop' });
            continue;
          }
          if (depth + 1 > maxDepth) {
            skipped.push({ path: full, reason: 'depth' });
            continue;
          }
          seen.add(r);
          queue.push({ dir: full, depth: depth + 1 });
          continue;
        }
        if (!isFile) continue;
        const rel = relative(root, full);
        let c = classifyPath(rel);
        // A root that is itself a category folder (".../models/loras") gives files no category from their own path.
        if (!c.category) c = classifyPath(join(basename(root), rel));
        if (!c.category && spec.category && c.format) c = { ...c, category: spec.category };
        if (!c.category || !c.format) continue;
        if (spec.only && !spec.only.includes(c.format)) continue;
        if (files.length >= maxFiles) {
          if (!limited) skipped.push({ path: full, reason: 'limit' });
          limited = true;
          break;
        }
        try {
          const s = await stat(full);
          files.push({ root, path: full, rel, name: ent.name, size: s.size, mtimeMs: s.mtimeMs, category: c.category, format: c.format, ...(spec.app ? { app: spec.app } : {}) });
        } catch {
          skipped.push({ path: full, reason: 'unreadable' });
        }
      }
      if (limited) break;
    }
    if (limited) break;
  }
  return { files, skipped };
}

export interface VariantStatus {
  modelId: string;
  variantId: string;
  complete: boolean;
  files: Array<{ role: string; name: string; bytes: number; dest: string; local: LocalFile | null }>;
}

export function matchCatalog(files: LocalFile[], manifests: ModelManifest[]): { variants: VariantStatus[]; unmatched: LocalFile[] } {
  const byKey = new Map<string, LocalFile>();
  for (const f of files) {
    const k = `${f.name.toLowerCase()}|${f.size}`;
    if (!byKey.has(k)) byKey.set(k, f);
  }
  const used = new Set<string>();
  const variants: VariantStatus[] = [];
  for (const m of manifests) {
    for (const v of m.variants) {
      const list = [...m.common_files, ...v.files].map((f) => {
        const name = posix.basename(f.path);
        const local = byKey.get(`${name.toLowerCase()}|${f.bytes}`) ?? null;
        if (local) used.add(local.path);
        return { role: f.role, name, bytes: f.bytes, dest: f.dest, local };
      });
      variants.push({ modelId: m.id, variantId: v.id, complete: list.every((x) => x.local), files: list });
    }
  }
  return { variants, unmatched: files.filter((f) => !used.has(f.path)) };
}

export function findDuplicates(files: LocalFile[]): LocalFile[][] {
  const groups = new Map<string, LocalFile[]>();
  for (const f of files) {
    const k = `${f.name.toLowerCase()}|${f.size}`;
    groups.set(k, [...(groups.get(k) ?? []), f]);
  }
  return [...groups.values()].filter((g) => g.length > 1);
}

export function destPath(modelsRoot: string, dest: string, repoPath: string): string {
  const models = resolve(modelsRoot);
  const out = resolve(models, ...dest.split('/'), basename(repoPath));
  if (!out.startsWith(models + sep)) throw new Error(`Download destination ${dest} is outside the models folder.`);
  return out;
}
