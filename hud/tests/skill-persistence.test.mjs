// A60: the skills engine gives a method a fair second chance before giving up.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brokenReason,
  retryableStep,
  withOneRetry,
  thrownTaskResult,
  STATE_SETTLE_WAIT_MS,
  SETTLE_FIRST_POLLS_MS,
} from '../app/lib/server/skillsEngine/persistence.ts';
import { findCompleted, macFindArgs, twoSearches } from '../app/lib/server/skillsEngine/fileSearch.ts';
import { pollUntil } from '../app/lib/server/skillsEngine/appWaits.ts';

const NOW = Date.parse('2026-11-29T12:00:00Z');
const ago = (minutes) => new Date(NOW - minutes * 60_000).toISOString();
const fail = (minutes, errorCategory = 'launch_failed') => ({ outcome: 'failure', errorCategory, at: ago(minutes) });
const ok = (minutes) => ({ outcome: 'success', at: ago(minutes) });

test('one failure a minute ago does not make a method broken (it used to, for 10 minutes)', () => {
  assert.equal(brokenReason([ok(60), fail(1)], NOW), null);
  assert.equal(brokenReason([fail(1)], NOW), null);
});

test('two failures in a row do, and a success in between clears it', () => {
  assert.equal(brokenReason([fail(5), fail(1)], NOW), 'failed twice, last 1 min ago');
  assert.equal(brokenReason([fail(600), fail(300)], NOW), 'failed the last two times');
  assert.equal(brokenReason([fail(5), ok(3), fail(1)], NOW), null);
  assert.equal(brokenReason([fail(5), fail(3), ok(1)], NOW), null);
});

test('permission, not-found and cancelled failures never count, nor do unverified runs', () => {
  assert.equal(brokenReason([fail(5, 'permission'), fail(3, 'permission'), fail(1, 'permission')], NOW), null);
  assert.equal(brokenReason([fail(5), fail(3, 'permission')], NOW), null);
  assert.equal(brokenReason([fail(5, 'not_found'), fail(3, 'cancelled'), fail(1)], NOW), null);
  // An unverified run is passed over, so the two failures either side still count.
  assert.equal(brokenReason([fail(5), { outcome: 'unverified', at: ago(3) }, fail(1)], NOW), 'failed twice, last 1 min ago');
});

test('failures older than a week are forgotten', () => {
  const eightDays = 8 * 24 * 60;
  assert.equal(brokenReason([fail(eightDays), fail(1)], NOW), null);
});

test('only a timed-out or refused step is tried again, and never a search', () => {
  assert.equal(retryableStep('launch_app', 'timeout'), true);
  assert.equal(retryableStep('set_volume', 'launch_failed'), true);
  for (const category of ['permission', 'not_found', 'unsupported', 'cancelled', 'internal', 'verify_failed']) {
    assert.equal(retryableStep('launch_app', category), false, category);
  }
  assert.equal(retryableStep('search_files', 'timeout'), false);
  assert.equal(retryableStep('resolve_app', 'timeout'), false);
});

test('a step that fails once and then works is run twice, with one wait', async () => {
  let runs = 0;
  let waits = 0;
  const result = await withOneRetry(
    async () => {
      if (++runs === 1) throw new Error('timed out');
      return 'done';
    },
    () => true,
    async () => void waits++,
  );
  assert.deepEqual([result, runs, waits], ['done', 2, 1]);
});

test('a step is never run a third time, and a failure that will not pass is not repeated', async () => {
  let runs = 0;
  await assert.rejects(
    withOneRetry(async () => { runs++; throw new Error('still down'); }, () => true, async () => {}),
    /still down/,
  );
  assert.equal(runs, 2);

  runs = 0;
  let waits = 0;
  await assert.rejects(
    withOneRetry(async () => { runs++; throw new Error('not allowed'); }, () => false, async () => void waits++),
    /not allowed/,
  );
  assert.deepEqual([runs, waits], [1, 0]);
});

test('a window that settles after a second is seen within the 3 s wait', async () => {
  let t = 0;
  const looks = [];
  const settled = await pollUntil(
    async () => {
      looks.push(t);
      return t >= 1000;
    },
    { timeoutMs: STATE_SETTLE_WAIT_MS, firstIntervalsMs: SETTLE_FIRST_POLLS_MS, now: () => t, sleep: async (ms) => void (t += ms) },
  );
  assert.equal(settled, true);
  assert.deepEqual(looks, [0, 300, 800, 1500]);

  t = 0;
  const never = await pollUntil(async () => false, {
    timeoutMs: STATE_SETTLE_WAIT_MS,
    firstIntervalsMs: SETTLE_FIRST_POLLS_MS,
    now: () => t,
    sleep: async (ms) => void (t += ms),
  });
  assert.equal(never, false);
  assert.ok(t >= 3000 && t < 4000, `gave up at ${t} ms`);
});

test('a thrown skill task ends as failed and is handed on', () => {
  const r = thrownTaskResult('sk_abcdefgh', 'set_volume', new Error('boom'));
  assert.equal(r.status, 'failed');
  assert.equal(r.fallback, true);
  assert.equal(r.errorCategory, 'internal');
  assert.match(r.message, /boom/);
  assert.deepEqual(r.tried, []);
});

test('the second search: unreadable folders do not spoil it, a cut-off one with nothing does', () => {
  assert.equal(findCompleted({ exitCode: 0, stdout: '', stderr: '' }), true);
  assert.equal(findCompleted({ exitCode: 1, stdout: '', stderr: 'find: /Users/a/Pictures/Photos Library: Operation not permitted' }), true);
  assert.equal(findCompleted({ exitCode: 124, stdout: '/Users/a/report.pdf', stderr: 'Timed out after 15s' }), true);
  assert.equal(findCompleted({ exitCode: 124, stdout: '', stderr: 'Timed out after 15s' }), false);
});

test('"nothing found" needs one search that ran; matches from either search are the answer', () => {
  const none = { ran: true, lines: [] };
  const broken = { ran: false, lines: [] };
  const hit = { ran: true, lines: ['/Users/a/report.pdf'] };
  assert.deepEqual(twoSearches(none, hit), { lines: hit.lines, ran: true });
  assert.deepEqual(twoSearches(broken, hit), { lines: hit.lines, ran: true });
  assert.deepEqual(twoSearches(broken, none), { lines: [], ran: true });
  assert.deepEqual(twoSearches(none, broken), { lines: [], ran: true });
  assert.deepEqual(twoSearches(broken, broken), { lines: [], ran: false });
});

test('the second search walks the home folder by name and leaves the Library out', () => {
  const args = macFindArgs('/Users/a', 'report');
  assert.equal(args[0], '/Users/a');
  assert.ok(args.includes('/Users/a/Library'));
  assert.deepEqual(args.slice(-3), ['-iname', '*report*', '-print']);
});
