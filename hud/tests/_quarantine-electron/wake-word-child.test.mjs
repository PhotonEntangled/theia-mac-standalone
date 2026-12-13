// A53: the wake-word service ties its exit and kill handling to the one helper
// they were made for, and reports what the helper says about listening.
// The helper is a stand-in here; no Python process is started. Run with `npm test`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { WakeWordService } from '../electron/wake-word.ts';

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.sent = [];
  child.kills = [];
  child.stdin = { writable: true, write: (text) => { child.sent.push(JSON.parse(text)); } };
  child.kill = (signal) => { child.kills.push(signal); return true; };
  child.say = (msg) => child.stdout.emit('data', Buffer.from(`${JSON.stringify(msg)}\n`));
  return child;
}

function setUp(opts = {}) {
  const children = [];
  const statuses = [];
  const errors = [];
  const service = new WakeWordService({
    findRunner: () => ({ cmd: 'wake_word', args: [] }),
    spawnChild: () => { const c = fakeChild(); children.push(c); return c; },
    restartMs: 5,
    killMs: 5,
    ...opts,
  });
  service.setCallbacks(() => {}, (e) => errors.push(e), (s) => statuses.push(s.listening));
  return { service, children, statuses, errors };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('off then on again: the old helper exiting late leaves the new one in charge', async () => {
  const { service, children } = setUp();
  service.start();
  service.stop();
  service.start();
  assert.equal(children.length, 2);
  children[1].say({ event: 'status', listening: true });

  children[0].emit('exit', 0, null);
  await wait(20);

  assert.equal(children.length, 2, 'no third helper is started');
  assert.equal(service.listening, true);
  service.setSensitivity(0.7);
  assert.deepEqual(children[1].sent.at(-1), { command: 'set_threshold', value: 0.7 });
  service.stop();
  assert.ok(children[1].kills.includes('SIGTERM'), 'the new helper can still be stopped');
  children[1].emit('exit', 0, null);
});

test('a stopped helper that does not exit is force-killed, and only it', async () => {
  const { service, children } = setUp();
  service.start();
  service.stop();
  service.start();
  await wait(20);
  assert.deepEqual(children[0].kills, ['SIGTERM', 'SIGKILL']);
  assert.deepEqual(children[1].kills, []);
  service.stop();
  children[1].emit('exit', 0, null);
});

test('a stopped helper that exits in time is not force-killed', async () => {
  const { service, children } = setUp();
  service.start();
  service.stop();
  children[0].emit('exit', 0, null);
  await wait(20);
  assert.deepEqual(children[0].kills, ['SIGTERM']);
  assert.equal(children.length, 1, 'nothing restarts once it is switched off');
});

test('a crash restarts once; switching off during the wait cancels it', async () => {
  const a = setUp();
  a.service.start();
  a.children[0].emit('exit', 1, null);
  await wait(20);
  assert.equal(a.children.length, 2);
  a.service.stop();
  a.children[1].emit('exit', 0, null);

  const b = setUp();
  b.service.start();
  b.children[0].emit('exit', 1, null);
  b.service.stop();
  await wait(20);
  assert.equal(b.children.length, 1);
});

test('listening is reported only once the helper says so, and again when it stops', () => {
  const { service, children, statuses } = setUp();
  service.start();
  assert.equal(service.listening, false, 'a helper still loading is not listening');
  children[0].say({ event: 'status', listening: true });
  children[0].say({ event: 'status', listening: false, message: 'Wake word paused' });
  assert.deepEqual(statuses, [true, false]);
  children[0].say({ event: 'status', listening: true });
  service.stop();
  assert.deepEqual(statuses, [true, false, true, false]);
  children[0].emit('exit', 0, null);
});

test('a helper that cannot be launched reports an error and not listening', () => {
  const { service, children, statuses, errors } = setUp();
  service.start();
  children[0].emit('error', new Error('spawn wake_word ENOENT'));
  assert.equal(service.listening, false);
  assert.deepEqual(statuses, [false]);
  assert.match(errors[0], /ENOENT/);

  const none = setUp({ findRunner: () => null });
  none.service.start();
  assert.deepEqual(none.statuses, [false]);
  assert.equal(none.children.length, 0);
  assert.match(none.errors[0], /not found/);
});

test('output from a helper that was replaced is ignored', () => {
  const { service, children, statuses } = setUp();
  service.start();
  service.stop();
  service.start();
  children[0].say({ event: 'status', listening: true });
  assert.equal(service.listening, false);
  assert.deepEqual(statuses, []);
  service.stop();
});
