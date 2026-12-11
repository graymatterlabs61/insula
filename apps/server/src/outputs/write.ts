import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { APP_NAME, APP_VERSION, IPTC_TRAINED_ALGORITHMIC_MEDIA } from '@graymatterlabs/core';
import type { Db, OutputRow } from '../db.ts';
import { addTextChunks, isPng, pngSize } from './png.ts';

export interface Recipe {
  mode: string;
  modelId: string;
  modelName: string;
  variantId: string;
  license: string;
  prompt: string;
  negative?: string;
  width: number;
  height: number;
  steps: number;
  cfg: number;
  seed: number;
  sampler?: string;
  strength?: number;
  loras?: { path: string; weight: number }[];
  frames?: number;
  fps?: number;
  engine: string;
  seconds?: number;
  [k: string]: unknown;
}

export function xmp(): string {
  return (
    '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
    '<rdf:Description rdf:about="" xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" ' +
    `Iptc4xmpExt:DigitalSourceType="${IPTC_TRAINED_ALGORITHMIC_MEDIA}" xmp:CreatorTool="${APP_NAME} ${APP_VERSION}"/>` +
    '</rdf:RDF></x:xmpmeta>'
  );
}

/** A1111-style parameters line so other tools can read the recipe back. */
export function parametersText(r: Recipe): string {
  const parts = [`Steps: ${r.steps}`, r.sampler ? `Sampler: ${r.sampler}` : null, `CFG scale: ${r.cfg}`, `Seed: ${r.seed}`, `Size: ${r.width}x${r.height}`, `Model: ${r.modelName}`, `Version: ${APP_NAME} ${APP_VERSION}`].filter(Boolean);
  return `${r.prompt}${r.negative ? `\nNegative prompt: ${r.negative}` : ''}\n${parts.join(', ')}`;
}

const EXT: Record<string, string> = { 'image/png': 'png', 'video/webm': 'webm', 'video/mp4': 'mp4', 'image/webp': 'webp', 'video/x-msvideo': 'avi' };

/** Write one output and its JSON recipe sidecar under outputs/YYYY-MM-DD, label it as AI-generated, and record it. */
export function writeOutput(home: string, db: Db, o: { buf: Buffer; mime: string; jobId: string | null; kind: 'image' | 'video'; recipe: Recipe; outputsDir?: string }): OutputRow {
  const id = randomUUID();
  const day = new Date().toISOString().slice(0, 10);
  const root = o.outputsDir ?? join(home, 'outputs');
  const dir = join(root, day);
  mkdirSync(dir, { recursive: true });
  let buf = o.buf;
  if (o.mime === 'image/png' && isPng(buf)) {
    buf = addTextChunks(buf, { parameters: parametersText(o.recipe), insula: JSON.stringify(o.recipe), 'XML:com.adobe.xmp': xmp() });
  }
  const abs = join(dir, `${id}.${EXT[o.mime] ?? 'bin'}`);
  const inHome = resolve(root) === resolve(home, 'outputs');
  const rel = inHome ? join('outputs', day, `${id}.${EXT[o.mime] ?? 'bin'}`) : abs;
  writeFileSync(abs, buf);
  writeFileSync(join(dir, `${id}.json`), JSON.stringify({ id, created: new Date().toISOString(), digitalSourceType: IPTC_TRAINED_ALGORITHMIC_MEDIA, ...o.recipe }, null, 2));
  const size = o.mime === 'image/png' ? pngSize(buf) : null;
  const row: OutputRow = {
    id, jobId: o.jobId, kind: o.kind, path: inHome ? rel.replace(/\\/g, '/') : rel, mime: o.mime,
    width: size?.width ?? o.recipe.width, height: size?.height ?? o.recipe.height, recipe: o.recipe, createdAt: new Date().toISOString(),
  };
  db.insertOutput(row);
  return row;
}
