/**
 * Creates the Ed25519 key pair that signs the online model list (catalog/feed). Run once, on the owner's PC.
 * The private key stays at ~/.insula/catalog-signing-key.pem (or INSULA_CATALOG_KEY) and is never committed.
 * Prints the public key; paste it into FEED_PUBLIC_KEY in apps/server/src/catalog-feed.ts.
 * Usage: npm run catalog:keygen
 */
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const path = process.env.INSULA_CATALOG_KEY ?? join(homedir(), '.insula', 'catalog-signing-key.pem');
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
mkdirSync(dirname(path), { recursive: true });
try {
  // 'wx' fails if the file exists, so an existing key is never replaced.
  writeFileSync(path, privateKey.export({ type: 'pkcs8', format: 'pem' }), { flag: 'wx', mode: 0o600 });
} catch (e) {
  if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  console.error(`Key already exists at ${path}. Delete it only if you mean to replace the key every Insula install trusts.`);
  process.exit(1);
}
console.log(publicKey.export({ type: 'spki', format: 'der' }).toString('base64'));
