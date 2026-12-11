/**
 * Web search for chat. Off until the user sets a provider in Settings, and then only for messages they send with
 * the globe on. Providers: their own SearXNG instance (JSON format enabled) or the Brave Search API with their key.
 */
export interface WebSource {
  id: string;
  title: string;
  url: string;
  snippet?: string;
}

export interface SearchConfig {
  searchUrl: string | null;
  braveKey: string | null;
}

const MAX = 6;
const strip = (s?: string) => s?.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 400);

async function getJson<T>(url: URL, headers: Record<string, string>, signal: AbortSignal, refused: (status: number) => string): Promise<T> {
  const r = await fetch(url, { headers: { accept: 'application/json', ...headers }, signal });
  if (!r.ok) throw new Error(refused(r.status));
  return (await r.json()) as T;
}

export async function webSearch(query: string, s: SearchConfig, signal: AbortSignal): Promise<WebSource[]> {
  const sig = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
  let rows: { title?: string; url?: string; snippet?: string }[];
  if (s.searchUrl) {
    const u = new URL('search', s.searchUrl.endsWith('/') ? s.searchUrl : `${s.searchUrl}/`);
    u.searchParams.set('q', query);
    u.searchParams.set('format', 'json');
    const j = await getJson<{ results?: { title?: string; url?: string; content?: string }[] }>(u, {}, sig, (st) =>
      st === 403 ? 'Your SearXNG instance refused JSON. Add json to search.formats in its settings.yml.' : `SearXNG answered ${st}.`,
    );
    rows = (j.results ?? []).map((x) => ({ title: x.title, url: x.url, snippet: x.content }));
  } else if (s.braveKey) {
    const u = new URL('https://api.search.brave.com/res/v1/web/search');
    u.searchParams.set('q', query);
    u.searchParams.set('count', String(MAX));
    const j = await getJson<{ web?: { results?: { title?: string; url?: string; description?: string }[] } }>(u, { 'x-subscription-token': s.braveKey }, sig, (st) =>
      st === 401 || st === 422 ? 'Brave Search did not accept the API key.' : `Brave Search answered ${st}.`,
    );
    rows = (j.web?.results ?? []).map((x) => ({ title: x.title, url: x.url, snippet: x.description }));
  } else {
    throw new Error('Set a search provider in Settings first.');
  }
  return rows
    .filter((x): x is { title?: string; url: string; snippet?: string } => !!x.url && /^https?:\/\//i.test(x.url))
    .slice(0, MAX)
    .map((x, i) => ({ id: String(i + 1), title: strip(x.title) || x.url, url: x.url, snippet: strip(x.snippet) }));
}

/** The results as a block the model reads before the question, numbered so it can cite them. */
export function searchContext(query: string, sources: WebSource[]): string {
  const list = sources.map((s) => `[${s.id}] ${s.title}\n${s.url}${s.snippet ? `\n${s.snippet}` : ''}`).join('\n\n');
  return `<web_results query="${query.replace(/"/g, "'")}">\n${list}\n</web_results>\nUse these web results where they help and cite them inline as [1], [2]. If they do not answer the question, say so.\n\n`;
}
