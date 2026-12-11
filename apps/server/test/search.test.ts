import { afterEach, describe, expect, it, vi } from 'vitest';
import { searchContext, webSearch } from '../src/search.ts';

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('web search', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads a SearXNG instance, drops non-web links, numbers the rest', async () => {
    const fetch = vi.fn(async () => reply({ results: [{ title: 'A', url: 'https://a.example', content: 'first' }, { title: 'X', url: 'javascript:alert(1)' }, { url: 'http://b.example' }] }));
    vi.stubGlobal('fetch', fetch);
    const out = await webSearch('lighthouse', { searchUrl: 'http://127.0.0.1:8888', braveKey: 'ignored' }, new AbortController().signal);
    expect(String((fetch.mock.calls[0] as unknown[])[0])).toBe('http://127.0.0.1:8888/search?q=lighthouse&format=json');
    expect(out).toEqual([
      { id: '1', title: 'A', url: 'https://a.example', snippet: 'first' },
      { id: '2', title: 'http://b.example', url: 'http://b.example', snippet: undefined },
    ]);
  });

  it('uses the Brave key when there is no SearXNG, and strips its highlight tags', async () => {
    const fetch = vi.fn(async (_u: URL, init?: RequestInit) => {
      expect(new Headers(init?.headers).get('x-subscription-token')).toBe('k');
      return reply({ web: { results: [{ title: 'B', url: 'https://b.example', description: 'a <strong>bright</strong> light' }] } });
    });
    vi.stubGlobal('fetch', fetch);
    const out = await webSearch('q', { searchUrl: null, braveKey: 'k' }, new AbortController().signal);
    expect(out[0].snippet).toBe('a bright light');
  });

  it('says what to fix when the provider refuses', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply({}, 403)));
    await expect(webSearch('q', { searchUrl: 'http://s.local', braveKey: null }, new AbortController().signal)).rejects.toThrow(/search.formats/);
    await expect(webSearch('q', { searchUrl: null, braveKey: null }, new AbortController().signal)).rejects.toThrow(/Settings/);
  });

  it('puts numbered results ahead of the question', () => {
    const block = searchContext('say "hi"', [{ id: '1', title: 'T', url: 'https://t.example', snippet: 's' }]);
    expect(block).toContain(`<web_results query="say 'hi'">`);
    expect(block).toContain('[1] T\nhttps://t.example\ns');
  });
});
