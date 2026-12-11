import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ModelManifest } from '@graymatterlabs/core';
import { loadCatalog } from '../src/catalog.ts';
import { buildFeed, bundledFeedDate, CatalogFeed, mergeCatalog, readFeed, signFeed, SIGNATURE_FAILED, type FeedState } from '../src/catalog-feed.ts';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const PUB = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const PRIV = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

let catalog: ModelManifest[] = [];
beforeAll(async () => {
  catalog = (await loadCatalog(join(import.meta.dirname, '..', '..', '..', 'catalog'))).manifests;
});

/** A feed file written by hand, so tests can put in what buildFeed would refuse. */
const handFeed = (doc: unknown) => {
  const text = JSON.stringify(doc);
  return { text, sig: signFeed(text, PRIV) };
};

describe('feed format', () => {
  it('round-trips a signed list', () => {
    const text = buildFeed(catalog.slice(0, 2), new Date('2026-12-08T00:00:00Z'));
    const r = readFeed(text, signFeed(text, PRIV), { publicKey: PUB });
    expect(r.models.map((m) => m.id)).toEqual(catalog.slice(0, 2).map((m) => m.id));
    expect(r.publishedAt).toBe('2026-12-08T00:00:00.000Z');
    expect(r.errors).toEqual([]);
  });

  it('rejects one flipped byte', () => {
    const text = buildFeed(catalog.slice(0, 1), new Date());
    const sig = signFeed(text, PRIV);
    const bad = text.replace('"format":1', '"format":1 ');
    expect(() => readFeed(bad, sig, { publicKey: PUB })).toThrow(expect.objectContaining({ reason: 'signature' }));
  });

  it('rejects a list signed by another key', () => {
    const other = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const text = buildFeed(catalog.slice(0, 1), new Date());
    expect(() => readFeed(text, signFeed(text, other), { publicKey: PUB })).toThrow(expect.objectContaining({ reason: 'signature' }));
  });

  it('rejects a list not newer than the cached one', () => {
    const at = new Date('2026-12-08T00:00:00Z');
    const text = buildFeed(catalog.slice(0, 1), at);
    const sig = signFeed(text, PRIV);
    expect(() => readFeed(text, sig, { publicKey: PUB, after: at.toISOString() })).toThrow(expect.objectContaining({ reason: 'stale' }));
    expect(() => readFeed(text, sig, { publicKey: PUB, after: '2026-12-09T00:00:00.000Z' })).toThrow(expect.objectContaining({ reason: 'stale' }));
    expect(readFeed(text, sig, { publicKey: PUB, after: '2026-12-07T00:00:00.000Z' }).models).toHaveLength(1);
  });

  it('rejects an unknown format', () => {
    const f = handFeed({ format: 2, published_at: new Date().toISOString(), models: catalog.slice(0, 1) });
    expect(() => readFeed(f.text, f.sig, { publicKey: PUB })).toThrow(expect.objectContaining({ reason: 'format' }));
    const g = { text: '{oops', sig: signFeed('{oops', PRIV) };
    expect(() => readFeed(g.text, g.sig, { publicKey: PUB })).toThrow(expect.objectContaining({ reason: 'format' }));
  });

  it('skips entries this app cannot read and keeps the rest', () => {
    const valid = catalog[0];
    const f = handFeed({ format: 1, published_at: new Date().toISOString(), models: [valid, { ...valid, id: 'future-model', tasks: ['telepathy'] }] });
    const r = readFeed(f.text, f.sig, { publicKey: PUB });
    expect(r.models.map((m) => m.id)).toEqual([valid.id]);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toMatch(/^future-model:/);
  });

  it('keeps nothing when every entry is invalid', () => {
    const bad = [{ ...catalog[0], tasks: ['telepathy'] }, { ...catalog[1], modality: 'smell' }, { name: 'no id' }];
    const f = handFeed({ format: 1, published_at: new Date().toISOString(), models: bad });
    const r = readFeed(f.text, f.sig, { publicKey: PUB });
    expect(r.models).toEqual([]);
    expect(r.errors).toHaveLength(bad.length);
    expect(r.errors[2]).toMatch(/^entry 2:/);
  });

  it('refuses to build with an unverified model', () => {
    expect(() => buildFeed([{ ...catalog[0], verified: false }], new Date())).toThrow(/not verified/);
  });

  it('merges by id over the bundled list', () => {
    const changed = { ...catalog[0], name: 'Renamed' };
    const added = { ...catalog[0], id: 'brand-new' };
    const m = mergeCatalog(catalog, [changed, added]);
    expect(m[0].name).toBe('Renamed');
    expect(m.at(-1)!.id).toBe('brand-new');
    expect(m.length).toBe(catalog.length + 1);
    expect(m.slice(1, catalog.length)).toEqual(catalog.slice(1));
  });
});

describe('CatalogFeed', () => {
  const URL = 'https://feed.test/models.json';
  const dirs: string[] = [];
  const tempDir = () => {
    const d = mkdtempSync(join(tmpdir(), 'insula-feed-'));
    dirs.push(d);
    return d;
  };
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  /** Serves `files` by URL; anything else is a 404. */
  const server = (files: Record<string, string>) =>
    vi.fn(async (u: string | URL | Request) => {
      const f = files[String(u)];
      return f === undefined ? new Response('404: Not Found', { status: 404 }) : new Response(f);
    });
  const signed = (models: ModelManifest[], at: string) => {
    const text = buildFeed(models, new Date(at));
    return { [URL]: text, [URL + '.sig']: signFeed(text, PRIV) };
  };
  const make = (dir: string, fetchImpl: typeof fetch, enabled = () => true, floor?: string) => {
    const onChange = vi.fn<(s: FeedState) => void>();
    return { feed: new CatalogFeed({ dir, url: URL, publicKey: PUB, enabled, onChange, fetchImpl, floor }), onChange };
  };

  it('does not apply a cached list older than the one shipped with the app', async () => {
    const dir = tempDir();
    await make(dir, server(signed(catalog.slice(0, 1), '2026-12-08T00:00:00Z')) as typeof fetch).feed.check();
    const { feed, onChange } = make(dir, server({}) as typeof fetch, () => true, '2026-12-09T00:00:00.000Z');
    expect(await feed.loadCached()).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('treats a fetched list older than the one shipped with the app as unchanged', async () => {
    const { feed, onChange } = make(tempDir(), server(signed(catalog.slice(0, 1), '2026-12-08T00:00:00Z')) as typeof fetch, () => true, '2026-12-09T00:00:00.000Z');
    expect(await feed.check()).toBe('unchanged');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('reads the date of the list shipped with the app', () => {
    const repoCatalog = join(import.meta.dirname, '..', '..', '..', 'catalog');
    expect(bundledFeedDate(repoCatalog)).toBe(JSON.parse(readFileSync(join(repoCatalog, 'feed', 'models.json'), 'utf8')).published_at);
    expect(bundledFeedDate(tempDir())).toBeUndefined();
  });

  it('applies a new list, caches it, and a second check is unchanged', async () => {
    const dir = tempDir();
    const files = signed(catalog.slice(0, 2), '2026-12-08T00:00:00Z');
    const { feed, onChange } = make(dir, server(files) as typeof fetch);
    expect(await feed.check()).toBe('applied');
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0].models.map((m) => m.id)).toEqual(catalog.slice(0, 2).map((m) => m.id));
    expect(readFileSync(join(dir, 'models.json'), 'utf8')).toBe(files[URL]);
    expect(readFileSync(join(dir, 'models.json.sig'), 'utf8')).toBe(files[URL + '.sig']);
    expect(existsSync(join(dir, 'models.json.tmp'))).toBe(false);
    expect(await feed.check()).toBe('unchanged');
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('starts from the cached copy when offline', async () => {
    const dir = tempDir();
    await make(dir, server(signed(catalog.slice(0, 1), '2026-12-08T00:00:00Z')) as typeof fetch).feed.check();
    const offline = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    const { feed, onChange } = make(dir, offline as typeof fetch);
    expect(await feed.loadCached()).toBe(true);
    expect(onChange.mock.calls[0][0].models.map((m) => m.id)).toEqual([catalog[0].id]);
    expect(await feed.check()).toBe('unavailable');
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('does not re-apply the cached list when it is fetched again', async () => {
    const dir = tempDir();
    const files = signed(catalog.slice(0, 1), '2026-12-08T00:00:00Z');
    await make(dir, server(files) as typeof fetch).feed.check();
    const { feed, onChange } = make(dir, server(files) as typeof fetch);
    await feed.loadCached();
    expect(await feed.check()).toBe('unchanged');
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('ignores a corrupt cache', async () => {
    const dir = tempDir();
    const { feed, onChange } = make(dir, server({}) as typeof fetch);
    expect(await feed.loadCached()).toBe(false);
    writeFileSync(join(dir, 'models.json'), '{oops');
    writeFileSync(join(dir, 'models.json.sig'), 'AAAA');
    expect(await feed.loadCached()).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('stays quiet when the list is not there', async () => {
    const { feed, onChange } = make(tempDir(), server({}) as typeof fetch);
    expect(await feed.check()).toBe('unavailable');
    const portal = server({ [URL]: '<!DOCTYPE html><title>Sign in to Wi-Fi</title>', [URL + '.sig']: '<!DOCTYPE html>' });
    const behindPortal = make(tempDir(), portal as typeof fetch);
    expect(await behindPortal.feed.check()).toBe('unavailable');
    expect(onChange).not.toHaveBeenCalled();
    expect(behindPortal.onChange).not.toHaveBeenCalled();
  });

  it('reports a bad signature once and keeps the list', async () => {
    const files = signed(catalog.slice(0, 1), '2026-12-08T00:00:00Z');
    const { feed, onChange } = make(tempDir(), server(files) as typeof fetch);
    await feed.check();
    const newer = signed(catalog.slice(0, 2), '2026-12-09T00:00:00Z');
    files[URL] = newer[URL].replace('"format":1', '"format":1 ');
    files[URL + '.sig'] = newer[URL + '.sig'];
    expect(await feed.check()).toBe('rejected');
    const last = onChange.mock.lastCall![0];
    expect(last.errors.filter((e) => e === SIGNATURE_FAILED)).toHaveLength(1);
    expect(last.models.map((m) => m.id)).toEqual([catalog[0].id]);
    expect(await feed.check()).toBe('rejected');
    expect(onChange.mock.lastCall![0].errors.filter((e) => e === SIGNATURE_FAILED)).toHaveLength(1);
  });

  it('ignores a signed list in a format it cannot read', async () => {
    const text = JSON.stringify({ format: 2, published_at: '2026-12-08T00:00:00Z', models: [] });
    const { feed, onChange } = make(tempDir(), server({ [URL]: text, [URL + '.sig']: signFeed(text, PRIV) }) as typeof fetch);
    expect(await feed.check()).toBe('rejected');
    expect(onChange.mock.lastCall![0]).toEqual({ models: [], errors: ['Insula could not read the online model list, so it was ignored.'] });
  });

  it('makes no request when off', async () => {
    const fetchImpl = server({}) as typeof fetch;
    expect(await make(tempDir(), fetchImpl, () => false).feed.check()).toBe('off');
    const dir = tempDir();
    await make(dir, server(signed(catalog.slice(0, 1), '2026-12-08T00:00:00Z')) as typeof fetch).feed.check();
    const onChange = vi.fn();
    const noUrl = new CatalogFeed({ dir, url: null, publicKey: PUB, enabled: () => true, onChange, fetchImpl });
    expect(await noUrl.check()).toBe('off');
    expect(fetchImpl).not.toHaveBeenCalled();
    // INSULA_CATALOG_FEED=off means the bundled catalog only: the cached copy is not used either.
    expect(await noUrl.loadCached()).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
  });
});
