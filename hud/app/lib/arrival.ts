/**
 * The arrival sequence (A108): after Engage on a first run the dashboard
 * starts empty and assembles itself, one widget at a time with a sound, while
 * Jarvis speaks two recorded lines. No model call and no live speech.
 *
 * This file holds the rules and the order of events, with everything that
 * touches the browser passed in, so `tests/arrival.test.mjs` can run it
 * without the app. `arrivalSequence.ts` supplies the real sounds, clips and
 * `jarvis:hud` open events.
 *
 * No imports.
 */

/** Settings key: 'pending' from Engage until the sequence has played, then 'shown'. */
export const ARRIVAL_KEY = 'jarvis_arrival_sequence';

export type ArrivalWidget =
  | 'clock' | 'system' | 'network' | 'map' | 'suit'
  | 'weather-home' | 'headlines' | 'stocks';

export type ArrivalLine = 'arrival-online' | 'arrival-ready';

/** On screen while each recorded line plays; the clips in `voice/tour-clips.json` say the same words. */
export const ARRIVAL_TEXT: Record<ArrivalLine, string> = {
  'arrival-online': 'Bringing your systems online.',
  'arrival-ready': 'All yours. Tap me and ask for anything.',
};

/** Always available: they need no account and no internet. Opened first. */
export const ARRIVAL_FIRST: ArrivalWidget[] = ['clock', 'system'];
/** The rest of the dashboard a new user had before this sequence existed. */
export const ARRIVAL_LOCAL: ArrivalWidget[] = ['network', 'map', 'suit'];

export interface LiveChecks {
  weather: boolean;
  headlines: boolean;
  markets: boolean;
}

export const NOTHING_LIVE: LiveChecks = { weather: false, headlines: false, markets: false };

/** Time between one widget and the next. */
export const ARRIVAL_STAGGER_MS = 650;
/** The home screen is still settling from the hand-off when the sequence starts. */
export const ARRIVAL_LEAD_MS = 450;
/** A live widget that has not answered by now is left out; the sequence never waits longer for the network. */
export const ARRIVAL_CHECK_MS = 2500;
/** A line that never reports its end stops holding the sequence after this long. */
export const ARRIVAL_LINE_MS = 6000;

type StoreRead = Pick<Storage, 'getItem'>;
type StoreWrite = Pick<Storage, 'getItem' | 'setItem'>;

/** Engage calls this. A machine that has already seen the sequence never sees it again. */
export function requestArrival(store: StoreWrite): boolean {
  try {
    if (store.getItem(ARRIVAL_KEY) === 'shown') return false;
    store.setItem(ARRIVAL_KEY, 'pending');
    return true;
  } catch {
    return false;
  }
}

export function arrivalPending(store: StoreRead): boolean {
  try {
    return store.getItem(ARRIVAL_KEY) === 'pending';
  } catch {
    return false;
  }
}

export function markArrivalShown(store: StoreWrite): void {
  try {
    store.setItem(ARRIVAL_KEY, 'shown');
  } catch {
    /* private mode: there was no 'pending' to read either, so it cannot repeat */
  }
}

/**
 * What comes after the first two. Each live widget whose first fetch worked
 * takes the place of one local widget, so the dashboard is always five panels
 * and, with nothing reachable, is exactly the five it used to be.
 */
export function arrivalRest(live: LiveChecks): ArrivalWidget[] {
  const fetched: ArrivalWidget[] = [];
  if (live.weather) fetched.push('weather-home');
  if (live.headlines) fetched.push('headlines');
  if (live.markets) fetched.push('stocks');
  return [...fetched, ...ARRIVAL_LOCAL.slice(0, ARRIVAL_LOCAL.length - fetched.length)];
}

/**
 * Asks for what the weather, headlines and markets widgets ask for when they
 * open, and reports which answered with something to show. `getJson` must
 * throw on a failed request. Weather is tried only for a place the user
 * typed: without one the widget asks for the device's location, and a
 * permission prompt must not interrupt the sequence.
 */
export async function checkLive(
  getJson: (url: string) => Promise<unknown>,
  location: string,
  marketSymbols: string,
): Promise<LiveChecks> {
  const attempt = async (probe: () => Promise<boolean>): Promise<boolean> => {
    try {
      return await probe();
    } catch {
      return false;
    }
  };
  const place = location.trim();
  const [weather, headlines, markets] = await Promise.all([
    attempt(async () => {
      if (!place) return false;
      // The look-up answers with a list, best match first.
      const found = await getJson(`/api/geocode?q=${encodeURIComponent(place)}`) as unknown;
      const spot = (Array.isArray(found) ? found[0] : found) as { lat?: number | string; lon?: number | string } | null | undefined;
      if (!spot?.lat || !spot?.lon) return false;
      const report = await getJson(`/api/weather?lat=${spot.lat}&lon=${spot.lon}`);
      return !!report && typeof report === 'object' && !('error' in report);
    }),
    attempt(async () => {
      const data = await getJson('/api/news-headlines') as { items?: unknown[] } | null;
      return Array.isArray(data?.items) && data.items.length > 0;
    }),
    attempt(async () => {
      const data = await getJson(`/api/stock-quote?symbols=${encodeURIComponent(marketSymbols)}`) as { quotes?: unknown[] } | null;
      return Array.isArray(data?.quotes) && data.quotes.length > 0;
    }),
  ]);
  return { weather, headlines, markets };
}

export interface ArrivalDeps {
  /** Opens one widget (the `jarvis:hud` open event). */
  open(widget: ArrivalWidget): void;
  /** The sound for the widget at this position (0-based). */
  sound(position: number): void;
  /** Plays a recorded line; resolves when it has ended or could not play. */
  say(line: ArrivalLine): Promise<void>;
  /** Cuts off the line that is playing. */
  hush(): void;
  /** Resolves with which live widgets have something to show. */
  check(): Promise<LiveChecks>;
  wait(ms: number): Promise<void>;
  /** Resolves when the user clicks or presses a key. */
  skipped: Promise<void>;
  /** Reduced motion: no stagger, everything opens together. */
  instant?: boolean;
}

export interface ArrivalResult {
  opened: ArrivalWidget[];
  skipped: boolean;
}

/**
 * Plays the sequence. Whatever happens (a skip, a dead network, a clip that
 * is missing, an error in a sound), every widget of the plan has been opened
 * by the time this resolves, so the user is never left with a bare dashboard.
 */
export async function runArrival(deps: ArrivalDeps): Promise<ArrivalResult> {
  const opened: ArrivalWidget[] = [];
  let skipped = false;
  void deps.skipped.then(() => { skipped = true; });
  /** Waits for `p`, but no longer than `ms` and not past a skip. */
  const until = async <T>(p: Promise<T>, ms: number, fallback: T): Promise<T> =>
    Promise.race([
      p.catch(() => fallback),
      deps.wait(ms).then(() => fallback),
      deps.skipped.then(() => fallback),
    ]);
  const pause = (ms: number) => until(deps.wait(ms), ms, undefined);
  const quietly = (fn: () => void) => { try { fn(); } catch { /* a sound or event that fails must not stop the rest */ } };
  const open = (widget: ArrivalWidget, withSound: boolean) => {
    if (opened.includes(widget)) return;
    const position = opened.length;
    opened.push(widget);
    quietly(() => deps.open(widget));
    if (withSound) quietly(() => deps.sound(position));
  };

  let live: LiveChecks = NOTHING_LIVE;
  let checked = false;
  const checking = deps.check().then((result) => { live = result; checked = true; }, () => { checked = true; });
  // The network gets ARRIVAL_CHECK_MS from the start, not from when the sequence gets round to it.
  const checkDeadline = deps.wait(ARRIVAL_CHECK_MS);

  try {
    const stagger = deps.instant ? 0 : ARRIVAL_STAGGER_MS;
    if (!deps.instant) await pause(ARRIVAL_LEAD_MS);

    let firstLine: Promise<void> = Promise.resolve();
    if (!skipped) firstLine = deps.say('arrival-online').catch(() => undefined);

    for (const widget of ARRIVAL_FIRST) {
      if (skipped) break;
      open(widget, true);
      if (stagger) await pause(stagger);
    }

    if (!skipped && !checked) {
      await Promise.race([checking, checkDeadline, deps.skipped]);
    }
    // After a skip nothing is waited for: whatever has answered so far decides.
    const rest = arrivalRest(live);

    for (const widget of rest) {
      if (skipped) break;
      open(widget, true);
      if (stagger) await pause(stagger);
    }

    if (!skipped) await until(firstLine, ARRIVAL_LINE_MS, undefined);
    if (!skipped) await until(deps.say('arrival-ready').catch(() => undefined), ARRIVAL_LINE_MS, undefined);
  } finally {
    // A skip, or anything that went wrong: the rest arrives at once, in silence.
    for (const widget of [...ARRIVAL_FIRST, ...arrivalRest(live)]) open(widget, false);
    if (skipped) quietly(() => deps.hush());
  }
  return { opened, skipped };
}
