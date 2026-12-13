// Honest empty and loading states in widgets (A118).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  HEADLINES_START, agendaFootnote, agendaNotice, headlinesAfter, headlinesView,
  loadCalendar, loadHeadlines, pricesAsOf,
} from '../app/lib/widgetStates.ts';

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

/** A stand-in for fetch: each route answers with [status, body], or throws. */
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url) => {
    calls.push(url);
    const key = Object.keys(routes).find((k) => url.startsWith(k));
    if (!key) throw new Error(`unexpected request: ${url}`);
    const answer = routes[key];
    if (answer instanceof Error) throw answer;
    const [status, body] = answer;
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  fn.calls = calls;
  return fn;
}

const range = { timeMin: '2026-01-01T00:00:00.000Z', timeMax: '2026-01-06T00:00:00.000Z' };
const event = { title: 'Standup', start: '2026-01-02T09:00:00', allDay: false };

// ── Agenda ───────────────────────────────────────────────────────────────────

test('agenda: with no calendar connected it says "Connect a calendar", not "Schedule clear"', async () => {
  const f = fakeFetch({ '/api/mcp/dynamic': [200, { configured: false, connected: false }] });
  const cal = await loadCalendar(f, { ...range, icalUrl: null });
  assert.deepEqual(cal, { status: 'none', events: [] });
  assert.deepEqual(f.calls, ['/api/mcp/dynamic'], 'no events request without a calendar');

  const n = agendaNotice(0, cal.status);
  assert.equal(n.title, 'Connect a calendar');
  assert.equal(n.action.kind, 'connect');
});

test('agenda: a connected calendar that fails says "Could not reach your calendar" and offers a retry', async () => {
  for (const eventsAnswer of [[503, { error: 'Google Calendar MCP not connected', events: [] }], [500, { error: 'boom' }], new TypeError('Failed to fetch')]) {
    const f = fakeFetch({ '/api/mcp/dynamic': [200, { connected: true }], '/api/mcp/calendar-events': eventsAnswer });
    const cal = await loadCalendar(f, { ...range, icalUrl: '' });
    assert.equal(cal.status, 'failed');
    const n = agendaNotice(0, cal.status);
    assert.equal(n.title, 'Could not reach your calendar');
    assert.deepEqual(n.action, { kind: 'retry', label: 'Try again' });
  }
});

test('agenda: a failed iCal feed, or a status check that does not answer, is a failure and not an empty schedule', async () => {
  const ical = fakeFetch({ '/api/mcp/dynamic': [200, { connected: false }], '/api/ical': [502, { error: 'Fetch failed: 404' }] });
  assert.equal((await loadCalendar(ical, { ...range, icalUrl: 'https://example.com/a.ics' })).status, 'failed');

  const down = fakeFetch({ '/api/mcp/dynamic': new TypeError('Failed to fetch') });
  assert.equal((await loadCalendar(down, { ...range, icalUrl: null })).status, 'failed');

  const bad = fakeFetch({ '/api/mcp/dynamic': [500, { error: 'x' }] });
  assert.equal((await loadCalendar(bad, { ...range, icalUrl: null })).status, 'failed');
});

test('agenda: "Schedule clear" only when a calendar answered with nothing', async () => {
  const f = fakeFetch({ '/api/mcp/dynamic': [200, { connected: true }], '/api/mcp/calendar-events': [200, { events: [] }] });
  const cal = await loadCalendar(f, { ...range, icalUrl: null });
  assert.equal(cal.status, 'ok');
  const n = agendaNotice(0, cal.status);
  assert.equal(n.title, 'Schedule clear');
  assert.equal(n.action, undefined);
  assert.match(f.calls[1], /timeMin=2026-01-01T00%3A00%3A00.000Z&timeMax=.*&maxResults=20$/);
});

test('agenda: events come from Google, or from the iCal feed when Google is not connected or fails', async () => {
  const google = fakeFetch({ '/api/mcp/dynamic': [200, { connected: true }], '/api/mcp/calendar-events': [200, { events: [event] }] });
  assert.deepEqual(await loadCalendar(google, { ...range, icalUrl: 'https://example.com/a.ics' }), { status: 'ok', events: [event] });
  assert.equal(google.calls.length, 2, 'the iCal feed is not asked when Google answered');

  const ical = fakeFetch({ '/api/mcp/dynamic': [200, { connected: false }], '/api/ical': [200, { events: [event] }] });
  assert.deepEqual(await loadCalendar(ical, { ...range, icalUrl: ' https://example.com/a.ics ' }), { status: 'ok', events: [event] });
  assert.equal(ical.calls[1], `/api/ical?url=${encodeURIComponent('https://example.com/a.ics')}`);

  const fallback = fakeFetch({ '/api/mcp/dynamic': [200, { connected: true }], '/api/mcp/calendar-events': [500, {}], '/api/ical': [200, { events: [event] }] });
  assert.equal((await loadCalendar(fallback, { ...range, icalUrl: 'https://example.com/a.ics' })).status, 'ok');
});

test('agenda: with rows on screen there is no empty notice, and a failed calendar is still said', () => {
  assert.equal(agendaNotice(2, 'failed'), null);
  assert.match(agendaFootnote(2, 'failed'), /Could not reach your calendar/);
  assert.equal(agendaFootnote(2, 'ok'), null);
  assert.equal(agendaFootnote(2, 'none'), null);
  assert.equal(agendaFootnote(0, 'failed'), null, 'the full notice covers it');
});

// ── Headlines ────────────────────────────────────────────────────────────────

test('headlines: a failed first request stops the spinner and shows the failed state', async () => {
  assert.equal(headlinesView(HEADLINES_START, true), 'loading');
  for (const answer of [[502, { error: 'Failed to fetch news feed' }], new TypeError('Failed to fetch'), [200, { nope: true }]]) {
    const result = await loadHeadlines(fakeFetch({ '/api/news-headlines': answer }));
    assert.equal(result.ok, false);
    assert.ok(result.reason, 'the raw reason is kept for Details');
    const state = headlinesAfter(HEADLINES_START, result);
    assert.equal(headlinesView(state, false), 'failed');
  }
});

test('headlines: a retry spins only while its request is out, then shows the headlines', async () => {
  const failed = headlinesAfter(HEADLINES_START, { ok: false, reason: 'HTTP 502' });
  assert.equal(headlinesView(failed, true), 'loading');
  assert.equal(headlinesView(failed, false), 'failed');
  const items = Array.from({ length: 20 }, (_, i) => ({ title: `Story ${i}`, link: '' }));
  const result = await loadHeadlines(fakeFetch({ '/api/news-headlines': [200, { items }] }));
  const state = headlinesAfter(failed, result);
  assert.equal(state.items.length, 12);
  assert.equal(state.failed, false);
  assert.equal(headlinesView(state, false), 'list');
});

test('headlines: a failed refresh keeps the headlines on screen and marks them as not updating', () => {
  const good = headlinesAfter(HEADLINES_START, { ok: true, items: [{ title: 'A', link: '' }] });
  const after = headlinesAfter(good, { ok: false, reason: 'offline' });
  assert.deepEqual(after.items, good.items);
  assert.equal(after.failed, true);
  assert.equal(headlinesView(after, false), 'list');
  assert.equal(headlinesView(after, true), 'list', 'a retry does not blank the list');
});

test('headlines: a feed that answers with nothing is "empty", not a failure', () => {
  const state = headlinesAfter(HEADLINES_START, { ok: true, items: [] });
  assert.equal(headlinesView(state, false), 'empty');
});

// ── Stocks ───────────────────────────────────────────────────────────────────

test('stocks: the line gives the time of the last good prices and says when a refresh failed', () => {
  const at = new Date(2026, 0, 5, 15, 42).getTime();
  const time = new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  assert.deepEqual(pricesAsOf(null, true, at), { text: '', stale: false });
  assert.deepEqual(pricesAsOf(at, false, at + 30_000), { text: `Prices as of ${time}`, stale: false });
  assert.deepEqual(pricesAsOf(at, true, at + 90_000), { text: `Could not refresh. Prices from ${time}`, stale: true });
  assert.equal(pricesAsOf(at, false, at + 10 * 60_000).stale, true, 'old prices are marked even with no failed request');
  assert.match(pricesAsOf(at, true, at + 2 * 86400_000).text, /Jan|5/, 'another day shows the date as well');
});

// ── Wiring ───────────────────────────────────────────────────────────────────

test('the widgets use these states', () => {
  const agenda = read('app/components/HUD/widgets/AgendaWidget.tsx');
  assert.match(agenda, /agendaNotice\(items\.length, calendar\)/);
  assert.match(agenda, /loadCalendar\(/);
  assert.doesNotMatch(agenda, /Schedule clear/, 'the text comes from agendaNotice only');

  const headlines = read('app/components/HUD/widgets/HeadlinesWidget.tsx');
  assert.match(headlines, /headlinesView\(state, loading\)/);
  assert.match(headlines, /onRetry=\{retry\}/);

  const stocks = read('app/components/HUD/widgets/StocksWidget.tsx');
  assert.match(stocks, /pricesAsOf\(updatedAt, !!failure\)/);
});

test('"No TV found", "No media player found" and "No cameras yet" each come with a button', () => {
  const tv = read('app/components/HUD/widgets/TVWidget.tsx');
  assert.match(tv, /title="No TV found"[^>]*actionLabel=/);
  const ha = read('app/components/pages/HomeAssistantPage.tsx');
  assert.match(ha, /title="No media player found"[\s\S]{0,200}actionLabel=/);
  const cams = read('app/components/pages/SecurityCameras.tsx');
  assert.match(cams, /No cameras yet<\/div>[\s\S]{0,300}<button/);
});
