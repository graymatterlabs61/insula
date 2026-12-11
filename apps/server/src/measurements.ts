import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { MeasurementFileSchema, type MeasurementFile } from '@graymatterlabs/core';

/** Largest measurement file read; anything bigger is skipped. */
const MAX_BYTES = 2 * 1024 * 1024;

/**
 * Reads community measurement files. A file that is not JSON, does not match the schema, or is too big is skipped
 * with a warning; it never stops startup and never changes a grade.
 */
export function loadMeasurementFiles(dirs: string[]): { files: MeasurementFile[]; warnings: string[] } {
  const files: MeasurementFile[] = [];
  const warnings: string[] = [];
  for (const dir of dirs) {
    let names: string[];
    try {
      names = readdirSync(dir).filter((n) => n.toLowerCase().endsWith('.json'));
    } catch {
      continue;
    }
    for (const n of names.sort()) {
      const p = join(dir, n);
      try {
        const raw = readFileSync(p);
        if (raw.length > MAX_BYTES) throw new Error('file is too large');
        const r = MeasurementFileSchema.safeParse(JSON.parse(raw.toString('utf8')));
        if (!r.success) throw new Error(`${r.error.issues[0].path.join('.') || 'file'}: ${r.error.issues[0].message}`);
        files.push(r.data);
      } catch (e) {
        warnings.push(`Skipped measurement file ${basename(p)}: ${(e as Error).message}`);
      }
    }
  }
  return { files, warnings };
}
