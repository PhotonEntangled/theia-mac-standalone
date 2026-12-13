import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// The modules import their neighbours without a file ending, as the app's
// bundler allows. This lets Node find them; nothing in them is replaced.
register(`data:text/javascript,${encodeURIComponent(`
  export async function resolve(specifier, context, next) {
    if (/^\\.\\.?\\//.test(specifier) && !/\\.[a-z]+$/.test(specifier)) {
      try { return await next(specifier + '.ts', context); } catch {}
    }
    return next(specifier, context);
  }
`)}`);

// A stand-in for the desktop window: an event target, the account channel the
// real preload exposes, and local storage. `answer` is what the account server
// says; everything sent is kept in `sent`.
const sent = [];
let answer = { ok: true, status: 200 };
const win = new EventTarget();
win.electron = { cloud: { telemetry: async (batch) => { sent.push(batch); return answer; } } };
globalThis.window = win;
globalThis.document = Object.assign(new EventTarget(), { visibilityState: 'visible' });

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
};
const HELD_KEY = 'jarvis_firstrun_events';

// Left by an earlier launch that closed before sign-in: one real milestone,
// and three things that must not be put back as they are.
store.set(HELD_KEY, JSON.stringify([
  { kind: 'app', name: 'firstrun.reached.account', at: '2026-11-01T10:00:00.000Z' },
  { kind: 'app', name: 'what the user said', at: '2026-11-01T10:00:00.000Z' },
  { kind: 'app', name: 'firstrun.started', at: 'not a time' },
  { kind: 'tool', name: 'firstrun.skipped.account', at: '2026-11-01T10:00:05.000Z', note: 'private words' },
]));

const { trackFeature, voiceCallStarted } = await import('../app/lib/telemetry.ts');
// What JarvisAssistant.tsx calls once a call is connected.
const callUp = () => voiceCallStarted('local');
const m = await import('../app/lib/firstRunMilestones.ts');

/** Sends what is queued, the way closing the window does, and returns the feature events. */
async function flushed() {
  sent.length = 0;
  win.dispatchEvent(new Event('pagehide'));
  await new Promise((r) => setTimeout(r, 10));
  return sent.flatMap((batch) => batch.events);
}
const names = (events) => events.map((e) => e.name);

test('a replay from Settings, and a call on a machine that never had a first run, record nothing', async () => {
  trackFeature('page', 'home'); // starts the listening, as app/page.tsx does
  const first = await flushed();
  // The saved milestones from the earlier launch go out with the first batch, cleaned.
  assert.deepEqual(names(first), ['firstrun.reached.account', 'firstrun.skipped.account', 'home']);
  assert.equal(JSON.stringify(first).includes('private'), false);
  assert.equal(first[1].kind, 'app');
  assert.equal(store.has(HELD_KEY), false);

  m.firstRunStarted(true);
  m.firstRunStepReached('account');
  m.firstRunStepLeft('account', 'finished');
  m.firstRunInstall(true);
  m.firstRunCompleted();
  callUp();
  assert.deepEqual(await flushed(), []);
});

test('each milestone of a first run queues one event', async () => {
  const walk = [
    [() => m.firstRunStarted(false), ['firstrun.started', 'firstrun.reached.boot']],
    [() => m.firstRunStepLeft('boot', 'finished'), ['firstrun.finished.boot']],
    [() => m.firstRunStepReached('tour-voice'), ['firstrun.reached.tour-voice']],
    [() => m.firstRunStepLeft('tour-voice', 'finished'), ['firstrun.finished.tour-voice']],
    [() => m.firstRunStepReached('tour-hud'), ['firstrun.reached.tour-hud']],
    [() => m.firstRunStepLeft('tour-hud', 'finished'), ['firstrun.finished.tour-hud']],
    [() => m.firstRunStepReached('tour-nav'), ['firstrun.reached.tour-nav']],
    [() => m.firstRunStepLeft('tour-nav', 'skipped'), ['firstrun.skipped.tour-nav']],
    [() => m.firstRunStepReached('account'), ['firstrun.reached.account']],
    [() => m.firstRunStepLeft('account', 'finished'), ['firstrun.finished.account']],
    [() => m.firstRunStepReached('suite'), ['firstrun.reached.suite']],
    [() => m.firstRunInstall(true), ['firstrun.install']],
    [() => m.firstRunInstall(false), ['firstrun.install']],
    [() => m.firstRunStepLeft('suite', 'finished'), ['firstrun.finished.suite']],
    [() => m.firstRunStepReached('online'), ['firstrun.reached.online']],
    [() => m.firstRunCompleted(), ['firstrun.finished.online', 'firstrun.completed']],
    [() => callUp(), ['firstrun.first-call']],
  ];
  const all = [];
  for (const [act, expected] of walk) {
    act();
    const events = await flushed();
    assert.deepEqual(names(events), expected);
    all.push(...events);
  }

  // Names and times only; the install carries whether it worked and nothing about the app.
  for (const e of all) {
    assert.equal(e.kind, 'app');
    const keys = Object.keys(e).sort();
    if (e.name === 'firstrun.install') assert.deepEqual(keys, ['at', 'kind', 'name', 'ok']);
    else assert.deepEqual(keys, ['at', 'kind', 'name']);
  }
  assert.deepEqual(all.filter((e) => e.name === 'firstrun.install').map((e) => e.ok), [true, false]);
});

test('once the first run is over nothing more is recorded, and the first call is counted once', async () => {
  m.firstRunStepReached('suite');
  m.firstRunInstall(true);
  callUp();
  callUp();
  assert.deepEqual(await flushed(), []);
});

test('going back and forward does not count a screen twice; unknown steps queue nothing', async () => {
  store.clear();
  m.firstRunStarted(false);
  m.firstRunStarted(false); // a second mount of the same screen
  m.firstRunStepReached('tour-voice');
  m.firstRunStepReached('tour-hud');
  m.firstRunStepReached('tour-voice'); // Back
  m.firstRunStepLeft('tour-voice', 'finished');
  m.firstRunStepLeft('tour-voice', 'finished');
  m.firstRunStepReached('tour-undefined');
  m.firstRunStepReached('my calendar password');
  m.firstRunStepLeft('account', 'abandoned');
  assert.deepEqual(names(await flushed()), [
    'firstrun.started', 'firstrun.reached.boot',
    'firstrun.reached.tour-voice', 'firstrun.reached.tour-hud', 'firstrun.finished.tour-voice',
  ]);
});

test('milestones recorded before sign-in are kept, saved, and sent once signed in', async () => {
  answer = { ok: false, status: 401 }; // what the main process answers with no account
  m.firstRunStepReached('account');
  trackFeature('page', 'settings');
  assert.deepEqual(names(await flushed()), ['firstrun.reached.account', 'settings']);

  // The page visit is dropped as before; the milestone waits, and is on disk
  // in case the app is closed here.
  assert.deepEqual(names(JSON.parse(store.get(HELD_KEY))), ['firstrun.reached.account']);
  assert.deepEqual(names(await flushed()), ['firstrun.reached.account']);

  answer = { ok: true, status: 200 };
  m.firstRunStepLeft('account', 'finished');
  assert.deepEqual(names(await flushed()), ['firstrun.reached.account', 'firstrun.finished.account']);
  assert.equal(store.has(HELD_KEY), false);
  assert.deepEqual(await flushed(), []);
});
