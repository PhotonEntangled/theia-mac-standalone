import test from 'node:test';
import assert from 'node:assert/strict';
import {
  newUsage, addTokenReport, usageLine, compactLimitFor, isTooLarge, plainSessionError,
  CAD_COMPACT_AT, TOO_LARGE,
} from '../app/lib/server/coder/usage.ts';

const report = (total, input, cached, output, lastInput) => ({
  total: { totalTokens: total, inputTokens: input, cachedInputTokens: cached, outputTokens: output },
  last: { inputTokens: lastInput, totalTokens: lastInput + 10 },
  modelContextWindow: 475000,
});

test('each report is one request; totals are the latest, the largest request is kept', () => {
  let u = newUsage();
  u = addTokenReport(u, report(1_000, 900, 0, 100, 900));
  u = addTokenReport(u, report(5_000, 4_600, 3_000, 400, 3_700));
  u = addTokenReport(u, report(7_000, 6_400, 5_000, 600, 1_800));
  assert.deepEqual(u, { requests: 3, largestRequest: 3_700, input: 6_400, cached: 5_000, output: 600, total: 7_000, pictures: 0, condensed: 0 });
});

test('a flat total from an older engine still counts', () => {
  const u = addTokenReport(newUsage(), { totalTokens: 1234 });
  assert.equal(u.total, 1234);
  assert.equal(u.requests, 1);
  assert.equal(u.largestRequest, 0);
});

test('a report that is not one changes nothing, and the input is not altered', () => {
  const start = { ...newUsage(), pictures: 2 };
  assert.deepEqual(addTokenReport(start, undefined), start);
  assert.deepEqual(addTokenReport(start, 'nope'), start);
  const after = addTokenReport(start, report(10, 8, 0, 2, 8));
  assert.equal(start.requests, 0);
  assert.equal(after.pictures, 2);
});

test('the log line carries the numbers of a measured session and nothing else', () => {
  // Totals of the session that was lost to a 413 (reports/app/A89-cad-cost.md).
  const u = { requests: 60, largestRequest: 120_914, input: 4_461_897, cached: 4_340_806, output: 50_957, total: 4_512_854, pictures: 22, condensed: 0 };
  const line = usageLine('cs_abc', 'cad', 'failed', 21, u);
  assert.equal(line,
    '[session-usage] cs_abc kind=cad status=failed minutes=21 requests=60 total=4512854 input=4461897 cached=4340806 output=50957 input_share=99% largest_request=120914 pictures=22 condensed=0');
});

test('a session that made no request logs zeros, not a division by zero', () => {
  assert.match(usageLine('cs_x', 'code', 'failed', 0, newUsage()), /input_share=0% /);
});

test('only modeling sessions are condensed early', () => {
  assert.equal(compactLimitFor('cad'), CAD_COMPACT_AT);
  assert.equal(compactLimitFor('code'), null);
  assert.equal(compactLimitFor(undefined), null);
});

test('the limit is below every largest request that was measured', () => {
  for (const largest of [152_145, 134_420, 120_914, 154_014]) assert.ok(CAD_COMPACT_AT < largest);
});

test('the owner can change the limit or turn it off', () => {
  assert.equal(compactLimitFor('cad', { JARVIS_CAD_COMPACT_AT: '120000' }), 120_000);
  assert.equal(compactLimitFor('cad', { JARVIS_CAD_COMPACT_AT: '0' }), null);
  assert.equal(compactLimitFor('cad', { JARVIS_CAD_COMPACT_AT: 'off' }), null);
  assert.equal(compactLimitFor('cad', { JARVIS_CAD_COMPACT_AT: '500' }), 20_000);
  assert.equal(compactLimitFor('cad', { JARVIS_CAD_COMPACT_AT: ' ' }), CAD_COMPACT_AT);
});

test('the 413 that lost a session is recognised, in the bridge and account-server wordings', () => {
  assert.ok(isTooLarge('unexpected status 413 Payload Too Large: That request is too large to send through Jarvis.'));
  assert.ok(isTooLarge('That request is too large to send through Jarvis.'));
  assert.ok(isTooLarge('That request was too large for the account server. A smaller screenshot or a shorter prompt should get through.'));
});

test('other failures are left in their own words', () => {
  for (const m of ['The coding agent stopped without finishing.', 'stream disconnected', 'exit code 4130', '', undefined, null]) assert.equal(isTooLarge(m), false);
  assert.equal(plainSessionError('stream disconnected'), 'stream disconnected');
  assert.equal(plainSessionError(undefined), undefined);
});

test('a too-large failure is shown as a plain sentence that offers continue', () => {
  const shown = plainSessionError('unexpected status 413 Payload Too Large: That request is too large to send through Jarvis.');
  assert.equal(shown, TOO_LARGE);
  assert.match(shown, /continue/);
  assert.doesNotMatch(shown, /413|Payload/);
});
