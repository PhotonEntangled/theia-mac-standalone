// A104: a browser sign-in that is abandoned is let go after a while, and can be started again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLoginWait, LOGIN_WAIT_MS } from '../electron/login-wait.ts';

/** A stand-in clock: timers fire only when the test says so. */
function fakeClock() {
  const timers = new Set();
  return {
    timers,
    setTimer(fn, ms) {
      const timer = { fn, ms };
      timers.add(timer);
      return timer;
    },
    clearTimer(timer) {
      timers.delete(timer);
    },
    fireAll() {
      for (const timer of [...timers]) {
        timers.delete(timer);
        timer.fn();
      }
    },
  };
}

function setup() {
  const clock = fakeClock();
  let expired = 0;
  const wait = createLoginWait({
    onExpire: () => { expired += 1; },
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  return { clock, wait, expired: () => expired };
}

test('nothing is waiting to begin with', () => {
  const { wait } = setup();
  assert.equal(wait.waiting(), false);
  assert.equal(wait.peek(), null);
  assert.equal(wait.take(), null);
});

test('a sign-in waits for ten minutes by default', () => {
  const { wait, clock } = setup();
  wait.begin({ state: 'a' });
  assert.equal(wait.waiting(), true);
  assert.deepEqual(wait.peek(), { state: 'a' });
  assert.equal([...clock.timers][0].ms, LOGIN_WAIT_MS);
  assert.equal(LOGIN_WAIT_MS, 600_000);
});

test('an abandoned sign-in is let go and the caller is told once', () => {
  const { wait, clock, expired } = setup();
  wait.begin({ state: 'a' });
  clock.fireAll();
  assert.equal(wait.waiting(), false);
  assert.equal(wait.take(), null);
  assert.equal(expired(), 1);
});

test('a sign-in can be taken once, and then does not expire', () => {
  const { wait, clock, expired } = setup();
  wait.begin({ state: 'a' });
  assert.deepEqual(wait.take(), { state: 'a' });
  assert.equal(wait.take(), null);
  assert.equal(clock.timers.size, 0);
  clock.fireAll();
  assert.equal(expired(), 0);
});

test('trying again replaces the first sign-in, and the first one\'s timer cannot end the second', () => {
  const { wait, clock, expired } = setup();
  wait.begin({ state: 'a' });
  const first = [...clock.timers][0];
  wait.begin({ state: 'b' });
  assert.equal(clock.timers.size, 1);
  first.fn(); // a timer that fires although it was cleared
  assert.deepEqual(wait.peek(), { state: 'b' });
  assert.equal(expired(), 0);
});

test('clearing (sign-out) drops the sign-in without reporting an expiry', () => {
  const { wait, clock, expired } = setup();
  wait.begin({ state: 'a' });
  wait.clear();
  assert.equal(wait.waiting(), false);
  clock.fireAll();
  assert.equal(expired(), 0);
});
