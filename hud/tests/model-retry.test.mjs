// A38: a model call that never reached the AI service is retried once, and only then.
import test from 'node:test';
import assert from 'node:assert/strict';
import { nothingReceived, serviceUnreachable, timedOutWaiting, sendWithOneRetry, UNREACHABLE_SUMMARY } from '../app/lib/server/agent/modelRetry.ts';

// Stand-ins shaped like the OpenAI SDK's errors (class name, status, message).
class APIConnectionError extends Error {
  constructor(message = 'Connection error.') {
    super(message);
    this.status = undefined;
  }
}
class APIConnectionTimeoutError extends APIConnectionError {
  constructor() {
    super('Request timed out.');
  }
}
class APIUserAbortError extends Error {
  constructor() {
    super('Request was aborted.');
    this.status = undefined;
  }
}
class InternalServerError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const proxy502 = () => new InternalServerError(502, '502 Could not reach the AI service.');
const turn = { text: 'ok' };
const failing = (counter, err) => async () => {
  counter.calls += 1;
  throw err;
};

test('only a failure with no reply counts as nothing received', () => {
  assert.equal(nothingReceived(new APIConnectionError()), true);
  assert.equal(nothingReceived(proxy502()), true);
  const refused = new TypeError('fetch failed');
  refused.cause = { code: 'ECONNREFUSED' };
  assert.equal(nothingReceived(refused), true);
  // The service answered, or may still be working on it: never sent twice.
  assert.equal(nothingReceived(new InternalServerError(502, '502 Bad Gateway')), false);
  assert.equal(nothingReceived(new InternalServerError(500, '500 server error')), false);
  assert.equal(nothingReceived(new InternalServerError(402, '402 plan limit')), false);
  assert.equal(nothingReceived(new InternalServerError(429, '429 slow down')), false);
  assert.equal(nothingReceived(new APIConnectionTimeoutError()), false);
  assert.equal(nothingReceived(new APIUserAbortError()), false);
  assert.equal(nothingReceived(new Error('something else')), false);
  assert.equal(nothingReceived(null), false);
});

test('a timeout is told to the user as unreachable but is not retried', () => {
  const err = new APIConnectionTimeoutError();
  assert.equal(timedOutWaiting(err), true);
  assert.equal(serviceUnreachable(err), true);
  assert.equal(serviceUnreachable(proxy502()), true);
  assert.equal(serviceUnreachable(new InternalServerError(402, '402 plan limit')), false);
  assert.match(UNREACHABLE_SUMMARY, /AI service/);
});

test('a first success makes one call', async () => {
  let calls = 0;
  const send = async () => {
    calls += 1;
    return turn;
  };
  assert.equal(await sendWithOneRetry(send, { waitMs: 1 }), turn);
  assert.equal(calls, 1);
});

test('nothing received, then a reply: two calls and the reply is returned', async () => {
  let calls = 0;
  let retries = 0;
  const send = async () => {
    calls += 1;
    if (calls === 1) throw proxy502();
    return turn;
  };
  const onRetry = () => {
    retries += 1;
  };
  assert.equal(await sendWithOneRetry(send, { waitMs: 1, onRetry }), turn);
  assert.equal(calls, 2);
  assert.equal(retries, 1);
});

test('nothing received twice: exactly two calls, then the error', async () => {
  const counter = { calls: 0 };
  await assert.rejects(sendWithOneRetry(failing(counter, new APIConnectionError()), { waitMs: 1 }), /Connection error/);
  assert.equal(counter.calls, 2);
});

test('a reply that arrived as an error, a refusal or a timeout is not sent again', async () => {
  for (const err of [new InternalServerError(500, '500'), new InternalServerError(402, '402'), new APIConnectionTimeoutError()]) {
    const counter = { calls: 0 };
    await assert.rejects(sendWithOneRetry(failing(counter, err), { waitMs: 1 }));
    assert.equal(counter.calls, 1);
  }
});

test('a stop before or during the wait means no second call', async () => {
  const before = new AbortController();
  before.abort();
  const first = { calls: 0 };
  await assert.rejects(sendWithOneRetry(failing(first, proxy502()), { signal: before.signal, waitMs: 1 }));
  assert.equal(first.calls, 1);

  const during = new AbortController();
  const second = { calls: 0 };
  const started = Date.now();
  const onRetry = () => setTimeout(() => during.abort(), 10);
  await assert.rejects(sendWithOneRetry(failing(second, proxy502()), { signal: during.signal, waitMs: 5000, onRetry }));
  assert.equal(second.calls, 1);
  assert.ok(Date.now() - started < 2000, 'the wait ends when the task is stopped');
});
