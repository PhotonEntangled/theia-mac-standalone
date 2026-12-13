import { searchDuckDuckGoHtml, type DdgHtmlResult } from '@/app/lib/ddg-html-search';
import { describeEmpty, emptyCause, type PageKind, type PageSeen } from './searchOutcome';
import { isNetworkError, isRetryableSearchStatus, retryOnce, statusFromError } from './retryOnce';

/**
 * Web search that does not stop at the first source that fails.
 *
 * DuckDuckGo's HTML page is the main source, but it rate-limits and changes
 * its markup. When it returns nothing, the lighter DuckDuckGo page is tried,
 * and after that Google News (fresh headlines) and Wikipedia (reference
 * pages), so a search nearly always comes back with something to read.
 */

export interface WebSearchResult extends DdgHtmlResult {
  /** Which source the result came from, when it was not the main one. */
  via?: string;
}

export interface WebSearchOutcome {
  results: WebSearchResult[];
  /** The sources tried, in order, and what each one did. */
  tried: string[];
}

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

const clean = (html: string) =>
  html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;|&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();

/** Where a source leaves the page it got, so an empty answer can be explained. */
interface Seen { page: PageSeen | null }

async function text(seen: Seen, url: string, init?: RequestInit): Promise<string> {
  const res = await fetch(url, { ...init, headers: { 'User-Agent': UA, ...(init?.headers ?? {}) }, signal: AbortSignal.timeout(7000), cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = await res.text();
  seen.page = { status: res.status, body };
  return body;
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

export async function searchWeb(query: string, max = 8, signal?: AbortSignal): Promise<WebSearchOutcome> {
  const tried: string[] = [];
  /** Sources whose failure looked passing: a timeout, a network fault, HTTP 429 or 5xx. */
  const passing = new Set<string>();
  const attempt = async (name: string, kind: PageKind, run: (seen: Seen) => Promise<WebSearchResult[]>): Promise<WebSearchResult[]> => {
    const seen: Seen = { page: null };
    try {
      const results = await run(seen);
      // A42: "0 results" alone hid whether the source was blocked or truly had nothing.
      tried.push(results.length ? `${name}: ${results.length} results` : describeEmpty(name, seen.page, kind));
      // A block page or a true "nothing found" is an answer; only a busy or failing server is not.
      if (!results.length && seen.page && emptyCause(seen.page, kind) === 'http_error' && isRetryableSearchStatus(seen.page.status)) passing.add(name);
      return results;
    } catch (err) {
      if (isNetworkError(err) || isRetryableSearchStatus(statusFromError(err) ?? 0)) passing.add(name);
      tried.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }
  };

  // G10: the main source gets one more try, about a second later, when its failure looked passing.
  const duck = (seen: Seen) => searchDuckDuckGoHtml(query, max, (status, body) => { seen.page = { status, body }; });
  let results = await retryOnce(
    (n) => (n === 1 ? attempt('duckduckgo', 'html', duck) : attempt('duckduckgo (retry)', 'html', duck)),
    { shouldRetry: () => passing.has('duckduckgo'), signal },
  );
  if (!results.length) results = await attempt('duckduckgo-lite', 'html', (seen) => duckLite(query, max, seen));
  if (!results.length) {
    // Neither general search answered: fresh headlines and reference pages together.
    const [news, wiki] = await Promise.all([
      attempt('google-news', 'rss', (seen) => googleNews(query, Math.ceil(max * 0.6), seen)),
      attempt('wikipedia', 'json', (seen) => wikipedia(query, Math.ceil(max * 0.4), seen)),
    ]);
    results = [...news, ...wiki].slice(0, max);
  }
  return { results, tried };
}
