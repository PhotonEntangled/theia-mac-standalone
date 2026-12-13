// A39: a slow app is waited for, and an app that stays open says "needs you".
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  APP_START_WAIT_MS,
  APP_CLOSE_WAIT_MS,
  LAUNCH_TASK_BUDGET_MS,
  pollUntil,
  notStartedDetail,
  stillOpenDetail,
} from '../app/lib/server/skillsEngine/appWaits.ts';

// A clock that only moves when the poll sleeps.
function fakeClock() {
  let t = 0;
  return { now: () => t, sleep: async (ms) => void (t += ms), at: () => t };
}

test('an app that shows up after 12 s is found (the old 8 s wait missed it)', async () => {
  const clock = fakeClock();
  const ok = await pollUntil(async () => clock.at() >= 12_000, { timeoutMs: APP_START_WAIT_MS, ...clock });
  assert.equal(ok, true);
  assert.ok(clock.at() < APP_START_WAIT_MS);
});

test('an app already there is reported at once, with no wait', async () => {
  const clock = fakeClock();
  assert.equal(await pollUntil(async () => true, { timeoutMs: APP_START_WAIT_MS, ...clock }), true);
  assert.equal(clock.at(), 0);
});

test('an app that never shows up gives up at the limit, not before', async () => {
  const clock = fakeClock();
  let asked = 0;
  const ok = await pollUntil(async () => (asked++, false), { timeoutMs: APP_START_WAIT_MS, ...clock });
  assert.equal(ok, false);
  assert.ok(clock.at() >= APP_START_WAIT_MS && clock.at() < APP_START_WAIT_MS + 700);
  assert.ok(asked > 20);
});

test('a cancelled task stops the wait', async () => {
  const clock = fakeClock();
  const check = () => {
    if (clock.at() >= 1400) throw new Error('cancelled');
  };
  await assert.rejects(pollUntil(async () => false, { timeoutMs: APP_START_WAIT_MS, check, ...clock }), /cancelled/);
  assert.equal(clock.at(), 1400);
});

test('a launch task has time for two methods to wait in full', () => {
  assert.ok(LAUNCH_TASK_BUDGET_MS >= 2 * APP_START_WAIT_MS);
  assert.ok(APP_START_WAIT_MS > 8_000);
  assert.equal(APP_CLOSE_WAIT_MS, 8_000);
});

test('the wording names the real wait and the reason', () => {
  assert.equal(notStartedDetail('Safari'), 'Safari did not appear within 20 seconds.');
  const plain = stillOpenDetail('PreForm');
  assert.match(plain, /^PreForm needs you/);
  assert.match(plain, /save/);
  assert.doesNotMatch(plain, /in front/);
  assert.match(stillOpenDetail('PreForm', true), /now in front/);
});
