// G10, G11: a web request that failed in a passing way (timeout, network
// fault, busy server) gets exactly one more try; anything else does not.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  retryOnce,
  abortableSleep,
  isNetworkError,
  isRetryableFetchStatus,
  isRetryableSearchStatus,
  statusFromError,
  RETRY_WAIT_MS,
} from '../app/lib/server/retryOnce.ts';

const noWait = (log = []) => async (ms) => { log.push(ms); };

test('reading a page retries 429, 502, 503, 504 and no other status', () => {
  for (const s of [429, 502, 503, 504]) assert.equal(isRetryableFetchStatus(s), true, String(s));
  for (const s of [200, 202, 301, 400, 401, 403, 404, 410, 500, 501]) assert.equal(isRetryableFetchStatus(s), false, String(s));
});

test('a search source retries 429 and any 5xx, not other 4xx or a 2xx', () => {
  for (const s of [429, 500, 502, 503, 504, 599]) assert.equal(isRetryableSearchStatus(s), true, String(s));
  for (const s of [0, 200, 202, 400, 403, 404, 600]) assert.equal(isRetryableSearchStatus(s), false, String(s));
});

test('timeouts and network faults are told apart from other errors', () => {
  assert.equal(isNetworkError(new DOMException('The operation timed out', 'TimeoutError')), true);
  assert.equal(isNetworkError(new DOMException('This operation was aborted', 'AbortError')), true);
  assert.equal(isNetworkError(new TypeError('fetch failed')), true);
  assert.equal(isNetworkError(new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code: 'ECONNRESET' }) })), true);
  assert.equal(isNetworkError(Object.assign(new Error('getaddrinfo EAI_AGAIN example.com'), { code: 'EAI_AGAIN' })), true);
  assert.equal(isNetworkError(Object.assign(new Error('x'), { code: 'UND_ERR_CONNECT_TIMEOUT' })), true);

  assert.equal(isNetworkError(new Error('That address is not on the public internet.')), false);
  assert.equal(isNetworkError(new Error('Too many redirects.')), false);
  assert.equal(isNetworkError(new Error('HTTP 404')), false);
  assert.equal(isNetworkError(new SyntaxError('Unexpected token < in JSON')), false);
  assert.equal(isNetworkError(new TypeError('Invalid URL')), false);
  assert.equal(isNetworkError(Object.assign(new Error('getaddrinfo ENOTFOUND nope.invalid'), { code: 'ENOTFOUND' })), false);
  assert.equal(isNetworkError(null), false);
  assert.equal(isNetworkError('fetch failed'), false);
});

test('the status is read from an "HTTP 503" error', () => {
  assert.equal(statusFromError(new Error('HTTP 503')), 503);
  assert.equal(statusFromError(new Error('HTTP 429')), 429);
  assert.equal(statusFromError(new Error('fetch failed')), null);
  assert.equal(statusFromError(undefined), null);
});

test('a first success that needs no retry runs once and does not wait', async () => {
  const waits = [];
  let runs = 0;
  const value = await retryOnce(async () => { runs++; return { status: 200 }; }, {
    shouldRetry: (first) => first.ok && isRetryableFetchStatus(first.value.status),
    sleep: noWait(waits),
  });
  assert.deepEqual(value, { status: 200 });
  assert.equal(runs, 1);
  assert.deepEqual(waits, []);
});

test('a 503 is tried once more after about a second, and the second answer is final', async () => {
  const waits = [];
  const seen = [];
  const answers = [{ status: 503 }, { status: 200 }];
  const value = await retryOnce(async (n) => { seen.push(n); return answers[n - 1]; }, {
    shouldRetry: (first) => first.ok && isRetryableFetchStatus(first.value.status),
    sleep: noWait(waits),
  });
  assert.deepEqual(value, { status: 200 });
  assert.deepEqual(seen, [1, 2]);
  assert.deepEqual(waits, [RETRY_WAIT_MS]);
  assert.equal(RETRY_WAIT_MS, 1000);
});

test('there is never a third attempt', async () => {
  let runs = 0;
  const value = await retryOnce(async () => { runs++; return { status: 503 }; }, {
    shouldRetry: () => true,
    sleep: noWait(),
  });
  assert.deepEqual(value, { status: 503 });
  assert.equal(runs, 2);

  runs = 0;
  await assert.rejects(
    retryOnce(async () => { runs++; throw new TypeError(`fetch failed ${runs}`); }, { shouldRetry: () => true, sleep: noWait() }),
    /fetch failed 2/,
  );
  assert.equal(runs, 2);
});

test('a 404 and a refused address are not tried again', async () => {
  const shouldRetry = (first) => (first.ok ? isRetryableFetchStatus(first.value.status) : isNetworkError(first.error));
  let runs = 0;
  const page = await retryOnce(async () => { runs++; return { status: 404 }; }, { shouldRetry, sleep: noWait() });
  assert.equal(page.status, 404);
  assert.equal(runs, 1);

  runs = 0;
  await assert.rejects(
    retryOnce(async () => { runs++; throw new Error('That address is not on the public internet.'); }, { shouldRetry, sleep: noWait() }),
    /public internet/,
  );
  assert.equal(runs, 1);
});

test('a network error is tried again and can succeed', async () => {
  let told = null;
  const value = await retryOnce(async (n) => { if (n === 1) throw new TypeError('fetch failed'); return 'page'; }, {
    shouldRetry: (first) => !first.ok && isNetworkError(first.error),
    sleep: noWait(),
    onRetry: (first) => { told = first; },
  });
  assert.equal(value, 'page');
  assert.equal(told.ok, false);
});

test('no second attempt once the caller has stopped the task', async () => {
  // Already stopped: no wait, no retry, the first ending stands.
  const stopped = new AbortController();
  stopped.abort();
  const waits = [];
  let runs = 0;
  await assert.rejects(
    retryOnce(async () => { runs++; throw new DOMException('aborted', 'AbortError'); }, { shouldRetry: () => true, sleep: noWait(waits), signal: stopped.signal }),
    { name: 'AbortError' },
  );
  assert.equal(runs, 1);
  assert.deepEqual(waits, []);

  // Stopped during the wait: the first answer is returned, not a second request.
  const during = new AbortController();
  runs = 0;
  const value = await retryOnce(async () => { runs++; return { status: 503 }; }, {
    shouldRetry: () => true,
    sleep: async () => { during.abort(); },
    signal: during.signal,
  });
  assert.deepEqual(value, { status: 503 });
  assert.equal(runs, 1);

  // A sleep that rejects on abort is handled the same way.
  runs = 0;
  const again = await retryOnce(async () => { runs++; return 'first'; }, {
    shouldRetry: () => true,
    sleep: async () => { throw new DOMException('aborted', 'AbortError'); },
  });
  assert.equal(again, 'first');
  assert.equal(runs, 1);
});

test('the real wait ends early when the signal fires', async () => {
  const ctrl = new AbortController();
  const started = Date.now();
  const waiting = abortableSleep(60_000, ctrl.signal);
  ctrl.abort();
  await waiting;
  assert.ok(Date.now() - started < 1000);
  await abortableSleep(60_000, ctrl.signal); // already stopped: returns at once
  assert.ok(Date.now() - started < 1000);
});

test('the search retries only its first source, and fetch_url uses the page rule', () => {
  const search = fs.readFileSync(new URL('../app/lib/server/webSearch.ts', import.meta.url), 'utf8');
  assert.equal(search.match(/retryOnce\(/g)?.length, 1);
  assert.match(search, /shouldRetry: \(\) => passing\.has\('duckduckgo'\), signal/);
  assert.match(search, /emptyCause\(seen\.page, kind\) === 'http_error' && isRetryableSearchStatus\(seen\.page\.status\)/);
  assert.match(search, /attempt\('duckduckgo \(retry\)', 'html', duck\)/);

  const tools = fs.readFileSync(new URL('../app/lib/server/agent/moreTools.ts', import.meta.url), 'utf8');
  assert.match(tools, /retryOnce\(\(\) => safeFetch\(url\), \{\s*shouldRetry: \(first\) => \(first\.ok \? isRetryableFetchStatus\(first\.value\.status\) : isNetworkError\(first\.error\)\),\s*signal: ctx\.signal,/);
  assert.match(tools, /searchWeb\(query, 8, ctx\.signal\)/);
});
