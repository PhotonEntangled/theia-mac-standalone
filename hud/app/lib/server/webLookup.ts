import { searchWeb } from './webSearch';
import { pageForModel, safeFetch } from './webFetch';
import type { AiProxy } from '../aiProxy';
import { respond } from './models';

/**
 * Answers a factual question with live data from the web, as JSON: search,
 * read the best few pages, and have a model pull out exactly the fields asked
 * for. This is how a widget shows things no free API offers — retail prices,
 * scores, release dates, rankings.
 */

const CACHE_MS = 10 * 60_000;
const cache = new Map<string, { at: number; value: LookupResult }>();

export interface LookupResult {
  answer: unknown;
  sources: string[];
  as_of: string;
  confidence: 'high' | 'medium' | 'low';
  note?: string;
}

export async function webLookup(proxy: AiProxy, query: string, fields?: string): Promise<LookupResult> {
  const key = `${query}::${fields ?? ''}`.toLowerCase();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

  const { results } = await searchWeb(query, 8);
  if (!results.length) throw new Error('The web search returned nothing for that.');

  const pages = await Promise.all(
    results.slice(0, 4).map(async (r) => {
      try {
        return { url: r.url, text: pageForModel(await safeFetch(r.url, { accept: 'text/html,*/*' }), 5000) };
      } catch {
        return { url: r.url, text: `${r.title}\n${r.snippet}` };
      }
    }),
  );

  const material = [
    'Search results:',
    ...results.map((r, i) => `[${i + 1}] ${r.title} — ${r.url}\n${r.snippet}`),
    '',
    'Pages:',
    ...pages.map((p) => `=== ${p.url}\n${p.text}`),
  ].join('\n');

  const { text } = await respond(proxy, 'lookup', {
    json: true,
    maxOutputTokens: 2500,
    instructions:
          'You extract live facts from web material for a dashboard widget. Use ONLY the material given. ' +
          'Reply with JSON: {"answer": <the data, shaped as requested; numbers as numbers, not strings>, "sources": [urls you used], "confidence": "high"|"medium"|"low", "note": "optional caveat"}. ' +
          'When a shape is given, "answer" MUST match it exactly: the same keys, arrays where it shows arrays, numbers where it shows number. Do not invent other keys. Use null for a field you cannot find. ' +
          'If the material does not contain the answer at all, set answer to null and explain in note. Never guess numbers.',
    input: `Question: ${query}\n${fields ? `Return answer shaped like: ${fields}\n` : ''}Today: ${new Date().toDateString()}\n\n${material}`,
  });
  const parsed = JSON.parse(text || '{}') as Partial<LookupResult>;
  const value: LookupResult = {
    answer: parsed.answer ?? null,
    sources: Array.isArray(parsed.sources) ? parsed.sources.slice(0, 5) : [],
    as_of: new Date().toISOString(),
    confidence: parsed.confidence === 'high' || parsed.confidence === 'low' ? parsed.confidence : 'medium',
    ...(parsed.note ? { note: String(parsed.note) } : {}),
  };
  cache.set(key, { at: Date.now(), value });
  return value;
}
