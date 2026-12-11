import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'yaml';
import { ManifestSchema, type ModelManifest } from '@graymatterlabs/core';

/** Load and validate catalog/*.yaml. Invalid manifests are skipped and reported, never fatal. */
export async function loadCatalog(dir: string): Promise<{ manifests: ModelManifest[]; errors: string[] }> {
  const manifests: ModelManifest[] = [];
  const errors: string[] = [];
  let names: string[] = [];
  try {
    names = (await readdir(dir)).filter((f) => f.endsWith('.yaml')).sort();
  } catch {
    return { manifests, errors: [`catalog folder not found: ${dir}`] };
  }
  for (const n of names) {
    try {
      const r = ManifestSchema.safeParse(parse(await readFile(join(dir, n), 'utf8')));
      if (r.success) manifests.push(r.data);
      else errors.push(`${n}: ${r.error.issues.map((i) => i.message).join('; ')}`);
    } catch (e) {
      errors.push(`${n}: ${(e as Error).message}`);
    }
  }
  return { manifests, errors };
}
