// A86: "it wasn't open" and "already open" are said as that, and a real close
// or launch is noticed sooner than the 700 ms step.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  APP_CLOSE_WAIT_MS,
  QUICK_FIRST_POLLS_MS,
  pollUntil,
  closeVerdict,
  launchVerdict,
} from '../app/lib/server/skillsEngine/appWaits.ts';

// A clock that only moves when the poll sleeps.
function fakeClock() {
  let t = 0;
  return { now: () => t, sleep: async (ms) => void (t += ms), at: () => t };
}

test('closing an app that was not open says so, and is not a failure', () => {
  const v = closeVerdict('Safari', true, true);
  assert.equal(v.outcome, 'success');
  assert.equal(v.noChange, 'not_open');
  assert.match(v.detail, /^Safari was not open/);
  assert.doesNotMatch(v.detail, /is closed/);
});

test('a real close is still "closed", with no mark', () => {
  const v = closeVerdict('Safari', true, false);
  assert.deepEqual(v, { outcome: 'success', detail: 'Safari is closed.' });
});

test('an app that stays open after being asked still "needs you"', () => {
  const v = closeVerdict('PreForm', false, false);
  assert.equal(v.outcome, 'unverified');
  assert.equal(v.needsUser, true);
  assert.equal(v.noChange, undefined);
});

test('an app the quit step missed but that is there is a failure, not "needs you"', () => {
  const v = closeVerdict('PreForm', false, true);
  assert.equal(v.outcome, 'failure');
  assert.equal(v.needsUser, undefined);
  assert.match(v.detail, /did not reach it/);
});

test('opening an app that was open says "already open"', () => {
  const v = launchVerdict('Spotify', true, true, ['Spotify']);
  assert.equal(v.outcome, 'success');
  assert.equal(v.noChange, 'already_open');
  assert.equal(v.detail, 'Spotify was already open.');
});

test('a fresh launch and a launch that never shows are unchanged', () => {
  assert.deepEqual(launchVerdict('Spotify', true, false, ['Spotify', 'Spotify Helper', 'x']), {
    outcome: 'success',
    detail: 'Spotify is running (Spotify, Spotify Helper).',
  });
  const v = launchVerdict('Spotify', false, false);
  assert.equal(v.outcome, 'failure');
  assert.match(v.detail, /did not appear within 20 seconds/);
  // Not seen running after the wait is a failure even if it was open before.
  assert.equal(launchVerdict('Spotify', false, true).outcome, 'failure');
});

test('an app gone 250 ms after the request is seen by 300 ms, not at 700 ms', async () => {
  const clock = fakeClock();
  const ok = await pollUntil(async () => clock.at() >= 250, {
    timeoutMs: APP_CLOSE_WAIT_MS,
    firstIntervalsMs: QUICK_FIRST_POLLS_MS,
    ...clock,
  });
  assert.equal(ok, true);
  assert.equal(clock.at(), 300);
});

test('after the quick looks the step is 700 ms again, and the limit holds', async () => {
  const clock = fakeClock();
  const times = [];
  const ok = await pollUntil(async () => (times.push(clock.at()), false), {
    timeoutMs: APP_CLOSE_WAIT_MS,
    firstIntervalsMs: QUICK_FIRST_POLLS_MS,
    ...clock,
  });
  assert.equal(ok, false);
  assert.deepEqual(times.slice(0, 8), [0, 150, 300, 500, 800, 1200, 1900, 2600]);
  assert.ok(clock.at() >= APP_CLOSE_WAIT_MS && clock.at() < APP_CLOSE_WAIT_MS + 700);
});

test('an app the quit step did not find is looked for once, with no wait', async () => {
  const clock = fakeClock();
  let asked = 0;
  const ok = await pollUntil(async () => (asked++, false), { timeoutMs: 0, firstIntervalsMs: QUICK_FIRST_POLLS_MS, ...clock });
  assert.equal(ok, false);
  assert.equal(asked, 1);
  assert.equal(clock.at(), 0);
});
