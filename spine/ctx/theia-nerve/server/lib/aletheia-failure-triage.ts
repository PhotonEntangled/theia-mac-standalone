/**
 * Aletheia Bounded Once-Per-Stage Failure Triage.
 *
 * Hooks ONLY onto terminal stop events:
 *  - storm_breaker_tripped
 *  - loop_detector_escalated
 *  - worker_bail_out (schema-valid worker bail_out)
 *
 * Explicitly NEVER triggers on `inform` or `constrain` hints.
 *
 * Guarantees:
 *  - Atomic once-only `(run_id, stage_id)` claim; re-entry / dual signals / restarted delivery reuse cached outcome.
 *  - Never spawns recursive triage or accepts its own output as input.
 *  - Short-circuits deterministic permission, scope, cancellation, and budget denials to a deterministic `bail_out` (0 LLM calls).
 *  - Otherwise performs AT MOST ONE fresh, low-cost, tool-free LLM call (`z-ai/glm-5.3-flash`, 10s timeout, 400 max tokens).
 *  - Strictly schema-validates output; timeout, malformed JSON, schema failure, or insufficient budget -> deterministic `bail_out`.
 *  - Never auto-replays tools; surfaces `recovered_plan` cleanly to the coordinator/user.
 *
 * @module
 */

import { z } from 'zod';
import {
  assertModelAllowed,
  getOpenRouterApiKey,
  getOpenRouterBaseUrl,
} from './openrouter-pricing.js';

export const DEFAULT_FAILURE_TRIAGE_MODEL = 'qwen/qwen4-35b-a3b';
export const FAILURE_TRIAGE_TIMEOUT_MS = 10_000;
export const FAILURE_TRIAGE_MAX_TOKENS = 400;
export const FAILURE_TRIAGE_MAX_TOOL_SUMMARIES = 5;
export const FAILURE_TRIAGE_MIN_BUDGET_USD = 0.002;

export const TERMINAL_FAILURE_TRIAGE_TRIGGERS = [
  'storm_breaker_tripped',
  'loop_detector_escalated',
  'worker_bail_out',
] as const;

export type FailureTriageTrigger = (typeof TERMINAL_FAILURE_TRIAGE_TRIGGERS)[number];

export function isTerminalFailureTriageTrigger(signal: string): signal is FailureTriageTrigger {
  return (TERMINAL_FAILURE_TRIAGE_TRIGGERS as readonly string[]).includes(signal);
}

// ── Strict Output Schema ─────────────────────────────────────────────

export const FailureTriageOutputSchema = z
  .strictObject({
    status: z.enum(['recovered_plan', 'bail_out']),
    reason: z.string().trim().min(1).max(800),
    evidence_refs: z.array(z.string().trim().min(1).max(200)).max(12),
    could_not_verify: z.array(z.string().trim().min(1).max(300)).max(12),
    what_would_unblock_me: z.array(z.string().trim().min(1).max(300)).max(12),
    one_next_step: z.string().trim().min(1).max(400).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.status === 'recovered_plan' && !val.one_next_step) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['one_next_step'],
        message: 'recovered_plan requires a concrete one_next_step',
      });
    }
  });

export type FailureTriageOutput = z.infer<typeof FailureTriageOutputSchema>;

// ── Worker Bail-Out Detection ────────────────────────────────────────

export const WorkerBailOutSignalSchema = z.object({
  status: z.literal('bail_out').optional(),
  bail_out: z.literal(true).optional(),
  reason: z.string().trim().min(1).optional(),
  evidence_refs: z.array(z.string().trim().min(1)).optional(),
  could_not_verify: z.array(z.string().trim().min(1)).optional(),
  what_would_unblock_me: z.array(z.string().trim().min(1)).optional(),
}).refine(
  (v) => v.status === 'bail_out' || v.bail_out === true,
  { message: 'Not a bail_out signal' },
);

export type WorkerBailOutSignal = z.infer<typeof WorkerBailOutSignalSchema>;

export function parseWorkerBailOutSignal(rawText: string): WorkerBailOutSignal | null {
  const trimmed = (rawText || '').trim();
  if (!trimmed) return null;
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1]!.trim() : trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1));
    const res = WorkerBailOutSignalSchema.safeParse(parsed);
    return res.success ? res.data : null;
  } catch {
    return null;
  }
}

// ── Sanitization & Deterministic Denial Short-Circuit ────────────────

const SECRET_PATTERNS: ReadonlyArray<RegExp> = [
  /sk-or-v1-[a-zA-Z0-9_-]+/g,
  /Bearer\s+[a-zA-Z0-9._-]+/gi,
  /(?:api[_-]?key|token|secret|password)\s*[:=]\s*['"]?[^\s'",}]+['"]?/gi,
];

export function sanitizeTriageText(text: string, maxChars = 300): string {
  let clean = String(text || '').replace(/\s+/g, ' ').trim();
  for (const re of SECRET_PATTERNS) {
    clean = clean.replace(re, '[REDACTED]');
  }
  return clean.length > maxChars ? `${clean.slice(0, maxChars - 3)}...` : clean;
}

export type DeterministicDenialCategory =
  | 'permission_denied'
  | 'scope_denied'
  | 'cancelled'
  | 'budget_denied';

const DENIAL_RULES: ReadonlyArray<{
  category: DeterministicDenialCategory;
  pattern: RegExp;
  unblock: string;
}> = [
  {
    category: 'budget_denied',
    pattern: /\b(?:BUDGET_CAP_EXCEEDED|spend cap|budget cap|HTTP 429|quota exceeded|insufficient budget)\b/i,
    unblock: 'Increase or reset the spend budget cap before retrying.',
  },
  {
    category: 'permission_denied',
    pattern: /\b(?:VETO_BANNED_PROVIDER|HTTP 403|L5_NO_BASH|EACCES|EPERM|permission denied|forbidden|unauthorized|not authorized|shell disabled)\b/i,
    unblock: 'Grant the required permission/security level or use an allowed provider/tool.',
  },
  {
    category: 'scope_denied',
    pattern: /\b(?:outside allowed|path jail|writer lease|scope violation|read-only|ALETHEIORAMA user notes|disallowed path)\b/i,
    unblock: 'Adjust task scope or acquire the required workspace lease before retrying.',
  },
  {
    category: 'cancelled',
    pattern: /\b(?:AbortError|aborted|cancelled|canceled|operator stopped|signal aborted)\b/i,
    unblock: 'Explicitly re-initiate the run if the work is still wanted.',
  },
];

export function classifyDeterministicDenial(params: {
  errorCategory?: string;
  errorFingerprint: string;
  remainingBudgetUsd?: number;
  aborted?: boolean;
}): { category: DeterministicDenialCategory; unblock: string } | null {
  if (params.aborted) {
    return {
      category: 'cancelled',
      unblock: 'Explicitly re-initiate the run if the work is still wanted.',
    };
  }
  if (
    typeof params.remainingBudgetUsd === 'number' &&
    Number.isFinite(params.remainingBudgetUsd) &&
    params.remainingBudgetUsd < FAILURE_TRIAGE_MIN_BUDGET_USD
  ) {
    return {
      category: 'budget_denied',
      unblock: 'Increase or reset the spend budget cap before retrying.',
    };
  }
  const haystack = `${params.errorCategory || ''} ${params.errorFingerprint || ''}`;
  for (const rule of DENIAL_RULES) {
    if (rule.pattern.test(haystack)) {
      return { category: rule.category, unblock: rule.unblock };
    }
  }
  return null;
}

// ── Triage Input & Outcome Types ─────────────────────────────────────

export interface TriageToolSummary {
  tool: string;
  ok: boolean;
  summary: string;
}

export interface FailureTriageRequest {
  runId: string;
  stageId: string;
  trigger: FailureTriageTrigger;
  errorCategory: string;
  errorFingerprint: string;
  toolSummaries: ReadonlyArray<TriageToolSummary>;
  objective: string;
  constraints?: ReadonlyArray<string>;
  verifiedState?: string;
  mutationReceiptPresent?: boolean;
  remainingBudgetUsd?: number;
  aborted?: boolean;
  model?: string;
  timeoutMs?: number;
  maxOutputTokens?: number;
  /** Internal recursion guard — callers must never set this. */
  isTriageContext?: boolean;
}

export interface FailureTriageOutcome {
  runId: string;
  stageId: string;
  trigger: FailureTriageTrigger;
  output: FailureTriageOutput;
  llmCalled: boolean;
  fromCache: boolean;
  shortCircuited: boolean;
  shortCircuitCategory?: DeterministicDenialCategory;
  fallbackReason?: string;
  modelUsed?: string;
  latencyMs: number;
}

export type FailureTriageModelCaller = (params: {
  model: string;
  systemPrompt: string;
  userPrompt: string;
  maxTokens: number;
  signal: AbortSignal;
}) => Promise<string>;

// ── Default Tool-Free OpenRouter Caller ──────────────────────────────

async function defaultToolFreeOpenRouterCall(params: {
  model: string;
  systemPrompt: string;
  userPrompt: string;
  maxTokens: number;
  signal: AbortSignal;
}): Promise<string> {
  assertModelAllowed(params.model);
  const apiKey = getOpenRouterApiKey();
  if (!apiKey) {
    throw new Error('OPENROUTER_API_KEY is not configured');
  }
  const url = `${getOpenRouterBaseUrl()}/chat/completions`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: params.model,
      messages: [
        { role: 'system', content: params.systemPrompt },
        { role: 'user', content: params.userPrompt },
      ],
      max_tokens: Math.min(params.maxTokens, FAILURE_TRIAGE_MAX_TOKENS),
      temperature: 0.1,
      stream: false,
      // Explicitly NO tools, NO tool_choice.
    }),
    signal: params.signal,
  });
  if (!res.ok) {
    throw new Error(`OpenRouter HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw new Error('Empty triage response content');
  }
  return content;
}

// ── Triage Prompt Builder & Parser ───────────────────────────────────

function buildDeterministicBailOut(params: {
  reason: string;
  evidenceRefs: string[];
  couldNotVerify: string[];
  whatWouldUnblockMe: string[];
}): FailureTriageOutput {
  return {
    status: 'bail_out',
    reason: sanitizeTriageText(params.reason, 750) || 'Deterministic bail_out triggered.',
    evidence_refs: params.evidenceRefs.map((e) => sanitizeTriageText(e, 190)).filter(Boolean).slice(0, 12),
    could_not_verify:
      params.couldNotVerify.length > 0
        ? params.couldNotVerify.map((c) => sanitizeTriageText(c, 290)).filter(Boolean).slice(0, 12)
        : ['Side-effect / mutation state could not be verified after halt.'],
    what_would_unblock_me:
      params.whatWouldUnblockMe.length > 0
        ? params.whatWouldUnblockMe.map((w) => sanitizeTriageText(w, 290)).filter(Boolean).slice(0, 12)
        : ['Human or coordinator intervention with clarified inputs or permissions.'],
  };
}

function buildFailureTriagePrompts(req: FailureTriageRequest): {
  systemPrompt: string;
  userPrompt: string;
} {
  const boundedTools = (req.toolSummaries || [])
    .slice(-FAILURE_TRIAGE_MAX_TOOL_SUMMARIES)
    .map((t, idx) => `${idx + 1}. [${t.ok ? 'OK' : 'ERR'}] ${sanitizeTriageText(t.tool, 60)}: ${sanitizeTriageText(t.summary, 240)}`);

  const mutationStatus = req.mutationReceiptPresent
    ? sanitizeTriageText(req.verifiedState || 'Receipt recorded.', 300)
    : `Mutation status is UNKNOWN (no verified receipt). ${sanitizeTriageText(req.verifiedState || '', 240)}`.trim();

  const systemPrompt = [
    'You are the THEIA Bounded Failure Triage Analyst (tool-free, single-shot).',
    'You have ZERO tools, ZERO write capability, and CANNOT replay or retry actions.',
    'Diagnose why the stage halted and emit ONLY a strict JSON object with keys:',
    '{',
    '  "status": "recovered_plan" | "bail_out",',
    '  "reason": "Concise factual diagnosis",',
    '  "evidence_refs": ["short evidence ref"],',
    '  "could_not_verify": ["what remains unverified"],',
    '  "what_would_unblock_me": ["concrete unblock requirement"],',
    '  "one_next_step": "Required ONLY when status=recovered_plan: one concrete next step for the coordinator/user"',
    '}',
    'Rules:',
    '- `recovered_plan` is a suggestion only, never proof of recovery.',
    '- Report mutation state as unknown unless a verified receipt establishes it.',
    '- Never invent evidence or claim success. If uncertain, return `bail_out`.',
  ].join('\n');

  const userPrompt = [
    `Trigger: ${req.trigger}`,
    `Error Category: ${sanitizeTriageText(req.errorCategory, 120)}`,
    `Error Fingerprint: ${sanitizeTriageText(req.errorFingerprint, 300)}`,
    `Original Objective: ${sanitizeTriageText(req.objective, 400)}`,
    `Constraints: ${(req.constraints || []).map((c) => sanitizeTriageText(c, 160)).join(' | ') || 'None specified'}`,
    `Verified State: ${mutationStatus}`,
    `Remaining Budget USD: ${typeof req.remainingBudgetUsd === 'number' ? req.remainingBudgetUsd.toFixed(4) : 'unknown'}`,
    'Recent Tool Summaries (max 5):',
    ...(boundedTools.length > 0 ? boundedTools : ['(none)']),
  ].join('\n');

  return { systemPrompt, userPrompt };
}

function parseFailureTriageOutput(rawText: string): FailureTriageOutput | null {
  const trimmed = (rawText || '').trim();
  if (!trimmed) return null;
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1]!.trim() : trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1));
    const validated = FailureTriageOutputSchema.safeParse(parsed);
    return validated.success ? validated.data : null;
  } catch {
    return null;
  }
}

// ── Atomic Once-Per-Stage Coordinator ────────────────────────────────

export class FailureTriageCoordinator {
  private readonly inflight = new Map<string, Promise<FailureTriageOutcome>>();
  private readonly completed = new Map<string, FailureTriageOutcome>();
  private readonly maxCacheEntries: number;
  private readonly callModel: FailureTriageModelCaller;

  constructor(opts?: {
    callModel?: FailureTriageModelCaller;
    maxCacheEntries?: number;
  }) {
    this.callModel = opts?.callModel ?? defaultToolFreeOpenRouterCall;
    this.maxCacheEntries = opts?.maxCacheEntries ?? 500;
  }

  private static claimKey(runId: string, stageId: string): string {
    return `${String(runId || 'unknown').trim()}::${String(stageId || 'default').trim()}`;
  }

  hasClaim(runId: string, stageId: string): boolean {
    const key = FailureTriageCoordinator.claimKey(runId, stageId);
    return this.completed.has(key) || this.inflight.has(key);
  }

  clear(): void {
    this.inflight.clear();
    this.completed.clear();
  }

  async triageStageFailure(req: FailureTriageRequest): Promise<FailureTriageOutcome> {
    const started = Date.now();
    const key = FailureTriageCoordinator.claimKey(req.runId, req.stageId);

    // 1. Recursive triage guard: never triage a triage call.
    if (req.isTriageContext) {
      return {
        runId: req.runId,
        stageId: req.stageId,
        trigger: req.trigger,
        output: buildDeterministicBailOut({
          reason: 'Recursive failure triage blocked by harness invariant.',
          evidenceRefs: [`trigger:${req.trigger}`],
          couldNotVerify: ['Stage recovery could not be verified safely.'],
          whatWouldUnblockMe: ['Coordinator review of the primary stage failure.'],
        }),
        llmCalled: false,
        fromCache: false,
        shortCircuited: true,
        fallbackReason: 'recursive_triage_blocked',
        latencyMs: Date.now() - started,
      };
    }

    // 2. Atomic once-only claim: reuse completed outcome or join in-flight promise.
    const cached = this.completed.get(key);
    if (cached) {
      return { ...cached, fromCache: true };
    }
    const pending = this.inflight.get(key);
    if (pending) {
      const resolved = await pending;
      return { ...resolved, fromCache: true };
    }

    // Synchronously claim the `(run_id, stage_id)` slot BEFORE any await!
    const executionPromise = this.executeOnce(req, started).then((outcome) => {
      this.inflight.delete(key);
      if (this.completed.size >= this.maxCacheEntries) {
        const oldestKey = this.completed.keys().next().value;
        if (oldestKey !== undefined) this.completed.delete(oldestKey);
      }
      this.completed.set(key, outcome);
      return outcome;
    });

    this.inflight.set(key, executionPromise);
    return executionPromise;
  }

  private async executeOnce(
    req: FailureTriageRequest,
    started: number,
  ): Promise<FailureTriageOutcome> {
    const evidenceRefs = [
      `trigger:${req.trigger}`,
      `error_category:${sanitizeTriageText(req.errorCategory, 80)}`,
      ...req.toolSummaries
        .slice(-FAILURE_TRIAGE_MAX_TOOL_SUMMARIES)
        .map((t) => `tool:${sanitizeTriageText(t.tool, 40)}:${t.ok ? 'ok' : 'err'}`),
    ];

    // 3. Deterministic short-circuit for permission, scope, cancellation, and budget denials (0 LLM calls).
    const denial = classifyDeterministicDenial({
      errorCategory: req.errorCategory,
      errorFingerprint: req.errorFingerprint,
      remainingBudgetUsd: req.remainingBudgetUsd,
      aborted: req.aborted,
    });
    if (denial) {
      return {
        runId: req.runId,
        stageId: req.stageId,
        trigger: req.trigger,
        output: buildDeterministicBailOut({
          reason: `Deterministic ${denial.category}: ${sanitizeTriageText(req.errorFingerprint, 300)}`,
          evidenceRefs,
          couldNotVerify: [
            req.mutationReceiptPresent
              ? 'Downstream stage objective remains unverified.'
              : 'Mutation state is unknown (no verified receipt); stage halted before completion.',
          ],
          whatWouldUnblockMe: [denial.unblock],
        }),
        llmCalled: false,
        fromCache: false,
        shortCircuited: true,
        shortCircuitCategory: denial.category,
        latencyMs: Date.now() - started,
      };
    }

    // 4. Single fresh, low-cost, tool-free LLM call capped at 10s & 400 tokens.
    const model = req.model || DEFAULT_FAILURE_TRIAGE_MODEL;
    const timeoutMs = Math.min(req.timeoutMs ?? FAILURE_TRIAGE_TIMEOUT_MS, FAILURE_TRIAGE_TIMEOUT_MS);
    const maxTokens = Math.min(
      req.maxOutputTokens ?? FAILURE_TRIAGE_MAX_TOKENS,
      FAILURE_TRIAGE_MAX_TOKENS,
    );

    const { systemPrompt, userPrompt } = buildFailureTriagePrompts(req);
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;

    try {
      assertModelAllowed(model);
      const rawResponse = await new Promise<string>((resolve, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          controller.abort();
          reject(new Error(`Failure triage timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        this.callModel({
          model,
          systemPrompt,
          userPrompt,
          maxTokens,
          signal: controller.signal,
        }).then(resolve, reject);
      });

      const parsed = parseFailureTriageOutput(rawResponse);
      if (!parsed) {
        return {
          runId: req.runId,
          stageId: req.stageId,
          trigger: req.trigger,
          output: buildDeterministicBailOut({
            reason: `Failure triage output failed strict schema validation after ${req.trigger}.`,
            evidenceRefs,
            couldNotVerify: [
              'Triage model response was malformed or non-compliant.',
              req.mutationReceiptPresent
                ? 'Recovery plan could not be verified.'
                : 'Mutation state is unknown (no verified receipt).',
            ],
            whatWouldUnblockMe: ['Inspect the halted tool errors and decide the next action manually.'],
          }),
          llmCalled: true,
          fromCache: false,
          shortCircuited: false,
          fallbackReason: 'schema_validation_failed',
          modelUsed: model,
          latencyMs: Date.now() - started,
        };
      }

      return {
        runId: req.runId,
        stageId: req.stageId,
        trigger: req.trigger,
        output: parsed,
        llmCalled: true,
        fromCache: false,
        shortCircuited: false,
        modelUsed: model,
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      const reason = timedOut
        ? `Failure triage timed out after ${timeoutMs}ms; emitted deterministic bail_out.`
        : `Failure triage call failed (${sanitizeTriageText((err as Error).message, 160)}); emitted deterministic bail_out.`;
      return {
        runId: req.runId,
        stageId: req.stageId,
        trigger: req.trigger,
        output: buildDeterministicBailOut({
          reason,
          evidenceRefs,
          couldNotVerify: [
            req.mutationReceiptPresent
              ? 'Recovery path could not be diagnosed.'
              : 'Mutation state is unknown (no verified receipt).',
          ],
          whatWouldUnblockMe: ['Review the captured error fingerprint and tool summaries manually.'],
        }),
        llmCalled: true,
        fromCache: false,
        shortCircuited: false,
        fallbackReason: timedOut ? 'timeout' : 'provider_error',
        modelUsed: model,
        latencyMs: Date.now() - started,
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

export const defaultFailureTriageCoordinator = new FailureTriageCoordinator();

export function formatFailureTriageNotice(outcome: FailureTriageOutcome): string {
  const o = outcome.output;
  if (o.status === 'recovered_plan') {
    return [
      `Failure triage (${outcome.trigger}): ${o.reason}`,
      o.one_next_step ? `Suggested next step (not auto-executed): ${o.one_next_step}` : '',
      o.could_not_verify.length > 0 ? `Could not verify: ${o.could_not_verify.join('; ')}` : '',
    ]
      .filter(Boolean)
      .join('\n');
  }
  return [
    `Bail-out (${outcome.trigger}): ${o.reason}`,
    o.could_not_verify.length > 0 ? `Could not verify: ${o.could_not_verify.join('; ')}` : '',
    o.what_would_unblock_me.length > 0
      ? `To unblock: ${o.what_would_unblock_me.join('; ')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');
}
