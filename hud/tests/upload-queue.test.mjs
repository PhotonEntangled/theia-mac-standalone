// A50: skill-run uploads are never lost to overlapping flushes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFlusher, fireAndForget, removeSent } from '../app/lib/server/skillsEngine/uploadQueue.ts';

const runs = (n, from = 0) => Array.from({ length: n }, (_, i) => ({ id: from + i }));
const gate = () => {
  let release;
  const p = new Promise((r) => (release = r));
  return { p, release };
};

function setup(queue, sendImpl, batchSize = 200) {
  const sent = [];
  let active = 0;
  let maxActive = 0;
  const flush = createFlusher({
    queue: () => queue,
    enabled: () => true,
    batchSize,
    send: async (batch) => {
      active++;
      maxActive = Math.max(maxActive, active);
      try {
        sent.push(...batch);
        return await sendImpl(batch);
      } finally {
        active--;
      }
    },
  });
  return { flush, sent, maxActive: () => maxActive };
}

test('removeSent removes by identity, not by position', () => {
  const q = runs(5);
  removeSent(q, [q[3], q[1]]);
  assert.deepEqual(q.map((r) => r.id), [0, 2, 4]);
});

test('overlapping flushes send each run once, one upload at a time', async () => {
  const q = runs(250);
  const g = gate();
  const t = setup(q, () => g.p.then(() => ({ ok: true })));
  const a = t.flush();
  const b = t.flush();
  g.release();
  const [ra, rb] = await Promise.all([a, b]);
  assert.equal(ra.sent, 200);
  assert.equal(rb.sent, 200);
  assert.equal(t.sent.length, 200);
  assert.equal(new Set(t.sent).size, 200);
  assert.equal(t.maxActive(), 1);
  assert.equal(q.length, 50);
  assert.deepEqual(q.map((r) => r.id), runs(50, 200).map((r) => r.id));
});

test('a flush after the first finished starts a new upload', async () => {
  const q = runs(3);
  const t = setup(q, async () => ({ ok: true }));
  assert.equal((await t.flush()).sent, 3);
  q.push(...runs(2, 10));
  assert.equal((await t.flush()).sent, 2);
  assert.equal(q.length, 0);
});

test('runs added during an upload survive it', async () => {
  const q = runs(3);
  const g = gate();
  const t = setup(q, () => g.p.then(() => ({ ok: true })));
  const f = t.flush();
  q.push(...runs(2, 100));
  g.release();
  assert.equal((await f).sent, 3);
  assert.deepEqual(q.map((r) => r.id), [100, 101]);
});

test('runs trimmed from the front during an upload do not take unsent runs with them', async () => {
  const q = runs(4);
  const g = gate();
  const t = setup(q, () => g.p.then(() => ({ ok: true })), 2);
  const f = t.flush(); // sends 0 and 1
  q.splice(0, 1); // the 500-entry cap trims run 0 meanwhile
  q.push({ id: 9 });
  g.release();
  await f;
  assert.deepEqual(q.map((r) => r.id), [2, 3, 9]);
});

test('a failed upload keeps the whole batch, and can be retried', async () => {
  const q = runs(4);
  let ok = false;
  const t = setup(q, async () => (ok ? { ok: true } : { ok: false, error: 'HTTP 500' }));
  const first = await t.flush();
  assert.deepEqual(first, { sent: 0, error: 'HTTP 500' });
  assert.equal(q.length, 4);
  ok = true;
  assert.equal((await t.flush()).sent, 4);
  assert.equal(q.length, 0);
});

test('a throwing sender keeps the batch, reports an error, and frees the guard', async () => {
  const q = runs(2);
  let boom = true;
  const t = setup(q, async () => {
    if (boom) throw new Error('network down');
    return { ok: true };
  });
  const r = await t.flush();
  assert.equal(r.sent, 0);
  assert.equal(r.error, 'network down');
  assert.equal(q.length, 2);
  boom = false;
  assert.equal((await t.flush()).sent, 2);
});

test('the timer path never produces an unhandled rejection', async () => {
  const seen = [];
  const onRejection = (e) => seen.push(e);
  process.on('unhandledRejection', onRejection);
  try {
    fireAndForget(() => Promise.reject(new Error('flush blew up')));
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(seen, []);
  } finally {
    process.off('unhandledRejection', onRejection);
  }
});

test('nothing is sent when sharing is off or the queue is empty', async () => {
  let calls = 0;
  const send = async () => (calls++, { ok: true });
  const off = createFlusher({ queue: () => runs(2), enabled: () => false, send });
  const empty = createFlusher({ queue: () => [], enabled: () => true, send });
  assert.deepEqual(await off(), { sent: 0 });
  assert.deepEqual(await empty(), { sent: 0 });
  assert.equal(calls, 0);
});
