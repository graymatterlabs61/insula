import { readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { isSexual, UNFILTERED_NAME } from '@graymatterlabs/core';
import type { Db } from '../db.ts';

/**
 * Outputs made before the 18+ tag existed have none, so the Normal view showed every one of them.
 * Tags each once: 18+ when the prompt is sexual, the model or a LoRA is Unfiltered by name,
 * or the Safety Pack's content classifier flags the image. Video is never 18+.
 * Without the pack, an image with no other sign stays untagged and is checked again on the next start.
 */
export async function tagOldOutputs(o: { db: Db; home: string; looksExplicit: (img: Buffer) => Promise<boolean | null> }): Promise<number> {
  let tagged = 0;
  for (const row of o.db.untaggedOutputs()) {
    const r = row.recipe;
    const names = [r.modelName, r.modelId, ...((r.loras as { path?: string }[] | undefined) ?? []).map((l) => l.path)].join(' ');
    let adult: boolean | null = false;
    if (row.kind === 'image') {
      if (isSexual(String(r.prompt ?? '')) || UNFILTERED_NAME.test(names)) adult = true;
      else {
        try {
          adult = await o.looksExplicit(readFileSync(isAbsolute(row.path) ? row.path : resolve(o.home, row.path)));
        } catch {
          adult = null; // ponytail: a missing or unreadable file stays untagged; it can't be shown anyway.
        }
      }
    }
    if (adult === null) continue;
    o.db.setOutputRecipe(row.id, { ...r, adult });
    tagged++;
  }
  return tagged;
}
