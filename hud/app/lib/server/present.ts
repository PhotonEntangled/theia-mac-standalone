import { searchDuckDuckGoHtml } from '@/app/lib/ddg-html-search';
import { isLikelyPdfUrl, manufacturerHostsForPart, pickBestPdf, rankPdfCandidate, type RankedPdfCandidate } from '@/app/lib/datasheet-ranking';
import type { AiProxy } from '@/app/lib/aiProxy';
import type { WidgetBlock, WidgetSpec } from '@/app/lib/widgets';
import { getQuote, getQuotes, type Quote, type Range } from './marketData';
import { webLookup } from './webLookup';

/**
 * The composer behind the `present` tool. Given a topic it gathers real
 * material from several sources at once and returns it as a deck of ready-made
 * HUD panels: no model writes the panels, so they appear in the time the
 * sources take to answer rather than the 20-40 seconds a coded widget needs.
 *
 * Two recipes:
 *  - topic: overview, pictures, diagrams, key facts, a manual, videos, news.
 *  - market: price chart, the other indices, news, and an outlook.
 *
 * Each recipe has a fast half (free public APIs, a second or two) and a slow
 * half (web research through the account's AI, video and document search).
 * The client shows the fast half at once and adds the rest as it lands.
 */

export interface PresentPanel {
  key: string;
  title: string;
  kind: 'dynamic' | 'pdf';
  spec?: WidgetSpec;
  pdfSource?: string;
  /** How much room the panel wants in the deck, relative to the others (1 is ordinary). */
  weight?: number;
  /**
   * What the panel wears, so a deck is not a grid of identical boxes: pictures
   * float bare, the overview sits on glass, data sheets get the instrument
   * panel. Left out, the HUD picks from the content.
   */
  frame?: 'panel' | 'card' | 'bare' | 'media';
  /** Tints the frame, to set a panel apart (the outlook, the spec sheet). */
  tone?: 'accent' | 'amber' | 'violet' | 'mint';
}

export interface PresentRequest {
  topic: string;
  /** auto picks from the topic. tech adds diagrams and a manual. */
  kind?: 'auto' | 'general' | 'tech' | 'market';
  /** Ticker symbols, when the caller already knows them. */
  symbols?: string[];
}

/** What the fast half worked out, handed to the slow half so nothing is looked up twice. */
export interface PresentResolved {
  recipe: 'topic' | 'market';
  title: string;
  tech: boolean;
}

export interface PresentResult {
  deckTitle: string;
  /** One or two sentences for Jarvis to say. */
  summary: string;
  panels: PresentPanel[];
  resolved: PresentResolved;
}

const UA = 'JarvisClient/1.9 (desktop assistant)';
const FETCH_MS = 8_000;

async function getJson<T>(url: string, ms = FETCH_MS): Promise<T | null> {
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(ms),
      cache: 'no-store',
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function getText(url: string, ms = FETCH_MS): Promise<string | null> {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(ms), cache: 'no-store' });
    return res.ok ? await res.text() : null;
  } catch {
    return null;
  }
}

/** Resolves to null instead of hanging or throwing, so one slow source never holds up the deck. */
function within<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([
    promise.catch(() => null),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), ms)),
  ]);
}

const stripTags = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();

const titleCase = (s: string) => s.replace(/(^|\s)[a-z]/g, (c) => c.toUpperCase());

function sentences(text: string, count: number, max = 360): string {
  const parts = text.replace(/\s+/g, ' ').match(/[^.!?]+[.!?]+(\s|$)/g) ?? [text];
  return parts.slice(0, count).join('').trim().slice(0, max);
}

function hostOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url.slice(0, 40); }
}

// ── Markets ─────────────────────────────────────────────────────────────────

interface Instrument { symbol: string; name: string; index?: boolean }

const INDICES: Array<{ match: RegExp; instrument: Instrument }> = [
  { match: /\bs\s*(&|and)\s*p\b|s&p|\bsp\s*500\b|\bsmp\s*500\b|\bspx\b|standard (and|&) poor/i, instrument: { symbol: 'SPX', name: 'S&P 500', index: true } },
  { match: /\bnasdaq\b|\bixic\b/i, instrument: { symbol: 'IXIC', name: 'Nasdaq Composite', index: true } },
  { match: /\bdow\b|\bdjia\b|\bdji\b/i, instrument: { symbol: 'DJI', name: 'Dow Jones', index: true } },
  { match: /\brussell\b/i, instrument: { symbol: '^RUT', name: 'Russell 2000', index: true } },
  { match: /\bvix\b|\bvolatility index\b/i, instrument: { symbol: '^VIX', name: 'VIX', index: true } },
];

const COMPANIES: Record<string, Instrument> = {
  apple: { symbol: 'AAPL', name: 'Apple' }, microsoft: { symbol: 'MSFT', name: 'Microsoft' }, nvidia: { symbol: 'NVDA', name: 'Nvidia' },
  tesla: { symbol: 'TSLA', name: 'Tesla' }, amazon: { symbol: 'AMZN', name: 'Amazon' }, google: { symbol: 'GOOGL', name: 'Alphabet' },
  alphabet: { symbol: 'GOOGL', name: 'Alphabet' }, meta: { symbol: 'META', name: 'Meta' }, netflix: { symbol: 'NFLX', name: 'Netflix' },
  amd: { symbol: 'AMD', name: 'AMD' }, intel: { symbol: 'INTC', name: 'Intel' }, disney: { symbol: 'DIS', name: 'Disney' },
  palantir: { symbol: 'PLTR', name: 'Palantir' }, boeing: { symbol: 'BA', name: 'Boeing' }, coinbase: { symbol: 'COIN', name: 'Coinbase' },
};

const MARKET_WORDS = /\b(stock|stocks|share price|shares|ticker|the market|markets|index|indices|trading|wall street)\b/i;

function findInstruments(req: PresentRequest): Instrument[] {
  const given = (req.symbols ?? []).map((s) => s.trim().toUpperCase()).filter((s) => /^[\^A-Z][A-Z0-9.\-=]{0,9}$/.test(s));
  if (given.length) {
    return given.slice(0, 3).map((symbol) => {
      const bare = symbol.replace(/^\^/, '');
      const known = INDICES.find((i) => i.instrument.symbol.replace(/^\^/, '') === bare || (bare === 'GSPC' && i.instrument.symbol === 'SPX'))?.instrument;
      return known ?? { symbol, name: symbol };
    });
  }
  const topic = req.topic;
  const found: Instrument[] = INDICES.filter((i) => i.match.test(topic)).map((i) => i.instrument);
  if (found.length) return found.slice(0, 3);
  if (req.kind !== 'market' && !MARKET_WORDS.test(topic)) return [];
  for (const [word, instrument] of Object.entries(COMPANIES)) {
    if (new RegExp(`\\b${word}\\b`, 'i').test(topic)) found.push(instrument);
  }
  if (found.length) return found.slice(0, 3);
  const ticker = topic.match(/\b[A-Z]{2,5}\b/)?.[0];
  if (ticker) return [{ symbol: ticker, name: ticker }];
  // "How is the market doing" with nothing named: the broad index.
  return /\bmarkets?\b|wall street/i.test(topic) || req.kind === 'market' ? [INDICES[0].instrument] : [];
}

const isQuote = (q: unknown): q is Quote => !!q && typeof q === 'object' && !('error' in q) && typeof (q as Quote).price === 'number';

const money = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const signed = (n: number, suffix = '') => `${n >= 0 ? '+' : '−'}${Math.abs(n).toFixed(2)}${suffix}`;

type Point = { t: number; close: number };

function pctOver(history: Point[]): number | null {
  if (history.length < 2 || !history[0].close) return null;
  return ((history[history.length - 1].close - history[0].close) / history[0].close) * 100;
}

function chartLabels(history: Point[], range: Range): string[] {
  return history.map((p) => {
    // Some sources report seconds, others milliseconds.
    const d = new Date(p.t < 1e11 ? p.t * 1000 : p.t);
    return range === '1d'
      ? d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
      : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  });
}

function chartPanel(instrument: Instrument, day: Quote | null, longer: Quote | null, key: string): PresentPanel | null {
  const quote = day ?? longer;
  if (!quote) return null;
  const blocks: WidgetBlock[] = [
    {
      type: 'stat',
      label: quote.proxy ? `${instrument.name} (via ${quote.proxy})` : instrument.name,
      value: money(quote.price),
      delta: `${signed(quote.change)} (${signed(quote.changePct, '%')}) today`,
      trend: quote.up ? 'up' : 'down',
      size: 'lg',
    },
  ];
  const dayHistory = day?.history ?? [];
  if (dayHistory.length > 2) {
    blocks.push({ type: 'text', text: 'Today', tone: 'dim' });
    blocks.push({ type: 'chart', kind: 'area', labels: chartLabels(dayHistory, '1d'), series: [{ name: 'Today', values: dayHistory.map((p) => p.close) }], height: 130 });
  }
  const longHistory = longer?.history ?? [];
  if (longHistory.length > 2) {
    const move = pctOver(longHistory);
    blocks.push({ type: 'text', text: `Last 3 months${move === null ? '' : ` · ${signed(move, '%')}`}`, tone: 'dim' });
    blocks.push({ type: 'chart', kind: 'area', labels: chartLabels(longHistory, '3mo'), series: [{ name: '3 months', values: longHistory.map((p) => p.close) }], height: 130 });
    const closes = longHistory.map((p) => p.close);
    blocks.push({
      type: 'stats',
      items: [
        { label: '3-month high', value: money(Math.max(...closes)) },
        { label: '3-month low', value: money(Math.min(...closes)) },
        ...(quote.previousClose ? [{ label: 'Previous close', value: money(quote.previousClose) }] : []),
      ],
    });
  }
  const asOf = new Date(quote.asOf);
  blocks.push({
    type: 'text',
    text: `${quote.source === 'yahoo' ? 'Yahoo Finance' : 'Nasdaq'}${Number.isNaN(asOf.getTime()) ? '' : ` · as of ${asOf.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`}`,
    tone: 'dim',
  });
  return { key, title: `${instrument.name} — chart`, kind: 'dynamic', weight: 2.2, frame: 'card', spec: { title: instrument.name, size: 'lg', blocks } };
}

async function boardPanel(exclude: string[]): Promise<PresentPanel | null> {
  const board: Instrument[] = [
    { symbol: 'SPX', name: 'S&P 500' }, { symbol: 'IXIC', name: 'Nasdaq' }, { symbol: 'DJI', name: 'Dow' },
    { symbol: '^RUT', name: 'Russell 2000' }, { symbol: '^VIX', name: 'VIX' },
  ].filter((i) => !exclude.includes(i.symbol));
  const quotes = await getQuotes(board.map((i) => i.symbol));
  const rows = board
    .map((instrument, i) => ({ instrument, quote: quotes[i] }))
    .filter((row): row is { instrument: Instrument; quote: Quote } => isQuote(row.quote));
  if (!rows.length) return null;
  return {
    key: 'market-board',
    title: 'Markets today',
    kind: 'dynamic',
    // A column of numbers floating beside the chart, not another box.
    frame: 'bare',
    weight: 0.9,
    spec: {
      title: 'Markets today',
      blocks: rows.map(({ instrument, quote }): WidgetBlock => ({
        type: 'stat',
        label: instrument.name,
        value: money(quote.price),
        delta: signed(quote.changePct, '%'),
        trend: quote.up ? 'up' : 'down',
        size: 'sm',
      })),
    },
  };
}

// ── News ────────────────────────────────────────────────────────────────────

interface NewsItem { title: string; source: string; link: string; when: string }

function ago(date: Date): string {
  const mins = Math.max(0, Math.round((Date.now() - date.getTime()) / 60_000));
  if (mins < 60) return `${mins || 1}m ago`;
  if (mins < 60 * 24) return `${Math.round(mins / 60)}h ago`;
  return `${Math.round(mins / 1440)}d ago`;
}

async function news(query: string, limit = 7): Promise<NewsItem[]> {
  const xml = await getText(`https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`);
  if (!xml) return [];
  const items: NewsItem[] = [];
  for (const match of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const block = match[1];
    const pick = (tag: string) => block.match(new RegExp(`<${tag}[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${tag}>`))?.[1]?.trim() ?? '';
    const source = stripTags(pick('source'));
    let title = stripTags(pick('title'));
    if (source && title.endsWith(` - ${source}`)) title = title.slice(0, -source.length - 3);
    const link = pick('link');
    const date = new Date(pick('pubDate'));
    if (!title || !/^https?:\/\//.test(link)) continue;
    items.push({ title, source, link, when: Number.isNaN(date.getTime()) ? '' : ago(date) });
    if (items.length >= limit) break;
  }
  return items;
}

function newsPanel(items: NewsItem[], title: string): PresentPanel | null {
  if (!items.length) return null;
  return {
    key: 'news',
    title,
    kind: 'dynamic',
    frame: 'card',
    weight: 1.1,
    spec: {
      title,
      size: 'tall',
      blocks: [{
        type: 'list',
        items: items.map((n) => ({ title: n.title, subtitle: n.source, meta: n.when, action: { type: 'url', url: n.link } })),
      }],
    },
  };
}

// ── Wikipedia, Wikimedia Commons and Openverse ──────────────────────────────

interface WikiSummary {
  type?: string;
  title?: string;
  description?: string;
  extract?: string;
  thumbnail?: { source?: string };
  originalimage?: { source?: string };
  content_urls?: { desktop?: { page?: string } };
}

export interface GalleryImage { src: string; caption?: string; link?: string }

const wikiPath = (title: string) => encodeURIComponent(title.replace(/ /g, '_'));

async function wikiTitle(topic: string): Promise<string | null> {
  const data = await getJson<{ query?: { search?: Array<{ title?: string }> } }>(
    `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(topic)}&srlimit=1&format=json`,
  );
  return data?.query?.search?.[0]?.title ?? null;
}

const wikiSummary = (title: string) => getJson<WikiSummary>(`https://en.wikipedia.org/api/rest_v1/page/summary/${wikiPath(title)}`);

/** Interface furniture and audio that media listings include alongside real pictures. */
const JUNK_IMAGE = /(icon|logo|flag_of|symbol|commons-logo|wiki(media|source|quote|books)|edit-|question_book|ambox|padlock|red_pog|blank|stub|increase2|decrease2|steady2|loudspeaker|\.ogg|\.ogv|\.webm|\.mid)/i;

const fileCaption = (title = '') => title.replace(/^File:/, '').replace(/\.[a-z0-9]+$/i, '').replace(/_/g, ' ');

async function wikiImages(title: string, limit = 12): Promise<GalleryImage[]> {
  const data = await getJson<{ items?: Array<{ title?: string; type?: string; showInGallery?: boolean; caption?: { text?: string }; srcset?: Array<{ src?: string }> }> }>(
    `https://en.wikipedia.org/api/rest_v1/page/media-list/${wikiPath(title)}`,
  );
  const out: GalleryImage[] = [];
  for (const item of data?.items ?? []) {
    if (item.type !== 'image' || item.showInGallery === false || JUNK_IMAGE.test(item.title ?? '')) continue;
    // The last entry is the largest rendering the page offers.
    const src = item.srcset?.[item.srcset.length - 1]?.src ?? item.srcset?.[0]?.src;
    if (!src) continue;
    out.push({
      src: src.startsWith('//') ? `https:${src}` : src,
      caption: item.caption?.text?.trim().slice(0, 200) || fileCaption(item.title),
      link: item.title ? `https://commons.wikimedia.org/wiki/${wikiPath(item.title)}` : undefined,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** The words a picture of `name` has to mention to count as one, e.g. ["raspberry", "pi"]. */
function nameWords(name: string): string[] {
  const filler = new Set(['the', 'a', 'an', 'of', 'and', 'for', 'with', 'in', 'on']);
  return name
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ') // "Mercury (planet)" → "mercury"
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !filler.has(w));
}

/** True when the file's name or description mentions every word of the subject. */
function isAbout(words: string[], ...texts: string[]): boolean {
  const hay = ` ${texts.join(' ').toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `;
  return words.length > 0 && words.every((w) => hay.includes(` ${w} `) || (w.length >= 5 && hay.includes(w)));
}

/**
 * Technical drawings of the subject from Wikimedia Commons: pinouts,
 * schematics, block diagrams. Searches for files whose *name* carries the
 * subject, then keeps only those that are both about it and actually a
 * drawing. Returns nothing rather than something unrelated.
 */
async function diagramImages(name: string, limit = 8): Promise<GalleryImage[]> {
  const words = nameWords(name);
  if (!words.length) return [];
  type Page = { title?: string; index?: number; imageinfo?: Array<{ thumburl?: string; url?: string; descriptionurl?: string; mime?: string; extmetadata?: { ImageDescription?: { value?: string } } }> };
  const kinds = 'pinout|diagram|schematic|layout|block|wiring|gpio|cutaway|exploded|cross-section|anatomy|labeled|labelled';
  // intitle keeps the subject in the file name; the kind words then rank drawings first.
  const query = `intitle:"${name.replace(/["()]/g, ' ').trim()}" ${kinds.split('|').slice(0, 6).join(' OR ')}`;
  const data = await getJson<{ query?: { pages?: Record<string, Page> } }>(
    'https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&format=json' +
    `&gsrlimit=30&gsrsearch=${encodeURIComponent(query)}` +
    '&prop=imageinfo&iiprop=url%7Cmime%7Cextmetadata&iiurlwidth=1000&iiextmetadatafilter=ImageDescription',
  );
  const drawing = new RegExp(`\\b(${kinds})\\b`, 'i');
  const pages = Object.values(data?.query?.pages ?? {}).sort((x, y) => (x.index ?? 0) - (y.index ?? 0));
  const out: GalleryImage[] = [];
  for (const page of pages) {
    const info = page.imageinfo?.[0];
    if (!info || !/^image\//.test(info.mime ?? '') || JUNK_IMAGE.test(page.title ?? '')) continue;
    const title = fileCaption(page.title);
    const described = stripTags(info.extmetadata?.ImageDescription?.value ?? '');
    if (!isAbout(words, title, described)) continue;
    if (!drawing.test(`${title} ${described}`)) continue;
    const src = info.thumburl ?? info.url;
    if (!src) continue;
    out.push({ src, caption: described.slice(0, 160) || title, link: info.descriptionurl });
    if (out.length >= limit) break;
  }
  return out;
}

/** Openly licensed photos from many collections; fills the gallery when the encyclopedia page has few. */
async function openverseImages(query: string, limit = 8): Promise<GalleryImage[]> {
  const data = await getJson<{ results?: Array<{ url?: string; thumbnail?: string; title?: string; foreign_landing_url?: string; creator?: string }> }>(
    `https://api.openverse.org/v1/images/?q=${encodeURIComponent(query)}&page_size=${limit}&mature=false`,
    6_000,
  );
  return (data?.results ?? [])
    .filter((r) => r.url || r.thumbnail)
    .map((r) => ({
      src: (r.thumbnail || r.url)!,
      caption: [r.title, r.creator ? `by ${r.creator}` : ''].filter(Boolean).join(' · ').slice(0, 160),
      link: r.foreign_landing_url,
    }));
}

/**
 * Subjects that have pinouts, schematics and manuals. Kept to electronics and
 * computing on purpose: a broad list ("board", "machine", "instrument") made a
 * snowboard, a violin and a tractor "technical" and sent them hunting for
 * circuit diagrams.
 */
const TECH_WORDS = /\b(computers?|single-board|circuit board|development board|microcontrollers?|microprocessors?|processors?|integrated circuits?|chips?|semiconductors?|sensors?|electronic|electronics|transistors?|gpus?|cpus?|soc|system on a chip|fpga|router|modem|smartphones?|laptops?|tablet computers?|game consoles?|3d printers?|drones?|robots?|operating system|programming language|software framework|firmware|wi-fi|bluetooth|usb)\b/i;

// ── Topic recipe ────────────────────────────────────────────────────────────

async function topicFast(req: PresentRequest): Promise<PresentResult> {
  const topic = req.topic.trim();
  const title = (await wikiTitle(topic)) ?? topic;
  const [summary, pageImages] = await Promise.all([wikiSummary(title), wikiImages(title)]);
  const found = !!summary?.extract && summary.type !== 'disambiguation';
  const name = found ? summary?.title ?? title : titleCase(topic);
  const about = `${summary?.description ?? ''} ${summary?.extract ?? ''}`.slice(0, 600);
  const tech = req.kind === 'tech' || (req.kind !== 'general' && TECH_WORDS.test(about));

  const [diagrams, extra] = await Promise.all([
    tech ? diagramImages(name) : Promise.resolve<GalleryImage[]>([]),
    pageImages.length < 4 ? within(openverseImages(name), 6_500) : Promise.resolve<GalleryImage[] | null>([]),
  ]);

  const panels: PresentPanel[] = [];
  if (found && summary?.extract) {
    const lead = summary.originalimage?.source ?? summary.thumbnail?.source;
    const page = summary.content_urls?.desktop?.page;
    const blocks: WidgetBlock[] = [{ type: 'heading', text: name, subtitle: summary.description ? titleCase(summary.description) : undefined }];
    if (lead) blocks.push({ type: 'image', src: lead, alt: name });
    blocks.push({ type: 'text', text: summary.extract.slice(0, 1400) });
    if (page) blocks.push({ type: 'buttons', items: [{ label: 'Read the full article', action: { type: 'url', url: page } }] });
    panels.push({ key: 'overview', title: `${name} — overview`, kind: 'dynamic', weight: 1.7, frame: 'card', spec: { title: name, size: 'lg', blocks } });
  }

  const seen = new Set<string>();
  const photos = [...pageImages, ...(extra ?? [])].filter((img) => !seen.has(img.src) && !!seen.add(img.src)).slice(0, 14);
  if (photos.length) {
    panels.push({ key: 'gallery', title: `${name} — pictures`, kind: 'dynamic', weight: 1.5, frame: 'bare', spec: { title: 'Pictures', size: 'lg', blocks: [{ type: 'gallery', images: photos }] } });
  }
  const fresh = diagrams.filter((img) => !seen.has(img.src));
  if (fresh.length) {
    panels.push({ key: 'diagrams', title: `${name} — diagrams & pinouts`, kind: 'dynamic', weight: 1.3, frame: 'bare', spec: { title: 'Diagrams', size: 'lg', blocks: [{ type: 'gallery', images: fresh }] } });
  }

  return {
    deckTitle: name,
    summary: found && summary?.extract ? sentences(summary.extract, 2) : '',
    panels,
    resolved: { recipe: 'topic', title: name, tech },
  };
}

async function factsPanel(name: string, tech: boolean, proxy: AiProxy): Promise<PresentPanel | null> {
  const result = await webLookup(
    proxy,
    tech ? `${name} specifications` : `${name} key facts`,
    tech
      ? 'facts: array of up to 10 objects {label, value} giving concrete specifications (processor, memory, connectivity, ports, power, dimensions, price, release date) with short values; versions: array of up to 6 objects {name, note} for the main models or versions, if there are any'
      : 'facts: array of up to 10 objects {label, value} giving the most important concrete facts (dates, figures, places, people, sizes) with short values',
  );
  const answer = (result.answer ?? {}) as { facts?: Array<{ label?: unknown; value?: unknown }>; versions?: Array<{ name?: unknown; note?: unknown }> };
  const rows = (Array.isArray(answer.facts) ? answer.facts : [])
    .filter((f) => f && typeof f.label === 'string' && (typeof f.value === 'string' || typeof f.value === 'number'))
    .slice(0, 10)
    .map((f) => [String(f.label).slice(0, 40), String(f.value).slice(0, 120)]);
  if (!rows.length) return null;
  const versions = (Array.isArray(answer.versions) ? answer.versions : []).filter((v) => v && typeof v.name === 'string').slice(0, 6);
  const sources = result.sources.slice(0, 3);

  const blocks: WidgetBlock[] = [{ type: 'table', columns: [tech ? 'Spec' : 'Fact', ''], rows }];
  if (versions.length) {
    blocks.push({ type: 'divider' });
    blocks.push({ type: 'list', items: versions.map((v) => ({ title: String(v.name).slice(0, 60), subtitle: typeof v.note === 'string' ? v.note.slice(0, 120) : undefined })) });
  }
  if (sources.length) {
    blocks.push({ type: 'list', items: sources.map((url) => ({ title: hostOf(url), meta: 'source', action: { type: 'url', url } })) });
  }
  return { key: 'facts', title: `${name} — ${tech ? 'specs' : 'key facts'}`, kind: 'dynamic', weight: 1.2, frame: 'panel', tone: 'violet', spec: { title: tech ? 'Specifications' : 'Key facts', size: 'tall', blocks } };
}

async function manualPanel(name: string): Promise<PresentPanel | null> {
  const hosts = manufacturerHostsForPart(name);
  const batches = await Promise.all([
    searchDuckDuckGoHtml(`${name} datasheet filetype:pdf`, 8).catch(() => []),
    searchDuckDuckGoHtml(`${name} user manual OR "getting started" guide pdf`, 8).catch(() => []),
  ]);
  const ranked = new Map<string, RankedPdfCandidate>();
  for (const row of batches.flat()) {
    const candidate = rankPdfCandidate(row, name, hosts);
    const prev = ranked.get(candidate.url);
    if (!prev || candidate.score > prev.score) ranked.set(candidate.url, candidate);
  }
  const best = pickBestPdf([...ranked.values()].sort((a, b) => b.score - a.score));
  if (!best || !isLikelyPdfUrl(best.url)) return null;
  return { key: 'manual', title: `${name} — manual`, kind: 'pdf', pdfSource: best.url, weight: 1.8, frame: 'media' };
}

interface Video { id: string; title: string; channel?: string; duration?: string | null }

async function videosPanel(name: string, origin: string): Promise<PresentPanel | null> {
  const data = await getJson<{ videos?: Video[] }>(`${origin}/api/youtube/search?q=${encodeURIComponent(`${name} explained`)}`, 10_000);
  const videos = (data?.videos ?? []).filter((v) => v.id && v.title).slice(0, 6);
  if (!videos.length) return null;
  return {
    key: 'videos',
    title: `${name} — videos`,
    kind: 'dynamic',
    weight: 1.3,
    frame: 'card',
    spec: {
      title: 'Videos',
      size: 'lg',
      blocks: [{ type: 'video', videos: videos.map((v) => ({ id: v.id, title: v.title, channel: v.channel, duration: v.duration ?? undefined })) }],
    },
  };
}

async function topicSlow(name: string, tech: boolean, proxy: AiProxy | null, origin: string): Promise<PresentPanel[]> {
  const panels = await Promise.all([
    proxy ? within(factsPanel(name, tech, proxy), 28_000) : Promise.resolve(null),
    tech ? within(manualPanel(name), 14_000) : Promise.resolve(null),
    within(videosPanel(name, origin), 12_000),
    within(news(name, 6).then((items) => newsPanel(items, `${name} — latest news`)), 9_000),
  ]);
  return panels.filter((p): p is PresentPanel => !!p);
}

// ── Market recipe ───────────────────────────────────────────────────────────

async function marketFast(instruments: Instrument[]): Promise<PresentResult> {
  const lead = instruments[0];
  const [charts, board, headlines] = await Promise.all([
    Promise.all(instruments.map(async (instrument, i) => {
      const [day, longer] = await Promise.all([getQuote(instrument.symbol, '1d'), getQuote(instrument.symbol, '3mo')]);
      return { instrument, day: isQuote(day) ? day : null, longer: isQuote(longer) ? longer : null, key: `chart-${i}` };
    })),
    within(boardPanel(instruments.map((i) => i.symbol)), 9_000),
    within(news(lead.index ? `${lead.name} stock market` : `${lead.name} stock`, 7), 9_000),
  ]);

  const panels: PresentPanel[] = [];
  for (const c of charts) {
    const panel = chartPanel(c.instrument, c.day, c.longer, c.key);
    if (panel) panels.push(panel);
  }
  const newsP = newsPanel(headlines ?? [], `${lead.name} — news`);
  if (newsP) panels.push(newsP);
  if (board) panels.push(board);

  const first = charts[0];
  const quote = first.day ?? first.longer;
  const move = first.longer?.history ? pctOver(first.longer.history) : null;
  const summary = quote
    ? `${lead.name} is at ${money(quote.price)}, ${quote.up ? 'up' : 'down'} ${Math.abs(quote.changePct).toFixed(2)} percent today` +
      (move === null ? '.' : `, and ${move >= 0 ? 'up' : 'down'} ${Math.abs(move).toFixed(1)} percent over three months.`)
    : '';

  return {
    deckTitle: instruments.map((i) => i.name).join(' · '),
    summary,
    panels,
    resolved: { recipe: 'market', title: lead.name, tech: false },
  };
}

async function outlookPanel(name: string, proxy: AiProxy): Promise<PresentPanel | null> {
  const month = new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  const result = await webLookup(
    proxy,
    `${name} outlook forecast analysts ${month}`,
    'summary: two sentences on what analysts and strategists currently expect; bull_case: one sentence; bear_case: one sentence; ' +
    'targets: array of up to 5 objects {firm, target, note} with published price or index targets and who set them (an empty array if none are stated); ' +
    'watch: array of up to 4 short strings naming upcoming events or data to watch',
  );
  const a = (result.answer ?? {}) as { summary?: unknown; bull_case?: unknown; bear_case?: unknown; targets?: Array<{ firm?: unknown; target?: unknown; note?: unknown }>; watch?: unknown[] };
  const str = (v: unknown, max = 320) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  if (!str(a.summary)) return null;
  const targets = (Array.isArray(a.targets) ? a.targets : [])
    .filter((t) => t && str(t.firm, 60) && (typeof t.target === 'string' || typeof t.target === 'number'))
    .slice(0, 5);
  const watch = (Array.isArray(a.watch) ? a.watch : []).map((w) => str(w, 100)).filter(Boolean).slice(0, 4);

  const blocks: WidgetBlock[] = [{ type: 'text', text: str(a.summary, 500) }];
  if (str(a.bull_case)) blocks.push({ type: 'text', text: `▲ Bull case — ${str(a.bull_case)}`, tone: 'accent' });
  if (str(a.bear_case)) blocks.push({ type: 'text', text: `▼ Bear case — ${str(a.bear_case)}`, tone: 'warn' });
  if (targets.length) {
    blocks.push({ type: 'table', columns: ['Firm', 'Target', ''], rows: targets.map((t) => [str(t.firm, 40), String(t.target).slice(0, 24), str(t.note, 60)]) });
  }
  if (watch.length) blocks.push({ type: 'list', items: watch.map((w) => ({ title: w, meta: 'watch' })) });
  if (result.sources.length) {
    blocks.push({ type: 'list', items: result.sources.slice(0, 3).map((url) => ({ title: hostOf(url), meta: 'source', action: { type: 'url', url } })) });
  }
  blocks.push({
    type: 'text',
    text: `Gathered from published commentary${result.confidence === 'low' ? ' (thin sourcing)' : ''}. It is what others expect, not a prediction or advice.`,
    tone: 'dim',
  });
  return { key: 'outlook', title: `${name} — outlook`, kind: 'dynamic', weight: 1.4, frame: 'panel', tone: 'amber', spec: { title: 'Outlook', size: 'tall', blocks } };
}

// ── Entry points ────────────────────────────────────────────────────────────

/** The panels that need no AI and little time. Decides the recipe. */
export async function presentFast(req: PresentRequest): Promise<PresentResult> {
  const instruments = req.kind === 'general' || req.kind === 'tech' ? [] : findInstruments(req);
  if (instruments.length) {
    const market = await marketFast(instruments);
    // No quote at all means the "ticker" was not one; show the topic instead.
    if (market.panels.some((p) => p.key.startsWith('chart-'))) return market;
  }
  return topicFast(req);
}

/** The panels that take research, for what presentFast resolved. */
export async function presentSlow(resolved: PresentResolved, proxy: AiProxy | null, origin: string): Promise<PresentPanel[]> {
  const title = resolved.title.trim().slice(0, 120);
  if (!title) return [];
  if (resolved.recipe === 'market') {
    if (!proxy) return [];
    const panel = await within(outlookPanel(title, proxy), 30_000);
    return panel ? [panel] : [];
  }
  return topicSlow(title, resolved.tech, proxy, origin);
}
