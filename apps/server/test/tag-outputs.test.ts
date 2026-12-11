import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db.ts';
import { tagOldOutputs } from '../src/outputs/tag.ts';

const out = (id: string, recipe: Record<string, unknown>, kind = 'image') => ({
  id, jobId: null, kind, path: `outputs/${id}.png`, mime: 'image/png', width: 64, height: 64, recipe, createdAt: new Date().toISOString(),
});

describe('tagOldOutputs', () => {
  it('tags outputs from before the 18+ tag, once, and leaves tagged ones alone', async () => {
    const home = mkdtempSync(join(tmpdir(), 'insula-tag-'));
    const db = openDb(':memory:');
    const base = { modelId: 'local-1', modelName: 'Juggernaut-XL_v9', prompt: 'a lighthouse at dusk' };
    db.insertOutput(out('words', { ...base, prompt: 'a nude figure study' }));
    db.insertOutput(out('model', { ...base, modelName: 'SomeModel NSFW v2' }));
    db.insertOutput(out('lora', { ...base, loras: [{ path: 'loras/uncensored-style.safetensors', weight: 1 }] }));
    db.insertOutput(out('flagged', base));
    db.insertOutput(out('clean', base));
    db.insertOutput(out('video', { ...base, prompt: 'nude' }, 'video'));
    db.insertOutput(out('new', { ...base, adult: false }));
    db.insertOutput(out('gone', base));
    mkdirSync(join(home, 'outputs'));
    for (const id of ['flagged', 'clean']) writeFileSync(join(home, 'outputs', `${id}.png`), id);

    const seen: string[] = [];
    const looksExplicit = async (img: Buffer) => (seen.push(img.toString()), img.toString() === 'flagged');
    expect(await tagOldOutputs({ db, home, looksExplicit })).toBe(6);

    const adult = Object.fromEntries(db.outputs().map((o) => [o.id, o.recipe.adult]));
    expect(adult).toEqual({ words: true, model: true, lora: true, flagged: true, clean: false, video: false, new: false, gone: undefined });
    // Only images with no other sign go to the classifier.
    expect(seen.sort()).toEqual(['clean', 'flagged']);
    // A second start has nothing left but the missing file.
    expect(await tagOldOutputs({ db, home, looksExplicit })).toBe(0);
  });

  it('leaves images with no other sign untagged while the Safety Pack is missing', async () => {
    const home = mkdtempSync(join(tmpdir(), 'insula-tag-'));
    const db = openDb(':memory:');
    db.insertOutput(out('a', { prompt: 'a lighthouse' }));
    mkdirSync(join(home, 'outputs'));
    writeFileSync(join(home, 'outputs', 'a.png'), 'a');
    expect(await tagOldOutputs({ db, home, looksExplicit: async () => null })).toBe(0);
    expect(db.outputs()[0].recipe.adult).toBeUndefined();
  });
});
