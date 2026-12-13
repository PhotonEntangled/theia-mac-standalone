// A48: a relayed AI reply must stop at both ends when either end goes away.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { relayBody, watchUpstream } from '../electron/relay-stream.ts';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function listen(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  };
}

/**
 * A stand-in account server (`upstreamHandler`) with a bridge in front of it
 * that relays the way electron/ai-proxy.ts does. `outcome` settles with how
 * the bridge's one relayed request ended.
 */
async function bridgeTo(upstreamHandler, { firstMs = 5000, idleMs = 5000 } = {}) {
  const upstream = await listen(upstreamHandler);
  let settle;
  const outcome = new Promise((resolve) => { settle = resolve; });

  const bridge = await listen(async (_req, res) => {
    const watch = watchUpstream(res, firstMs);
    try {
      const reply = await fetch(upstream.url, { signal: watch.signal });
      res.writeHead(reply.status, { 'Content-Type': 'text/event-stream' });
      settle(await relayBody(reply.body, res, watch, idleMs));
    } catch {
      if (!res.headersSent && !watch.why()) res.writeHead(502).end();
      else res.destroy();
      settle(watch.why() ?? 'unreachable');
    } finally {
      watch.done();
    }
  });

  return {
    url: bridge.url,
    outcome,
    close: async () => {
      await bridge.close();
      await upstream.close();
    },
  };
}

/** Settles with what happened to a promise, within `ms`. */
function within(promise, ms) {
  return Promise.race([
    promise.then((value) => ({ value }), (error) => ({ error })),
    sleep(ms).then(() => ({ hung: true })),
  ]);
}

test('a whole reply is passed on unchanged, chunk by chunk', async () => {
  const pair = await bridgeTo(async (_req, res) => {
    res.writeHead(200);
    res.write('one ');
    await sleep(30);
    res.write('two ');
    await sleep(30);
    res.end('three');
  });
  try {
    const reply = await fetch(pair.url);
    assert.equal(await reply.text(), 'one two three');
    assert.equal(await pair.outcome, 'done');
  } finally {
    await pair.close();
  }
});

test('a reply that breaks off part-way closes the caller instead of leaving it waiting', async () => {
  const pair = await bridgeTo(async (_req, res) => {
    res.writeHead(200);
    res.write('one ');
    await sleep(50);
    res.destroy();
  });
  try {
    const reply = await fetch(pair.url);
    const read = await within(reply.text(), 2000);
    assert.ok(!read.hung, 'the caller was left waiting');
    assert.ok(read.error, 'a cut-off reply must not look complete');
    assert.equal(await pair.outcome, 'upstream-failed');
  } finally {
    await pair.close();
  }
});

test('when the caller hangs up, the reply stops being fetched', async () => {
  let upstreamClosed;
  const sawClose = new Promise((resolve) => { upstreamClosed = resolve; });
  let sent = 0;
  const pair = await bridgeTo((_req, res) => {
    res.writeHead(200);
    const tick = setInterval(() => { res.write('token '); sent += 1; }, 20);
    res.on('close', () => { clearInterval(tick); upstreamClosed(sent); });
  });
  try {
    const caller = new AbortController();
    const reply = await fetch(pair.url, { signal: caller.signal });
    const reader = reply.body.getReader();
    await reader.read();
    caller.abort();

    const closed = await within(sawClose, 2000);
    assert.ok(!closed.hung, 'the account server was still being read after the caller left');
    assert.equal(await pair.outcome, 'caller-left');
  } finally {
    await pair.close();
  }
});

test('when the caller hangs up before any answer, the request is dropped', async () => {
  let upstreamClosed;
  const sawClose = new Promise((resolve) => { upstreamClosed = resolve; });
  const pair = await bridgeTo((_req, res) => {
    // Thinking: nothing is sent.
    res.on('close', upstreamClosed);
  });
  try {
    const caller = new AbortController();
    const pending = fetch(pair.url, { signal: caller.signal }).catch(() => null);
    await sleep(100);
    caller.abort();
    await pending;

    const closed = await within(sawClose, 2000);
    assert.ok(!closed.hung, 'the request to the account server was left open');
    assert.equal(await pair.outcome, 'caller-left');
  } finally {
    await pair.close();
  }
});

test('a reply that goes quiet part-way is cut off at the limit', async () => {
  const pair = await bridgeTo(
    (_req, res) => {
      res.writeHead(200);
      res.write('one ');
      // ...and then nothing more.
    },
    { idleMs: 150 }
  );
  try {
    const reply = await fetch(pair.url);
    const read = await within(reply.text(), 2000);
    assert.ok(!read.hung, 'the caller was left waiting');
    assert.ok(read.error, 'a cut-off reply must not look complete');
    assert.equal(await pair.outcome, 'timed-out');
  } finally {
    await pair.close();
  }
});

test('a steady reply longer than the limit is not cut off', async () => {
  const pair = await bridgeTo(
    async (_req, res) => {
      res.writeHead(200);
      for (let i = 0; i < 6; i += 1) {
        res.write('x');
        await sleep(60);
      }
      res.end();
    },
    { firstMs: 150, idleMs: 150 }
  );
  try {
    const reply = await fetch(pair.url);
    assert.equal(await reply.text(), 'xxxxxx');
    assert.equal(await pair.outcome, 'done');
  } finally {
    await pair.close();
  }
});

test('an account server that never answers is given up on', async () => {
  const pair = await bridgeTo(() => { /* silence */ }, { firstMs: 150 });
  try {
    const result = await within(fetch(pair.url).then((r) => r.text()), 2000);
    assert.ok(!result.hung, 'the caller was left waiting');
    assert.equal(await pair.outcome, 'timed-out');
  } finally {
    await pair.close();
  }
});
