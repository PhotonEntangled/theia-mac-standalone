import { describeEmpty, emptyCause, type PageKind, type PageSeen } from './searchOutcome';
import { isRetryableSearchStatus, statusFromError } from './retryOnce';

/**
 * Fast self-hosted-first web search for THEIA Desktop HUD.
 *
 * 1. Primary: `theia-nerve` (`POST /api/aletheia/tools/web-search`) backed by
 *    local `aletheia-searxng` (~0.5-1.5s, bounded 5s timeout).
 * 2. Parallel fallback (4.5s timeout each, when spine is offline/empty):
 *    Bing RSS + Google News RSS + Wikipedia + DuckDuckGo Lite in parallel,
 *    avoiding sequential 8s-per-engine hangs and DDG CAPTCHA stalls.
 */

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
  via?: string;
}

export interface WebSearchOutcome {
  results: WebSearchResult[];
  tried: string[];
}

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const DEFAULT_ORIGIN = 'http://127.0.0.1:30190';

const clean = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();

interface Seen { page: PageSeen | null }

function aletheiaOrigin(): string {
  const explicit = process.env.ALETHEIA_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  const proxy = process.env.JARVIS_AI_PROXY?.trim();
  if (proxy) return proxy.replace(/\/api\/aletheia(?:\/v1)?\/?$/i, '').replace(/\/+$/, '');
  return DEFAULT_ORIGIN;
}

async function spineSearxSearch(query: string, max: number): Promise<WebSearchResult[]> {
  const token = process.env.ALETHEIA_AUTH_TOKEN?.trim() || process.env.JARVIS_AI_PROXY_SECRET?.trim();
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`${aletheiaOrigin()}/api/aletheia/tools/web-search`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ query, limit: max }),
    cache: 'no-store',
    signal: AbortSignal.timeout(5_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as {
    ok?: boolean;
    results?: Array<{ title?: string; url?: string; snippet?: string; source?: string }>;
  };
  return (data.results ?? [])
    .filter((r) => r.title && r.url)
    .slice(0, max)
    .map((r) => ({
      title: String(r.title).trim(),
      url: String(r.url).trim(),
      snippet: String(r.snippet ?? '').trim(),
      via: r.source || 'aletheia-searxng',
    }));
}

async function text(seen: Seen, url: string, init?: RequestInit): Promise<string> {
  const res = await fetch(url, {
    ...init,
    headers: { 'User-Agent': UA, ...(init?.headers ?? {}) },
    signal: AbortSignal.timeout(4_500),
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = await res.text();
  seen.page = { status: res.status, body };
  return body;
}

async function bingRss(query: string, max: number, seen: Seen): Promise<WebSearchResult[]> {
  const xml = await text(seen, `https://www.bing.com/search?${new URLSearchParams({ q: query, format: 'rss' }).toString()}`);
  const out: WebSearchResult[] = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const pick = (tag: string) => m[1].match(new RegExp(`<${tag}[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${tag}>`))?.[1]?.trim() ?? '';
    const title = clean(pick('title'));
    const url = pick('link');
    if (!title || !/^https?:\/\//.test(url)) continue;
    out.push({ title, url, snippet: clean(pick('description')).slice(0, 300), via: 'bing' });
    if (out.length >= max) break;
  }
  return out;
}

async function duckLite(query: string, max: number, seen: Seen): Promise<WebSearchResult[]> {
  const html = await text(seen, 'https://lite.duckduckgo.com/lite/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `q=${encodeURIComponent(query)}`,
  });
  const out: WebSearchResult[] = [];
  const links = [...html.matchAll(/<a[^>]+href="([^"]+)"[^>]*class=['"]result-link['"][^>]*>([\s\S]*?)<\/a>/g)];
  const snippets = [...html.matchAll(/<td[^>]*class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/g)];
  links.forEach((m, i) => {
    let url = m[1];
    const uddg = url.match(/uddg=([^&]+)/);
    if (uddg) url = decodeURIComponent(uddg[1]);
    if (!/^https?:\/\//.test(url) || out.length >= max) return;
    out.push({ title: clean(m[2]), url, snippet: clean(snippets[i]?.[1] ?? ''), via: 'duckduckgo-lite' });
  });
  return out;
}

async function googleNews(query: string, max: number, seen: Seen): Promise<WebSearchResult[]> {
  const xml = await text(seen, `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`);
  const out: WebSearchResult[] = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const pick = (tag: string) => m[1].match(new RegExp(`<${tag}[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${tag}>`))?.[1]?.trim() ?? '';
    const title = clean(pick('title'));
    const url = pick('link');
    if (!title || !/^https?:\/\//.test(url)) continue;
    out.push({ title, url, snippet: [clean(pick('source')), pick('pubDate')].filter(Boolean).join(' · '), via: 'google-news' });
    if (out.length >= max) break;
  }
  return out;
}

async function wikipedia(query: string, max: number, seen: Seen): Promise<WebSearchResult[]> {
  const raw = await text(seen, `https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=${max}&srsearch=${encodeURIComponent(query)}`);
  const data = JSON.parse(raw) as { query?: { search?: Array<{ title?: string; snippet?: string }> } };
  return (data.query?.search ?? [])
    .filter((r) => r.title)
    .map((r) => ({
      title: r.title!,
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(r.title!.replace(/ /g, '_'))}`,
      snippet: clean(r.snippet ?? ''),
      via: 'wikipedia',
    }));
}

export async function searchWeb(query: string, max = 8, _signal?: AbortSignal): Promise<WebSearchOutcome> {
  const tried: string[] = [];

  try {
    const spineResults = await spineSearxSearch(query, max);
    if (spineResults.length > 0) {
      tried.push(`aletheia-searxng: ${spineResults.length} results`);
      return { results: spineResults, tried };
    }
    tried.push('aletheia-searxng: 0 results');
  } catch (err) {
    tried.push(`aletheia-searxng: ${err instanceof Error ? err.message : String(err)}`);
  }

  const attempt = async (name: string, kind: PageKind, run: (seen: Seen) => Promise<WebSearchResult[]>): Promise<WebSearchResult[]> => {
    const seen: Seen = { page: null };
    try {
      const results = await run(seen);
      tried.push(results.length ? `${name}: ${results.length} results` : describeEmpty(name, seen.page, kind));
      if (!results.length && seen.page && emptyCause(seen.page, kind) === 'http_error' && isRetryableSearchStatus(seen.page.status)) {
        // non-blocking telemetry
      }
      return results;
    } catch (err) {
      const code = statusFromError(err);
      tried.push(`${name}: ${code ? `HTTP ${code}` : err instanceof Error ? err.message : String(err)}`);
      return [];
    }
  };

  const [bing, lite, news, wiki] = await Promise.all([
    attempt('bing', 'rss', (seen) => bingRss(query, Math.ceil(max * 0.6), seen)),
    attempt('duckduckgo-lite', 'html', (seen) => duckLite(query, Math.ceil(max * 0.5), seen)),
    attempt('google-news', 'rss', (seen) => googleNews(query, Math.ceil(max * 0.5), seen)),
    attempt('wikipedia', 'json', (seen) => wikipedia(query, Math.ceil(max * 0.4), seen)),
  ]);

  const deduped: WebSearchResult[] = [];
  const seenUrls = new Set<string>();
  for (const hit of [...bing, ...lite, ...news, ...wiki]) {
    if (seenUrls.has(hit.url)) continue;
    seenUrls.add(hit.url);
    deduped.push(hit);
    if (deduped.length >= max) break;
  }
  return { results: deduped, tried };
}
