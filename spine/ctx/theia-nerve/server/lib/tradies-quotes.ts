import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { CHECKER, EXTRACTOR, QUOTE_MODE, QUOTE_POLICY, QUOTE_SKILL, SPECIALIST_PROMPTS, type SpecialistTemplate } from './aletheia-project-modes.js';
import { getModelPricing, getOpenRouterApiKey, getOpenRouterBaseUrl } from './openrouter-pricing.js';
import { renderQuoteDraft } from './tradies-quote-pdf.js';

// Synthetic pilot book: never treat these amounts as a customer's agreed prices.
export const PRICE_BOOK = { ref: 'nz-tradies-synthetic-price-book@1', currency: 'NZD', sku: 'PANEL', centsPerM2: 12500, gstBasisPoints: 1500 } as const;
const priceEvidence = JSON.stringify(PRICE_BOOK);
const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const hashObject = (o: unknown) => digest(JSON.stringify(o));
const bounds = z.number().int().min(100).max(5000);
const candidateSchema = z.strictObject({ sku: z.literal(PRICE_BOOK.sku), width_mm: bounds, height_mm: bounds,
  quantity: z.number().int().min(1).max(30), evidence: z.string().min(1).max(300) });
const verdict = z.strictObject({ result: z.enum(['pass', 'fail', 'unverified']), intake_evidence: z.string(), price_evidence: z.string(), reason: z.string().max(500) });
export const quoteInput = z.strictObject({
  intakeId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/).transform(s => s.toLowerCase()),
  transcript: z.string().trim().min(20).max(5000).refine(s => Buffer.byteLength(s) <= 5000 && !/@|https?:\/\/|(?:\d[ ()+.-]*){8}/i.test(s), 'Remove contact and identifying information'),
  redacted: z.literal(true),
});
type Input = z.infer<typeof quoteInput>;
type Candidate = z.infer<typeof candidateSchema>;
const round = (n: number, divisor: number) => Math.floor((n + divisor / 2) / divisor);
function totals(item: Candidate) {
  const subtotalCents = round(item.width_mm * item.height_mm * item.quantity * PRICE_BOOK.centsPerM2, 1_000_000);
  const gstCents = round(subtotalCents * PRICE_BOOK.gstBasisPoints, 10_000);
  return { currency: 'NZD' as const, subtotalCents, gstCents, totalCents: subtotalCents + gstCents };
}
function checkCandidate(output: unknown, transcript: string) {
  const item = candidateSchema.parse(output);
  // The v1 pilot has one rectangular priced line. The measurements are literal
  // evidence, not numbers reconstructed by a model from unrelated sentences.
  const pattern = /^\s*(\w+):\s*(\d+)\s*(?:mm\s*)?[x×]\s*(\d+)\s*mm\s*,\s*(?:qty|quantity)\s+(\d+)\s*\.?\s*$/i;
  const lines = transcript.split(/\r?\n/).map(s => s.trim());
  const specifications = lines.filter(s => pattern.test(s));
  const match = pattern.exec(item.evidence);
  if (specifications.length !== 1 || specifications[0] !== item.evidence || !match ||
    match[1].toUpperCase() !== item.sku || +match[2] !== item.width_mm || +match[3] !== item.height_mm || +match[4] !== item.quantity) {
    throw new Error('Exactly one literal, supported SKU and dimension/quantity line is required');
  }
  return item;
}

type Usage = { input: number | null; output: number | null; cacheRead: number | null; cacheWrite: number | null;
  providerBilledUsd: number | null; estimatedUsd: number | null };
const unknownUsage = (): Usage => ({ input: null, output: null, cacheRead: null, cacheWrite: null, providerBilledUsd: null, estimatedUsd: null });
function metric(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}
export function quoteUsage(raw: unknown, model: string): Usage {
  const value = z.object({ prompt_tokens: z.unknown(), completion_tokens: z.unknown(), cost: z.unknown(),
    prompt_tokens_details: z.object({ cached_tokens: z.unknown(), cache_write_tokens: z.unknown() }).optional() }).safeParse(raw);
  if (!value.success) return unknownUsage();
  const u = value.data;
  const input = metric(u.prompt_tokens), output = metric(u.completion_tokens), providerBilledUsd = metric(u.cost);
  const p = getModelPricing(model);
  return { input, output, cacheRead: metric(u.prompt_tokens_details?.cached_tokens), cacheWrite: metric(u.prompt_tokens_details?.cache_write_tokens),
    providerBilledUsd, estimatedUsd: providerBilledUsd === null && input !== null && output !== null
      ? (input * p.promptPer1M + output * p.completionPer1M) / 1e6 : null };
}

type Invocation = { model: string; system: string; packet: string; capUsd: number; elapsedLimit: number };
type Reply = { content: string; usage: Usage };
export async function callQuoteModel({ model, system, packet, capUsd, elapsedLimit }: Invocation): Promise<Reply> {
  const key = getOpenRouterApiKey();
  const baseUrl = getOpenRouterBaseUrl();
  if (!key || baseUrl !== 'https://openrouter.ai/api/v1') throw new Error('Approved OpenRouter route unavailable');
  const maxTokens = 800;
  // Reserve the entire stage cap; require provider-side rate ceilings on both
  // token classes, no alternate model, no tools, and no per-request surcharge.
  const rateCeiling = capUsd / 12000 * 1_000_000;
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(elapsedLimit * 1000),
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model, messages: [{ role: 'system', content: system }, { role: 'user', content: packet }],
      max_tokens: maxTokens, reasoning: { effort: 'low' }, response_format: { type: 'json_object' }, usage: { include: true },
      provider: { allow_fallbacks: false, require_parameters: true, data_collection: 'deny', max_price: { prompt: rateCeiling, completion: rateCeiling, request: 0 } } }),
  });
  if (!response.ok) throw new Error(`Approved model request failed (${response.status})`);
  const reply = await response.json() as { model?: string; choices?: { finish_reason?: string; message?: { content?: string } }[]; usage?: unknown };
  const usage = quoteUsage(reply.usage, model);
  // Preserve charged usage even if the response is unusable.
  return { content: reply.model === model && reply.choices?.[0]?.finish_reason === 'stop' ? reply.choices?.[0]?.message?.content ?? '' : '', usage };
}

type Attempt = {
  id: string; stageId: string; stageRevision: number; runId: string; modeRef: string; templateRef: string; model: string;
  effort: 'low'; day: string; startedAt: number; elapsedMs: number | null; retries: 0; toolCount: 0;
  reservedUsd: number; usage: Usage; outcome: 'running' | 'pass' | 'fail' | 'bail_out'; evidenceRefs: string[];
};
type Result = 'pass' | 'fail' | 'unverified';
type Receipt = { status: 'pass' | 'fail' | 'bail_out'; output_refs: string[]; evidence: { check_ref: string; result: Result; source_refs: string[] }[];
  could_not_verify: string[]; what_would_unblock_me: string[] };
type Run = { id: string; intakeId: string; createdAt: number; transcript: string; sourceRef: string;
  status: 'Queued' | 'Running' | 'Blocked' | 'Needs decision' | 'Verified'; reason?: string; acceptedAt?: number;
  correction?: { source_ref: string; mismatch: string; expected_invariant: string };
  stopBriefing?: { summary: string; evidenceRefs: string[] };
  contract: { goal: string; owner: string; scope: string; acceptance: string[]; stop: string; nextOwner: string };
  pinned: { policy: string; mode: string; template: string; priceBook: string; stages: { id: string; model: string; limits: SpecialistTemplate['budget']; templateDigest: string; promptDigest: string; skillsDigest: string; checksDigest: string }[] };
  priceBook: typeof PRICE_BOOK; candidate?: Candidate; totals?: ReturnType<typeof totals>; artifactDigest?: string; artifactBytes?: string; attempts: Attempt[]; receipts: Receipt[];
};

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Auckland' }).format(new Date());
const usageCost = (attempt: Attempt) => attempt.usage.providerBilledUsd ?? attempt.usage.estimatedUsd;
const boundedCost = (attempt: Attempt) => attempt.usage.providerBilledUsd ?? Math.max(attempt.reservedUsd, attempt.usage.estimatedUsd ?? 0);
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const money = (c: number) => `NZD ${(c / 100).toFixed(2)}`;
function pdf(run: Run) {
  const item = run.candidate!, amount = run.totals!;
  return renderQuoteDraft(['DRAFT ONLY - NOT SENT', `Intake ${run.intakeId}`, `${item.sku}: ${item.width_mm} x ${item.height_mm} mm, quantity ${item.quantity}`,
    `Subtotal: ${money(amount.subtotalCents)}`, `GST (15%): ${money(amount.gstCents)}`, `Total: ${money(amount.totalCents)}`,
    'Synthetic pilot pricing - not a customer offer.', `Price evidence: ${run.priceBook.ref}`]);
}

export class TradiesQuotes {
  private readonly active = new Set<string>();
  private readonly directory: string;
  private readonly invoke: typeof callQuoteModel;
  private readonly caps: { runCapUsd: number; dailyCapUsd: number };
  constructor(directory: string, invoke = callQuoteModel, caps = { runCapUsd: Number(QUOTE_MODE.runCapUsd), dailyCapUsd: Number(QUOTE_MODE.dailyCapUsd) }) {
    this.directory = directory;
    this.invoke = invoke;
    this.caps = caps;
  }

  private checkDirectory() {
    for (const dir of [path.dirname(this.directory), this.directory]) {
      const stat = lstatSync(dir);
      if (!stat.isDirectory() || (stat.mode & 0o077) !== 0) throw new Error('Project storage is not private');
    }
  }

  private read(): Run[] {
    let rows: Run[];
    try {
      this.checkDirectory();
      const file = path.join(this.directory, 'runs.json');
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0) throw new Error('Project ledger is not private');
      const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
      try { rows = JSON.parse(readFileSync(fd, 'utf8')) as Run[]; } finally { closeSync(fd); }
    }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
    let dirty = false;
    for (const run of rows) {
      if ((run.status === 'Running' || run.status === 'Queued') && !this.active.has(run.id)) {
        dirty = true;
        run.status = 'Blocked';
        run.reason = 'Interrupted; provider charge could not be verified. No automatic replay.';
        for (const attempt of run.attempts) if (attempt.outcome === 'running') attempt.outcome = 'bail_out';
      }
    }
    if (dirty) this.write(rows);
    return rows;
  }

  private write(rows: Run[]) {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const file = path.join(this.directory, 'runs.json');
    this.checkDirectory();
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temp, JSON.stringify(rows), { flag: 'wx', mode: 0o600, flush: true });
      renameSync(temp, file);
    } finally { rmSync(temp, { force: true }); }
  }

  private update(id: string, change: (run: Run, rows: Run[]) => void) {
    const rows = this.read();
    const run = rows.find(row => row.id === id);
    if (!run) throw new Error('Unknown run');
    change(run, rows);
    this.write(rows);
  }

  submit(input: Input) {
    const rows = this.read();
    const transcript = input.transcript.replace(/\r\n/g, '\n');
    const sourceRef = `sha256:${digest(transcript)}`;
    const previous = rows.find(row => row.intakeId === input.intakeId || row.sourceRef === sourceRef);
    if (previous) return { id: previous.id, duplicate: true, conflict: previous.sourceRef !== sourceRef };
    const id = randomUUID();
    const stages = [EXTRACTOR, CHECKER].map(t => ({ id: t.id, model: QUOTE_POLICY.models[t.model.tier], limits: t.budget, templateDigest: hashObject(t),
      promptDigest: digest(QUOTE_POLICY.instructions + SPECIALIST_PROMPTS[t.system_prompt.ref]), skillsDigest: hashObject(t.skills.length ? [QUOTE_SKILL] : []),
      checksDigest: hashObject(t.verification.checks) }));
    const run: Run = { id, intakeId: input.intakeId, createdAt: Date.now(), transcript, sourceRef, status: 'Queued',
      contract: { goal: 'Create one unsent synthetic NZD quote draft', owner: 'operator', scope: QUOTE_MODE.id,
        acceptance: CHECKER.verification.checks, stop: 'Missing, conflicting, unsupported or unverified evidence; cap', nextOwner: 'operator' },
      pinned: { policy: QUOTE_POLICY.ref, mode: `${QUOTE_MODE.id}@${QUOTE_MODE.revision}`, template: QUOTE_MODE.template, priceBook: hashObject(PRICE_BOOK), stages }, priceBook: PRICE_BOOK, attempts: [], receipts: [] };
    this.active.add(id);
    try { this.write([run, ...rows]); } catch (error) { this.active.delete(id); throw error; }
    const completion = this.execute(run).finally(() => this.active.delete(id));
    // The operator sees the persisted result. A disk error is logged without input.
    void completion.catch(() => console.error('[project-modes] Could not persist quote result'));
    return { id, duplicate: false, conflict: false, completion };
  }

  private async invokeStage(run: Run, template: SpecialistTemplate, data: unknown, refs: string[],
    validate: (output: unknown) => { status: 'pass' | 'fail' | 'bail_out'; reason?: string }) {
    const model = QUOTE_POLICY.models[template.model.tier];
    const attempt: Attempt = { id: `${run.id}:${template.id}:1`, runId: run.id, stageId: template.id, stageRevision: template.revision,
      modeRef: run.pinned.mode, templateRef: run.pinned.template, model, effort: 'low', day: today(), startedAt: Date.now(), elapsedMs: null,
      retries: 0, toolCount: 0, reservedUsd: template.budget.max_spend_usd, usage: unknownUsage(), outcome: 'running', evidenceRefs: refs };
    const system = `${QUOTE_POLICY.instructions}\n${SPECIALIST_PROMPTS[template.system_prompt.ref]}${template.skills.length ? `\n${QUOTE_SKILL}` : ''}`;
    const packet = JSON.stringify(data);
    if (Buffer.byteLength(system + packet) + 1000 > template.budget.max_total_tokens) throw new Error('Stage context exceeds the token cap');
    this.update(run.id, (row, rows) => {
      const daily = rows.flatMap(x => x.attempts).filter(a => a.day === attempt.day);
      if (sum(daily.map(boundedCost)) + attempt.reservedUsd > this.caps.dailyCapUsd + 1e-10 ||
          sum(row.attempts.map(boundedCost)) + attempt.reservedUsd > this.caps.runCapUsd + 1e-10) throw new Error('Spend cap blocks the next call');
      if (row.attempts.some(a => a.id === attempt.id)) throw new Error('Attempt already recorded');
      row.status = 'Running';
      row.attempts.push(attempt);
    });
    let reason = 'Required evidence could not be verified';
    try {
      const reply = await this.invoke({ model, system, packet, capUsd: attempt.reservedUsd, elapsedLimit: template.budget.max_elapsed_seconds });
      attempt.usage = reply.usage;
      if ((usageCost(attempt) ?? 0) > attempt.reservedUsd ||
          (attempt.usage.input ?? 0) + (attempt.usage.output ?? 0) > template.budget.max_total_tokens) throw new Error('Provider usage exceeded the reserved limits');
      let result;
      try { result = validate(JSON.parse(reply.content)); }
      catch { result = { status: 'fail' as const, reason: 'Missing, impossible, conflicting or invalid stage evidence' }; }
      attempt.outcome = result.status;
      reason = result.reason ?? reason;
    } catch (error) {
      attempt.outcome = 'bail_out';
      if (error instanceof Error && error.message === 'Provider usage exceeded the reserved limits') reason = error.message;
      else reason = 'Approved stage unavailable or usage could not be reconciled';
    } finally {
      attempt.elapsedMs = Date.now() - attempt.startedAt;
      this.update(run.id, row => {
        const index = row.attempts.findIndex(a => a.id === attempt.id);
        row.attempts[index] = attempt;
        const status = attempt.outcome === 'running' ? 'bail_out' : attempt.outcome;
        row.receipts.push({ status, output_refs: status === 'pass' && template.id === EXTRACTOR.id && run.candidate ? [`sha256:${hashObject(run.candidate)}`] : [],
          evidence: template.verification.checks.map(check_ref => ({ check_ref, result: status === 'bail_out' ? 'unverified' : status, source_refs: refs })),
          could_not_verify: status === 'pass' ? [] : [reason], what_would_unblock_me: status === 'pass' ? [] : ['Review pinned sources and correct the intake or check the provider.'] });
      });
    }
    if (attempt.outcome !== 'pass') throw new Error(reason);
  }

  private async execute(run: Run) {
    try {
      await this.invokeStage(run, EXTRACTOR, { transcript: run.transcript }, [run.sourceRef], output => {
        if (z.strictObject({ bail_out: z.literal(true) }).safeParse(output).success) return { status: 'bail_out', reason: 'Extraction could not verify the required fields' };
        run.candidate = checkCandidate(output, run.transcript);
        run.totals = totals(run.candidate);
        return { status: 'pass' };
      });
      await this.invokeStage(run, CHECKER, { transcript: run.transcript, item: run.candidate, totals: run.totals, price_evidence: priceEvidence },
        [run.sourceRef, `sha256:${run.pinned.priceBook}`, `sha256:${hashObject(run.candidate)}`], output => {
          const finding = verdict.parse(output);
          if (finding.result === 'fail') return { status: 'fail', reason: 'Independent check found an omission or contradiction' };
          if (finding.result !== 'pass' || finding.intake_evidence !== run.candidate?.evidence || finding.price_evidence !== priceEvidence) {
            return { status: 'bail_out', reason: 'Independent check did not verify both primary sources' };
          }
          return { status: 'pass' };
        });
      this.update(run.id, row => {
        row.candidate = run.candidate;
        row.totals = run.totals;
        const artifact = pdf(run);
        row.artifactDigest = digest(artifact);
        row.artifactBytes = artifact.toString('base64');
        row.status = 'Needs decision';
        row.stopBriefing = { summary: 'Deterministic NZD pricing and independent source verification passed. Is this unsent draft usable?', evidenceRefs: [row.sourceRef, `sha256:${row.pinned.priceBook}`, `sha256:${row.artifactDigest}`] };
      });
    } catch (error) {
      this.update(run.id, row => {
        row.status = 'Blocked';
        row.reason = error instanceof Error ? error.message : 'Quote blocked';
        if (row.attempts.at(-1)?.outcome === 'fail') {
          row.correction = { source_ref: row.sourceRef, mismatch: row.reason, expected_invariant: 'One literal priced specification, consistent with all intake and supported by both primary sources' };
        }
        row.stopBriefing = { summary: `No draft emitted. ${row.reason}`, evidenceRefs: [row.sourceRef] };
      });
    }
  }

  list() {
    const rows = this.read();
    const attempts = rows.flatMap(row => row.attempts);
    const known = attempts.flatMap(a => usageCost(a) ?? []);
    const accepted = rows.filter(row => row.status === 'Verified').length;
    return { cards: rows.map(({ transcript: _private, artifactBytes: _artifact, priceBook: _book, ...row }) => row),
      budget: { dailyCapUsd: this.caps.dailyCapUsd, runCapUsd: this.caps.runCapUsd, todayReservedOrBilledUsd: sum(attempts.filter(a => a.day === today()).map(boundedCost)),
        accepted, completed: rows.filter(row => row.artifactDigest).length, needsCorrection: rows.filter(row => row.status === 'Blocked').length,
        cohortKnownUsd: sum(known), cohortUnknownAttempts: attempts.length - known.length,
        costPerAcceptedUsd: accepted && known.length === attempts.length ? sum(known) / accepted : null } };
  }

  evidence(id: string) {
    const row = this.read().find(r => r.id === id);
    return row && { sourceRef: row.sourceRef, transcript: row.transcript, priceBook: row.priceBook };
  }

  artifact(id: string) {
    const row = this.read().find(r => r.id === id);
    if (!row?.artifactDigest || !row.artifactBytes) return null;
    const bytes = Buffer.from(row.artifactBytes, 'base64');
    return digest(bytes) === row.artifactDigest ? bytes : null;
  }

  accept(id: string, expectedDigest: string) {
    const row = this.read().find(r => r.id === id);
    if (!row) return 'missing';
    if (!row.artifactDigest || row.artifactDigest !== expectedDigest || !this.artifact(id)) return 'conflict';
    if (row.status === 'Verified') return 'accepted';
    if (row.status !== 'Needs decision' || row.receipts.at(-1)?.status !== 'pass') return 'conflict';
    this.update(id, run => { run.status = 'Verified'; run.acceptedAt = Date.now(); });
    return 'accepted';
  }
}
