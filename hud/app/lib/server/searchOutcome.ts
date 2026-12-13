/**
 * Why a search source gave no results (A42, A2 row 5).
 *
 * "0 results" used to cover three different things: the source refused the
 * request, the source sent a "prove you are human" page, and the source
 * searched and truly found nothing. Only the last is an answer. This file
 * tells them apart from the HTTP status and the page that came back, so the
 * cause is in the task record. No imports, so it can be tested on its own.
 */

export type PageKind = 'html' | 'rss' | 'json';
export type EmptyCause = 'http_error' | 'blocked' | 'empty' | 'unrecognised';

export interface PageSeen {
  status: number;
  body: string;
}

const BLOCK_WORDS = /anomaly|captcha|unusual traffic|bots use duckduckgo|are you a (?:human|robot)|verify you are human|access denied|rate limit|too many requests/i;
const EMPTY_WORDS = /no results|no-results|did not match any|no more results/i;

export function emptyCause(page: PageSeen, kind: PageKind): EmptyCause {
  if (page.status >= 400) return 'http_error';
  const body = page.body ?? '';
  // DuckDuckGo answers 202 with a challenge page when it suspects a robot.
  if (page.status === 202 || BLOCK_WORDS.test(body.slice(0, 20_000))) return 'blocked';
  if (kind === 'json') {
    try {
      JSON.parse(body);
      return 'empty';
    } catch {
      return 'unrecognised';
    }
  }
  if (kind === 'rss') return /<rss[\s>]|<feed[\s>]/i.test(body) ? 'empty' : 'unrecognised';
  return EMPTY_WORDS.test(body) ? 'empty' : 'unrecognised';
}

/** One line for the task record, e.g. "duckduckgo: blocked (HTTP 202, challenge or rate-limit page)". */
export function describeEmpty(source: string, page: PageSeen | null, kind: PageKind): string {
  if (!page) return `${source}: 0 results (cause not known: the page was not seen)`;
  const cause = emptyCause(page, kind);
  if (cause === 'http_error') return `${source}: HTTP ${page.status}`;
  if (cause === 'blocked') return `${source}: blocked (HTTP ${page.status}, challenge or rate-limit page)`;
  if (cause === 'empty') return `${source}: 0 results (it searched and found nothing)`;
  return `${source}: 0 results (HTTP ${page.status}, a ${page.body.length}-character page that is neither results nor "nothing found"; the page layout may have changed)`;
}
