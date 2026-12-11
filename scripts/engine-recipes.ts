/**
 * Snapshots the image engine's recipe registry (GET /sdcpp/v1/recipes) into catalog/engine/sd-recipes.json:
 * each recipe's model slots, which of them are required, and its default settings. Insula reads this to build
 * models from files it finds, so a new engine recipe needs only a file-to-recipe rule, not a hand-written file list.
 * Run it after bumping the sd engine in engines.lock.json.
 * Usage: npm run engines:recipes -- [path/to/sd-server]   (default: the installed build under ~/Insula/engines/sd)
 */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'catalog', 'engine', 'sd-recipes.json');
const exe = process.platform === 'win32' ? 'sd-server.exe' : 'sd-server';

function findBinary(): string {
  if (process.argv[2]) return process.argv[2];
  const base = join(process.env.INSULA_HOME ?? join(homedir(), 'Insula'), 'engines', 'sd');
  const dirs = existsSync(base) ? readdirSync(base).filter((d) => existsSync(join(base, d, exe))) : [];
  if (!dirs.length) throw new Error(`No ${exe} under ${base}. Pass its path as the first argument.`);
  return join(base, dirs.sort().at(-1)!, exe);
}

type Slot = { id: string; category: string; categories?: string[]; required: boolean; label: string };
type Recipe = { id: string; name: string; slots: Slot[]; required_any?: string[][]; defaults?: Record<string, unknown> };

const bin = findBinary();
const port = 47000 + Math.floor(Math.random() * 900);
const child = spawn(bin, ['--listen-ip', '127.0.0.1', '--listen-port', String(port)], { cwd: dirname(bin), stdio: 'ignore' });
try {
  let recipes: Recipe[] | null = null;
  for (let i = 0; i < 60 && !recipes; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const r = await fetch(`http://127.0.0.1:${port}/sdcpp/v1/recipes`).catch(() => null);
    if (r?.ok) recipes = ((await r.json()) as { recipes: Recipe[] }).recipes;
  }
  if (!recipes) throw new Error('The engine did not answer /sdcpp/v1/recipes.');
  const trimmed = recipes
    .map((r) => ({
      id: r.id,
      name: r.name,
      slots: r.slots.map((s) => ({ id: s.id, category: s.category, categories: s.categories ?? [s.category], required: s.required, label: s.label })),
      required_any: r.required_any ?? [],
      defaults: r.defaults ?? {},
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify({ engine: dirname(bin).split(/[\\/]/).pop(), recipes: trimmed }, null, 1) + '\n');
  console.log(`${trimmed.length} recipes from ${bin} → ${out}`);
} finally {
  child.kill();
}
