/**
 * Stock, ETF and index quotes with price history, from free sources with no
 * key. Yahoo first; when it rate-limits (HTTP 429, which it does readily) or
 * fails, Nasdaq's public quote API answers instead, and Yahoo is left alone
 * for a cool-down. Everything is cached briefly so several widgets polling
 * the same symbols cost one upstream request.
 */

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

export type Range = '1d' | '5d' | '1mo' | '3mo' | '6mo' | '1y';
export const RANGES: Range[] = ['1d', '5d', '1mo', '3mo', '6mo', '1y'];

export interface Quote {
  symbol: string;
  name?: string;
  price: number;
  change: number;
  changePct: number;
  up: boolean;
  previousClose?: number;
  sparkline: number[];
  /** Present when a range was asked for. t = epoch ms. */
  history?: Array<{ t: number; close: number }>;
  range?: Range;
  source: 'yahoo' | 'nasdaq';
  asOf: string;
  /** Set when another symbol stands in, e.g. SPY for the S&P 500 index. */
  proxy?: string;
}
export type QuoteResult = Quote | { symbol: string; error: string };

// ── Cache & cool-down ──────────────────────────────────────────────────────

const cache = new Map<string, { at: number; value: QuoteResult }>();
const ttl = (range?: Range) => (!range || range === '1d' ? 60_000 : 15 * 60_000);
let yahooCooldownUntil = 0;

// ── Yahoo ──────────────────────────────────────────────────────────────────

let yahooSession: { crumb: string; cookie: string; expiry: number } | null = null;

function extractCookies(response: Response): string {
  const hdrs = response.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof hdrs.getSetCookie === 'function') {
    return hdrs.getSetCookie().map((c) => c.split(';')[0].trim()).filter(Boolean).join('; ');
  }
  return (response.headers.get('set-cookie') ?? '')
    .split(/,\s*(?=[a-zA-Z0-9_-]+=)/).map((c) => c.split(';')[0].trim()).filter(Boolean).join('; ');
}

async function yahooAuth(): Promise<{ crumb: string; cookie: string } | null> {
  if (yahooSession && Date.now() < yahooSession.expiry) return yahooSession;
  try {
    const consent = await fetch('https://fc.yahoo.com/v1/test/acwf', { headers: { 'User-Agent': UA, Accept: '*/*' }, redirect: 'follow' });
    const cookie = extractCookies(consent);
    const crumbRes = await fetch('https://query1.finance.yahoo.com/v1/test/getcrumb', { headers: { 'User-Agent': UA, Cookie: cookie } });
    if (crumbRes.status === 429) { yahooCooldownUntil = Date.now() + 10 * 60_000; return null; }
    const crumb = (await crumbRes.text()).trim();
    if (!crumb || crumb.length > 30 || crumb.startsWith('<')) return null;
    yahooSession = { crumb, cookie, expiry: Date.now() + 50 * 60_000 };
    return yahooSession;
  } catch {
    return null;
  }
}

const YAHOO_RANGE: Record<Range, { range: string; interval: string }> = {
  '1d': { range: '1d', interval: '5m' },
  '5d': { range: '5d', interval: '30m' },
  '1mo': { range: '1mo', interval: '1d' },
  '3mo': { range: '3mo', interval: '1d' },
  '6mo': { range: '6mo', interval: '1d' },
  '1y': { range: '1y', interval: '1d' },
};

function downsample<T>(arr: T[], target: number): T[] {
  if (arr.length <= target) return arr;
  const out: T[] = [];
  const step = arr.length / target;
  for (let i = 0; i < target; i++) out.push(arr[Math.floor(i * step)]);
  out[out.length - 1] = arr[arr.length - 1];
  return out;
}

async function fromYahoo(symbol: string, range?: Range): Promise<Quote> {
  if (Date.now() < yahooCooldownUntil) throw new Error('Yahoo is cooling down after rate limiting.');
  const auth = await yahooAuth();
  const r = YAHOO_RANGE[range ?? '1d'];
  const q = `?range=${r.range}&interval=${r.interval}${auth ? `&crumb=${encodeURIComponent(auth.crumb)}` : ''}`;
  const headers = { 'User-Agent': UA, Accept: 'application/json', ...(auth ? { Cookie: auth.cookie } : {}) };
  let res = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}${q}`, { headers });
  if (!res.ok && res.status !== 429) res = await fetch(`https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}${q}`, { headers });
  if (res.status === 429) {
    yahooCooldownUntil = Date.now() + 10 * 60_000;
    throw new Error('Yahoo rate limited (HTTP 429).');
  }
  if (!res.ok) throw new Error(`Yahoo HTTP ${res.status}`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data = await res.json() as any;
  const result = data?.chart?.result?.[0];
  if (!result?.meta) throw new Error(data?.chart?.error?.description ?? 'Yahoo returned no data');
  const meta = result.meta;
  const price: number = meta.regularMarketPrice ?? 0;
  const prev: number = meta.previousClose ?? meta.chartPreviousClose ?? price;
  const ts: number[] = result.timestamp ?? [];
  const closes: Array<number | null> = result.indicators?.quote?.[0]?.close ?? [];
  const history = ts
    .map((t, i) => ({ t: t * 1000, close: closes[i] as number }))
    .filter((p) => typeof p.close === 'number' && !Number.isNaN(p.close));
  // For multi-day ranges, change is measured over the range.
  const base = range && range !== '1d' && history.length ? history[0].close : prev;
  const change = price - base;
  return {
    symbol,
    name: meta.longName ?? meta.shortName,
    price: +price.toFixed(2),
    change: +change.toFixed(2),
    changePct: base ? +((change / base) * 100).toFixed(2) : 0,
    up: change >= 0,
    previousClose: prev,
    sparkline: downsample(history.map((p) => p.close), 32),
    ...(range ? { history: downsample(history, 240), range } : {}),
    source: 'yahoo',
    asOf: new Date((meta.regularMarketTime ?? Date.now() / 1000) * 1000).toISOString(),
  };
}

// ── Nasdaq ─────────────────────────────────────────────────────────────────

/** Yahoo-style index symbols → what Nasdaq knows, or an ETF that tracks it. */
const NASDAQ_ALIAS: Record<string, { symbol: string; cls: string; proxy?: string }> = {
  '^GSPC': { symbol: 'SPY', cls: 'etf', proxy: 'SPY' },
  SPX: { symbol: 'SPY', cls: 'etf', proxy: 'SPY' },
  '^SPX': { symbol: 'SPY', cls: 'etf', proxy: 'SPY' },
  '^DJI': { symbol: 'DIA', cls: 'etf', proxy: 'DIA' },
  DJI: { symbol: 'DIA', cls: 'etf', proxy: 'DIA' },
  '^IXIC': { symbol: 'COMP', cls: 'index' },
  IXIC: { symbol: 'COMP', cls: 'index' },
  '^NDX': { symbol: 'NDX', cls: 'index' },
  '^RUT': { symbol: 'IWM', cls: 'etf', proxy: 'IWM' },
  '^VIX': { symbol: 'VIX', cls: 'index' },
};
const assetClassMemo = new Map<string, string>();

const num = (s: unknown) => {
  const n = parseFloat(String(s ?? '').replace(/[$,%+\s]/g, ''));
  return Number.isFinite(n) ? n : NaN;
};

async function nasdaqGet(path: string) {
  const res = await fetch(`https://api.nasdaq.com${path}`, {
    headers: {
      'User-Agent': UA,
      Accept: 'application/json, text/plain, */*',
      'Accept-Language': 'en-US,en;q=0.9',
      Origin: 'https://www.nasdaq.com',
      Referer: 'https://www.nasdaq.com/',
    },
  });
  if (!res.ok) throw new Error(`Nasdaq HTTP ${res.status}`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return res.json() as Promise<any>;
}

function isoDay(d: Date) { return d.toISOString().slice(0, 10); }

async function fromNasdaq(requested: string, range?: Range): Promise<Quote> {
  const alias = NASDAQ_ALIAS[requested.toUpperCase()];
  const symbol = (alias?.symbol ?? requested).toUpperCase().replace(/^\^/, '');
  const classes = alias ? [alias.cls] : assetClassMemo.has(symbol) ? [assetClassMemo.get(symbol)!] : ['stocks', 'etf', 'index'];

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let info: any = null;
  let cls = '';
  for (const c of classes) {
    const j = await nasdaqGet(`/api/quote/${encodeURIComponent(symbol)}/info?assetclass=${c}`);
    if (j?.data?.primaryData) { info = j.data; cls = c; break; }
  }
  if (!info) throw new Error(`Nasdaq does not know ${requested}`);
  assetClassMemo.set(symbol, cls);

  const p = info.primaryData;
  const price = num(p.lastSalePrice);
  let history: Array<{ t: number; close: number }> = [];

  if (!range || range === '1d') {
    try {
      const c = await nasdaqGet(`/api/quote/${encodeURIComponent(symbol)}/chart?assetclass=${cls}`);
      history = (c?.data?.chart ?? []).map((pt: { x: number; y: number }) => ({ t: pt.x, close: num(pt.y) }))
        .filter((pt: { close: number }) => Number.isFinite(pt.close));
    } catch { /* quote without a chart is still useful */ }
  } else {
    const days = { '5d': 9, '1mo': 35, '3mo': 95, '6mo': 186, '1y': 370 }[range];
    const from = new Date(Date.now() - days * 86_400_000);
    const h = await nasdaqGet(`/api/quote/${encodeURIComponent(symbol)}/historical?assetclass=${cls}&fromdate=${isoDay(from)}&todate=${isoDay(new Date())}&limit=400`);
    history = (h?.data?.tradesTable?.rows ?? [])
      .map((r: { date: string; close: string }) => ({ t: Date.parse(r.date), close: num(r.close) }))
      .filter((pt: { t: number; close: number }) => Number.isFinite(pt.t) && Number.isFinite(pt.close))
      .reverse();
    // Daily history lags until the close is posted; end the line at the live price.
    const last = history[history.length - 1];
    if (Number.isFinite(price) && (!last || isoDay(new Date(last.t)) !== isoDay(new Date()))) {
      history.push({ t: Date.now(), close: price });
    }
    if (range === '5d') history = history.slice(-5);
  }

  const dayChange = num(p.netChange);
  const prev = Number.isFinite(dayChange) ? price - dayChange : NaN;
  const base = range && range !== '1d' && history.length ? history[0].close : prev;
  const change = Number.isFinite(base) ? price - base : 0;
  return {
    symbol: requested,
    name: info.companyName,
    price: +price.toFixed(2),
    change: +change.toFixed(2),
    changePct: base ? +((change / base) * 100).toFixed(2) : 0,
    up: change >= 0,
    ...(Number.isFinite(prev) ? { previousClose: +prev.toFixed(2) } : {}),
    sparkline: downsample(history.map((pt) => pt.close), 32),
    ...(range ? { history: downsample(history, 240), range } : {}),
    source: 'nasdaq',
    asOf: new Date().toISOString(),
    ...(alias?.proxy ? { proxy: alias.proxy } : {}),
  };
}

// ── Public ─────────────────────────────────────────────────────────────────

export async function getQuote(symbol: string, range?: Range): Promise<QuoteResult> {
  const key = `${symbol.toUpperCase()}|${range ?? ''}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl(range)) return hit.value;

  let value: QuoteResult;
  try {
    value = await fromYahoo(symbol, range);
  } catch (yahooErr) {
    try {
      value = await fromNasdaq(symbol, range);
    } catch (nasdaqErr) {
      value = {
        symbol,
        error: `No quote for ${symbol}: ${(yahooErr as Error).message}; ${(nasdaqErr as Error).message}`,
      };
    }
  }
  // Cache failures briefly too, so a bad symbol is not retried on every poll.
  cache.set(key, { at: 'error' in value ? Date.now() - ttl(range) + 20_000 : Date.now(), value });
  return value;
}

export async function getQuotes(symbols: string[], range?: Range): Promise<QuoteResult[]> {
  // A few at a time: firing 14 requests at once is what trips rate limits.
  const out: QuoteResult[] = [];
  for (let i = 0; i < symbols.length; i += 4) {
    out.push(...await Promise.all(symbols.slice(i, i + 4).map((s) => getQuote(s, range))));
  }
  return out;
}
