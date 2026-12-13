// A75: the wait for the local server looks often, notices it quickly, and still gives up.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { waitForServer } from '../electron/wait-for-server.ts';

/** A port nothing is listening on (taken, then released). */
async function freePort() {
  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

function listen(port, status = 200) {
  const server = http.createServer((_req, res) => {
    res.statusCode = status;
    res.end('ok');
  });
  return new Promise((resolve) =>
    server.listen(port, '127.0.0.1', () =>
      resolve(
        () =>
          new Promise((done) => {
            server.closeAllConnections();
            server.close(done);
          })
      )
    )
  );
}

test('resolves at once when the server is already up', async () => {
  const port = await freePort();
  const close = await listen(port);
  try {
    const started = Date.now();
    await waitForServer(`http://127.0.0.1:${port}`, { intervalMs: 100, timeoutMs: 5000 });
    assert.ok(Date.now() - started < 1000);
  } finally {
    await close();
  }
});

test('an error status still counts as the server being up', async () => {
  const port = await freePort();
  const close = await listen(port, 500);
  try {
    await waitForServer(`http://127.0.0.1:${port}`, { timeoutMs: 5000 });
  } finally {
    await close();
  }
});

test('notices a server that comes up later, within a few intervals', async () => {
  const port = await freePort();
  let close = async () => {};
  let upAt = 0;
  const timer = setTimeout(async () => {
    close = await listen(port);
    upAt = Date.now();
  }, 300);
  try {
    await waitForServer(`http://127.0.0.1:${port}`, { intervalMs: 50, timeoutMs: 5000 });
    assert.ok(upAt > 0, 'resolved before the server was listening');
    // Found well inside the old 500 ms gap between looks.
    assert.ok(Date.now() - upAt < 400, `took ${Date.now() - upAt} ms to notice`);
  } finally {
    clearTimeout(timer);
    await close();
  }
});

test('gives up after the time limit, not after a number of tries', async () => {
  const port = await freePort();
  const started = Date.now();
  await assert.rejects(
    waitForServer(`http://127.0.0.1:${port}`, { intervalMs: 20, timeoutMs: 300 }),
    /did not start/
  );
  const took = Date.now() - started;
  assert.ok(took >= 300 && took < 2000, `gave up after ${took} ms`);
});

test('stops as soon as it is cancelled', async () => {
  const port = await freePort();
  let cancelled = false;
  setTimeout(() => {
    cancelled = true;
  }, 100);
  const started = Date.now();
  await assert.rejects(
    waitForServer(`http://127.0.0.1:${port}`, {
      intervalMs: 20,
      timeoutMs: 5000,
      isCancelled: () => cancelled,
    }),
    /quitting/
  );
  assert.ok(Date.now() - started < 1000);
});
