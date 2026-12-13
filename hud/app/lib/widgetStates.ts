/**
 * What a home-screen widget should say when it has nothing to show (A118).
 * "Nothing there", "could not get it" and "not set up" are three different
 * things; these helpers keep them apart so a widget never reports an empty
 * calendar or a loading feed when the request in fact failed.
 *
 * No React and no imports here, so the tests can run it directly.
 */

type FetchLike = (url: string) => Promise<{ ok: boolean; status?: number; json: () => Promise<unknown> }>;

// ── Agenda ───────────────────────────────────────────────────────────────────

export interface CalendarEvent { title: string; start: string; allDay: boolean }

/** `ok`: a calendar answered. `failed`: one is set up but did not answer.
 *  `none`: no calendar is connected on this computer. */
export type CalendarStatus = 'ok' | 'failed' | 'none';

export interface CalendarResult { status: CalendarStatus; events: CalendarEvent[] }

/**
 * Events from the connected calendar: Google Calendar when it is connected,
 * otherwise the saved iCal feed. Never throws; a failure is reported as
 * `failed`, and having neither as `none`.
 */
export async function loadCalendar(
  fetchFn: FetchLike,
  opts: { icalUrl?: string | null; timeMin: string; timeMax: string },
): Promise<CalendarResult> {
  const icalUrl = (opts.icalUrl ?? '').trim();
  let googleFailed = false;

  let connected = false;
  try {
    const res = await fetchFn('/api/mcp/dynamic');
    if (res.ok) connected = !!((await res.json()) as { connected?: boolean } | null)?.connected;
    else googleFailed = true;
  } catch {
    // The status check itself did not answer. Only a failure if there is
    // nothing else to try: an iCal feed below can still answer.
    googleFailed = true;
  }

  if (connected) {
    try {
      const res = await fetchFn(`/api/mcp/calendar-events?timeMin=${encodeURIComponent(opts.timeMin)}&timeMax=${encodeURIComponent(opts.timeMax)}&maxResults=20`);
      const data = (await res.json()) as { events?: CalendarEvent[] } | null;
      if (res.ok && Array.isArray(data?.events)) return { status: 'ok', events: data.events };
    } catch { /* reported below */ }
    googleFailed = true;
  }

  if (icalUrl) {
    try {
      const res = await fetchFn(`/api/ical?url=${encodeURIComponent(icalUrl)}`);
      const data = (await res.json()) as { events?: CalendarEvent[] } | null;
      if (res.ok && Array.isArray(data?.events)) return { status: 'ok', events: data.events };
    } catch { /* reported below */ }
    return { status: 'failed', events: [] };
  }

  return { status: googleFailed ? 'failed' : 'none', events: [] };
}

export type AgendaAction = 'retry' | 'connect';

export interface AgendaNotice {
  kind: 'clear' | 'unreachable' | 'connect';
  title: string;
  detail: string;
  action?: { kind: AgendaAction; label: string };
}

/**
 * What the agenda says when it has no rows to draw, or `null` when it has
 * rows. "Schedule clear" is only said when a calendar actually answered.
 */
export function agendaNotice(itemCount: number, calendar: CalendarStatus): AgendaNotice | null {
  if (itemCount > 0) return null;
  if (calendar === 'failed') {
    return {
      kind: 'unreachable',
      title: 'Could not reach your calendar',
      detail: 'Your events may be missing',
      action: { kind: 'retry', label: 'Try again' },
    };
  }
  if (calendar === 'none') {
    return {
      kind: 'connect',
      title: 'Connect a calendar',
      detail: 'No calendar is connected yet',
      action: { kind: 'connect', label: 'Open Settings' },
    };
  }
  return { kind: 'clear', title: 'Schedule clear', detail: 'Next 5 days' };
}

/** A one-line warning for an agenda that has rows (local tasks) but whose
 *  calendar did not answer, so the list is not mistaken for the whole day. */
export function agendaFootnote(itemCount: number, calendar: CalendarStatus): string | null {
  if (itemCount > 0 && calendar === 'failed') return 'Could not reach your calendar. Showing your tasks only.';
  return null;
}

// ── Headlines ────────────────────────────────────────────────────────────────

export interface Headline { title: string; link: string }

export type HeadlinesResult = { ok: true; items: Headline[] } | { ok: false; reason: string };

/** One request for the headlines. Never throws. */
export async function loadHeadlines(fetchFn: FetchLike, limit = 12): Promise<HeadlinesResult> {
  try {
    const res = await fetchFn('/api/news-headlines');
    const data = (await res.json().catch(() => null)) as { items?: Headline[]; error?: string } | null;
    if (!res.ok) return { ok: false, reason: data?.error || `HTTP ${res.status ?? ''}`.trim() };
    if (!Array.isArray(data?.items)) return { ok: false, reason: 'The feed sent nothing readable' };
    return { ok: true, items: data.items.slice(0, limit) };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

export interface HeadlinesState {
  /** `null` until the first request has come back, either way. */
  items: Headline[] | null;
  /** The latest request failed. */
  failed: boolean;
  /** Raw reason for the latest failure, for a Details view. */
  reason: string;
}

export const HEADLINES_START: HeadlinesState = { items: null, failed: false, reason: '' };

/** State after a request comes back. A failure keeps the headlines already on
 *  screen; with none on screen it leaves an empty list, not a spinner. */
export function headlinesAfter(prev: HeadlinesState, result: HeadlinesResult): HeadlinesState {
  if (result.ok) return { items: result.items, failed: false, reason: '' };
  return { items: prev.items ?? [], failed: true, reason: result.reason };
}

export type HeadlinesView = 'loading' | 'failed' | 'empty' | 'list';

/** Which of its four faces the headlines widget shows. `loading` only while
 *  a request is actually out; a failed request never leaves it spinning. */
export function headlinesView(state: HeadlinesState, loading: boolean): HeadlinesView {
  if (state.items && state.items.length > 0) return 'list';
  if (loading) return 'loading';
  if (state.failed) return 'failed';
  return state.items === null ? 'loading' : 'empty';
}

// ── Stocks ───────────────────────────────────────────────────────────────────

/** The line under the quotes: when the prices on screen were fetched, and
 *  whether the latest refresh failed. Empty when there are no prices yet. */
export function pricesAsOf(
  updatedAt: number | null,
  refreshFailed: boolean,
  now: number = Date.now(),
): { text: string; stale: boolean } {
  if (updatedAt == null) return { text: '', stale: false };
  const at = new Date(updatedAt);
  const sameDay = at.toDateString() === new Date(now).toDateString();
  const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const when = sameDay ? time : `${at.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
  // Refreshes run every minute; three missed in a row is old even if no request has failed outright.
  const old = now - updatedAt > 3 * 60_000;
  if (refreshFailed) return { text: `Could not refresh. Prices from ${when}`, stale: true };
  return { text: `Prices as of ${when}`, stale: old };
}
