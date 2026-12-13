import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// telemetry.ts imports its neighbours without a file ending, as the app's
// bundler allows. This lets Node find them; nothing in the module is replaced.
register(`data:text/javascript,${encodeURIComponent(`
  export async function resolve(specifier, context, next) {
    if (/^\\.\\.?\\//.test(specifier) && !/\\.[a-z]+$/.test(specifier)) {
      try { return await next(specifier + '.ts', context); } catch {}
    }
    return next(specifier, context);
  }
`)}`);

// A stand-in for the desktop window: an event target with the account channel
// the real preload exposes. Everything sent is kept in `sent`.
const sent = [];
const win = new EventTarget();
win.electron = { cloud: { telemetry: async (batch) => { sent.push(batch); return { ok: true, status: 200 }; } } };
globalThis.window = win;
globalThis.document = Object.assign(new EventTarget(), { visibilityState: 'visible' });

const { trackFeature } = await import('../app/lib/telemetry.ts');

const hud = (detail) => win.dispatchEvent(new CustomEvent('jarvis:hud', { detail }));

/** Sends what is queued, the way closing the window does, and returns the feature events. */
async function flushed() {
  sent.length = 0;
  win.dispatchEvent(new Event('pagehide'));
  await new Promise((r) => setTimeout(r, 10));
  return sent.flatMap((batch) => batch.events);
}

test('opening a widget queues one widget event with its name', async () => {
  trackFeature('app', 'open'); // what app/page.tsx does at launch; this starts the listening
  await flushed();

  hud({ command: 'open', widget: 'weather-home' });
  const events = await flushed();

  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'widget');
  assert.equal(events[0].name, 'weather-home');
  assert.deepEqual(Object.keys(events[0]).sort(), ['at', 'kind', 'name']);
});

test('only the name leaves: titles, settings and ids in the event are not sent', async () => {
  hud({ command: 'open', widget: 'dynamic', title: 'my private note', module_id: 'x1', widget_config: { spec: { text: 'said aloud' } } });
  const events = await flushed();

  assert.equal(events.length, 1);
  assert.equal(JSON.stringify(events[0]).includes('private'), false);
  assert.equal(JSON.stringify(events[0]).includes('said aloud'), false);
  assert.deepEqual(Object.keys(events[0]).sort(), ['at', 'kind', 'name']);
});

test('the same widget dispatched twice in a row is one use; different widgets are counted each', async () => {
  hud({ command: 'open', widget: 'timer' });
  hud({ command: 'open', widget: 'timer' });
  for (const widget of ['agenda', 'headlines', 'stocks']) hud({ command: 'open', widget });
  const events = await flushed();

  assert.deepEqual(events.map((e) => e.name), ['timer', 'agenda', 'headlines', 'stocks']);
});

test('other HUD commands and events with no usable name queue nothing', async () => {
  hud({ command: 'close', widget: 'clock' });
  hud({ command: 'clear' });
  hud({ command: 'open' });
  hud({ command: 'open', type: 'clock' }); // the field the tracker used to read; no caller sends it
  hud({ command: 'open', widget: 42 });
  hud({ command: 'open', widget: 'show me the weather please' });
  hud(undefined);
  assert.deepEqual(await flushed(), []);
});
