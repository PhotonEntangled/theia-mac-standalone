// A47: no request to the account servers may wait for ever.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { fetchWithTimeout, isTimeout } from '../electron/fetch-timeout.ts';

/** A local server whose handler decides how (or whether) to answer. */
async function serve(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  };
}

test('a server that never answers is given up on at the limit', async () => {
  const silent = await serve(() => {
    /* accept the request and say nothing */
  });
  try {
    const started = Date.now();
    await assert.rejects(
      fetchWithTimeout(silent.url, { method: 'POST', body: '{}' }, 200),
      (err) => isTimeout(err)
    );
    const waited = Date.now() - started;
    assert.ok(waited < 2000, `gave up after ${waited} ms`);
  } finally {
    await silent.close();
  }
});

test('a body that stalls part-way is given up on too', async () => {
  const stalls = await serve((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.write('{"half":');
  });
  try {
    const response = await fetchWithTimeout(stalls.url, {}, 300);
    assert.equal(response.status, 200);
    await assert.rejects(response.json(), (err) => isTimeout(err));
  } finally {
    await stalls.close();
  }
});

test('a prompt answer comes back untouched, with the request as sent', async () => {
  let seen = null;
  const quick = await serve((req, res) => {
    seen = { method: req.method, header: req.headers['x-test'] };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
  });
  try {
    const response = await fetchWithTimeout(
      quick.url,
      { method: 'POST', headers: { 'x-test': 'kept' }, body: '{}' },
      5000
    );
    assert.deepEqual(await response.json(), { ok: true });
    assert.deepEqual(seen, { method: 'POST', header: 'kept' });
  } finally {
    await quick.close();
  }
});

test('an ordinary failure is not mistaken for a timeout', async () => {
  const gone = await serve(() => {});
  await gone.close();
  await assert.rejects(fetchWithTimeout(gone.url, {}, 5000), (err) => !isTimeout(err));
  assert.equal(isTimeout(new Error('nope')), false);
  assert.equal(isTimeout('TimeoutError'), false);
});
