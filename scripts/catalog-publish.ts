/**
 * Writes catalog/feed/models.json and its Ed25519 signature from catalog/*.yaml, signed with the key from
 * npm run catalog:keygen. Committing and pushing catalog/feed to main is the release: every Insula reads it from there.
 * Usage: npm run catalog:publish
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { loadCatalog } from '../apps/server/src/catalog.ts';
import { buildFeed, FEED_PUBLIC_KEY, readFeed, signFeed } from '../apps/server/src/catalog-feed.ts';

const fail = (msg: string): never => {
  console.error(msg);
  process.exit(1);
};

const catalogDir = join(import.meta.dirname, '..', 'catalog');
const { manifests, errors } = await loadCatalog(catalogDir);
if (errors.length) fail(errors.join('\n'));

const keyPath = process.env.INSULA_CATALOG_KEY ?? join(homedir(), '.insula', 'catalog-signing-key.pem');
let key = '';
try {
  key = readFileSync(keyPath, 'utf8');
} catch {
  fail(`No signing key at ${keyPath}. Run npm run catalog:keygen first.`);
}

let text = '';
try {
  text = buildFeed(manifests, new Date());
} catch (e) {
  fail((e as Error).message);
}
const sig = signFeed(text, key);

// Read it back the way the app will, before writing anything: a key that does not match the app fails here, not in the field.
try {
  const back = readFeed(text, sig, { publicKey: FEED_PUBLIC_KEY });
  if (back.errors.length || back.models.length !== manifests.length) fail(back.errors.join('\n') || 'The app would not read every model back.');
} catch {
  fail(`The key at ${keyPath} does not match FEED_PUBLIC_KEY in apps/server/src/catalog-feed.ts.`);
}

const out = join(catalogDir, 'feed');
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'models.json'), text);
writeFileSync(join(out, 'models.json.sig'), sig);
console.log(`Published ${manifests.length} models. Commit catalog/feed and push to release.`);
