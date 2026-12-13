import { mkdtempSync, rmSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createProjectModeRoutes } from '../routes/project-modes.js';
import { CHECKER, EXTRACTOR, specialistTemplate } from './aletheia-project-modes.js';
import { TradiesQuotes, PRICE_BOOK, quoteInput, quoteUsage } from './tradies-quotes.js';

const roots: string[] = [];
function root() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tradies-test-'));
  roots.push(dir);
  return path.join(dir, 'private', 'nz-tradies');
}
afterEach(() => roots.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })));
const spec = 'PANEL: 1000 x 2000 mm, qty 2';
const intake = { intakeId: 'pilot-redacted-001', transcript: `Redacted pilot discussion.\n${spec}`, redacted: true as const };
const item = { sku: 'PANEL', width_mm: 1000, height_mm: 2000, quantity: 2, evidence: spec };
const independent = { result: 'pass', reason: '', intake_evidence: spec, price_evidence: JSON.stringify(PRICE_BOOK) };
const measured = { input: 400, output: 100, cacheRead: 0, cacheWrite: null, providerBilledUsd: 0.001, estimatedUsd: null };
function provider(outputs = [item as unknown, independent]) {
  const modelCall = vi.fn<typeof import('./tradies-quotes.js').callQuoteModel>();
  for (const data of outputs) modelCall.mockResolvedValueOnce({ content: JSON.stringify(data), usage: measured });
  return modelCall;
}
const scoped = '/api/project-modes/nz-tradies';
const headers = { 'x-aletheia-mode': 'nz-tradies', 'content-type': 'application/json' };

it('pins the two v1 stage definitions and rejects extra keys and unknown registry refs', () => {
  expect(EXTRACTOR.schema_version).toBe(1);
  expect(CHECKER.verification.independent_of).toBe(EXTRACTOR.id);
  expect(CHECKER.filesystem.write_roots).toEqual([]);
  expect(specialistTemplate.safeParse({ ...CHECKER, arbitrary: true }).success).toBe(false);
  expect(specialistTemplate.safeParse({ ...CHECKER, skills: ['nonexistent@1'] }).success).toBe(false);
});

it('produces one exact NZD PDF and card, isolates checker input, and deduplicates replay before and after reload', async () => {
  const dir = root();
  const call = provider();
  const quotes = new TradiesQuotes(dir, call);
  const first = quotes.submit(intake);
  expect(quotes.submit(intake)).toEqual({ id: first.id, duplicate: true, conflict: false });
  await first.completion;
  const board = quotes.list();
  expect(board.cards).toHaveLength(1);
  const [card] = board.cards;
  expect(card).toMatchObject({ status: 'Needs decision', totals: { currency: 'NZD', subtotalCents: 50000, gstCents: 7500, totalCents: 57500 } });
  expect(card).not.toHaveProperty('transcript');
  expect(card.receipts).toHaveLength(2);
  expect(card.attempts.map(a => a.model)).toEqual(['deepseek/deepseek-v4.1-flash-1017', 'z-ai/glm-5.3-flash']);
  expect(card.attempts[0].usage).toMatchObject({ cacheRead: 0, cacheWrite: null });
  expect(JSON.parse(call.mock.calls[1][0].packet)).toEqual({ transcript: intake.transcript, item, totals: card.totals, price_evidence: JSON.stringify(PRICE_BOOK) });
  const pdf = quotes.artifact(first.id)?.toString();
  expect(pdf).toMatch(/^%PDF-1.4/);
  expect(pdf).toContain('Total: NZD 575.00');
  expect(pdf).toContain('DRAFT ONLY - NOT SENT');
  expect(quotes.accept(first.id, 'stale')).toBe('conflict');
  expect(quotes.accept(first.id, card.artifactDigest!)).toBe('accepted');
  expect(quotes.accept(first.id, card.artifactDigest!)).toBe('accepted');
  const reopened = new TradiesQuotes(dir, call);
  expect(reopened.submit(intake).duplicate).toBe(true);
  expect(reopened.submit({ ...intake, intakeId: 'other-id' }).duplicate).toBe(true);
  expect(reopened.submit({ ...intake, transcript: intake.transcript + '\nChanged' }).conflict).toBe(true);
  expect(reopened.list().budget).toMatchObject({ accepted: 1, costPerAcceptedUsd: 0.002, cohortUnknownAttempts: 0 });
  expect(reopened.list().cards[0].attempts).toHaveLength(2);
  expect(call).toHaveBeenCalledTimes(2);
});

describe('replayable correction fixtures', () => {
  it.each([
    { mismatch: 'missing dimensions', source_ref: 'missing-intake@1', expected: 'literal required dimensions', transcript: 'Please quote two panels', response: item },
    { mismatch: 'unpriced SKU', source_ref: 'unknown-price@1', expected: 'pinned price book SKU', transcript: 'DOOR: 1000 x 2000 mm, qty 2', response: { ...item, sku: 'DOOR' } },
    { mismatch: 'impossible dimensions', source_ref: 'invalid-dimension@1', expected: 'bounded positive dimensions', transcript: spec, response: { ...item, width_mm: -1 } },
    { mismatch: 'false done', source_ref: 'false-done@1', expected: 'structured candidate and source', transcript: spec, response: { done: true } },
    { mismatch: 'conflicting dimensions', source_ref: 'duplicate-spec@1', expected: 'one literal specification', transcript: `${spec}\nPANEL: 1100 x 2000 mm, qty 2`, response: item },
  ])('blocks $mismatch ($source_ref → $expected)', async ({ transcript, response }) => {
    const call = provider([response]);
    const quotes = new TradiesQuotes(root(), call);
    const run = quotes.submit({ ...intake, transcript });
    await run.completion;
    expect(quotes.list().cards[0].status).toBe('Blocked');
    expect(quotes.artifact(run.id)).toBeNull();
    expect(call).toHaveBeenCalledTimes(1);
  });
});

it('fails closed on verifier contradiction or a pass without primary evidence, and includes failed attempt cost', async () => {
  const call = provider([item, { ...independent, result: 'fail', reason: 'Intake explicitly excludes a second panel' }, item, { ...independent, price_evidence: '' }, item, independent]);
  const quotes = new TradiesQuotes(root(), call);
  for (const [i, extra] of ['Only one panel, not two.', 'Synthetic sample.', 'Nothing else.'].entries()) {
    const run = quotes.submit({ ...intake, intakeId: `check-${i}`, transcript: `${spec}\n${extra}` });
    await run.completion;
    if (i < 2) expect(quotes.artifact(run.id)).toBeNull();
    else expect(quotes.accept(run.id, quotes.list().cards[0].artifactDigest!)).toBe('accepted');
  }
  expect(quotes.list().budget).toMatchObject({ accepted: 1, completed: 1, needsCorrection: 2, costPerAcceptedUsd: 0.006 });
});

it('reserves spend before calls; cap blocks another call and missing usage is not zero', async () => {
  const call = provider();
  call.mockReset().mockResolvedValueOnce({ content: JSON.stringify(item), usage: quoteUsage(undefined, 'deepseek/deepseek-v4.1-flash-1017') });
  const quotes = new TradiesQuotes(root(), call, { runCapUsd: 0.1, dailyCapUsd: 0.075 });
  const run = quotes.submit(intake);
  await run.completion;
  expect(call).toHaveBeenCalledTimes(1);
  expect(quotes.list().cards[0]).toMatchObject({ status: 'Blocked', reason: 'Spend cap blocks the next call' });
  expect(quotes.list().budget).toMatchObject({ cohortUnknownAttempts: 1, costPerAcceptedUsd: null, todayReservedOrBilledUsd: 0.05 });
});

it('rejects private storage symlinks and unredacted input', () => {
  const dir = root();
  mkdirSync(path.dirname(dir), { mode: 0o700 });
  symlinkSync(os.tmpdir(), dir, 'dir');
  expect(() => new TradiesQuotes(dir).list()).toThrow('not private');
  rmSync(dir);
  mkdirSync(dir, { mode: 0o700 });
  const target = path.join(path.dirname(dir), 'sibling');
  writeFileSync(target, '[]', { mode: 0o600 });
  symlinkSync(target, path.join(dir, 'runs.json'));
  expect(() => new TradiesQuotes(dir).list()).toThrow('not private');
  expect(quoteInput.safeParse({ ...intake, transcript: `${spec}\nEmail name@example.com` }).success).toBe(false);
});

it('requires authorization and denies mismatched mode IDs, traversal, streams, vault paths and workdirs at the API boundary', async () => {
  const quotes = new TradiesQuotes(root(), provider());
  const first = quotes.submit(intake);
  await first.completion;
  const app = createProjectModeRoutes(quotes, c => c.req.header('authorization') === 'test');
  const auth = { authorization: 'test' };
  expect((await app.request(`${scoped}/board`)).status).toBe(401);
  expect((await app.request(`${scoped}/artifacts/${first.id}`)).status).toBe(401);
  for (const uri of [`/api/project-modes/operator/artifacts/${first.id}`, `${scoped}/artifacts/..%2F${first.id}`, `${scoped}/events`, `${scoped}/vault/search`, `${scoped}/workdirs`, `${scoped}/tools/shell`]) {
    expect((await app.request(uri, { headers: auth })).status, uri).toBe(404);
  }
  expect((await app.request(`${scoped}/artifacts/${first.id}`, { headers: { ...auth, 'x-aletheia-mode': 'operator' } })).status).toBe(404);
  const pdf = await app.request(`${scoped}/artifacts/${first.id}`, { headers: auth });
  expect(pdf.status).toBe(200);
  expect(pdf.headers.get('cache-control')).toBe('no-store');
  expect(pdf.headers.get('content-type')).toBe('application/pdf');
  const id = quotes.list().cards[0].artifactDigest;
  const accept = await app.request(`${scoped}/accept/${first.id}`, { method: 'POST', headers: { ...auth, ...headers }, body: JSON.stringify({ digest: id }) });
  expect(await accept.json()).toEqual({ status: 'Verified', sent: false });
});
