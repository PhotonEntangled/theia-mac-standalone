/**
 * 24/7 Fault Tolerance Primitives (Slice 2):
 *   1. Per-run & daily USD spend circuit breakers (/srv/aletheia/data/spend-budget.json)
 *      failing closed with HTTP 429 BUDGET_CAP_EXCEEDED.
 *   2. Harness-owned step_id idempotency + Dead-Letter Queue (/srv/aletheia/data/dlq.json).
 *   3. Non-blocking ntfy mobile push notifications for pending Stop-Briefings.
 *
 * @module
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { THEIA_DEV_LOG_PATH } from './aletheia-harness.js';

export const DEFAULT_SPEND_BUDGET_PATH =
  process.env.ALETHEIA_SPEND_BUDGET_PATH || '/srv/aletheia/data/spend-budget.json';

export const DEFAULT_DLQ_PATH =
  process.env.ALETHEIA_DLQ_PATH || '/srv/aletheia/data/dlq.json';

export const DEFAULT_DAILY_CAP_USD = 5.0;
export const DEFAULT_PER_RUN_CAP_USD = 0.75;

function envPositiveNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function todayDateKey(nowMs = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function ensureParentDir(filePath: string): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function writeJsonAtomic(filePath: string, payload: unknown): void {
  ensureParentDir(filePath);
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, filePath);
}

function appendFaultTelemetry(event: string, data: Record<string, unknown>, logPath = THEIA_DEV_LOG_PATH): void {
  try {
    ensureParentDir(logPath);
    const line =
      JSON.stringify({
        event,
        timestamp: new Date().toISOString(),
        ...data,
      }) + '\n';
    void fsp.appendFile(logPath, line, 'utf8').catch(() => {});
  } catch {
    // non-fatal telemetry
  }
}

// ── 1. Per-Run & Daily USD Spend Circuit Breakers ────────────────────

export interface SpendLedgerEntry {
  timestamp: string;
  model: string;
  amountUsd: number;
  runId?: string;
  sessionKey?: string;
}

export interface SpendBudgetStoreFile {
  version: 1;
  date: string;
  dailyCapUsd: number;
  perRunCapUsd: number;
  dailySpentUsd: number;
  callCount: number;
  updatedAt: string;
  recentCalls: SpendLedgerEntry[];
}

export interface SpendBudgetStatus {
  date: string;
  dailyCapUsd: number;
  perRunCapUsd: number;
  dailySpentUsd: number;
  dailyRemainingUsd: number;
  dailyUtilizationPct: number;
  callCount: number;
  updatedAt: string;
  capReached: boolean;
}

export class BudgetCapExceededError extends Error {
  readonly statusCode = 429;
  readonly code = 'BUDGET_CAP_EXCEEDED';
  readonly scope: 'daily' | 'per_run';
  readonly spentUsd: number;
  readonly capUsd: number;

  constructor(params: {
    scope: 'daily' | 'per_run';
    spentUsd: number;
    capUsd: number;
  }) {
    const label = params.scope === 'daily' ? 'Daily' : 'Per-run';
    super(
      `HTTP 429 BUDGET_CAP_EXCEEDED: ${label} USD spend cap reached ($${params.spentUsd.toFixed(4)} / $${params.capUsd.toFixed(2)}).`,
    );
    this.name = 'BudgetCapExceededError';
    this.scope = params.scope;
    this.spentUsd = params.spentUsd;
    this.capUsd = params.capUsd;
  }
}

function readSpendBudgetStore(storePath = DEFAULT_SPEND_BUDGET_PATH, nowMs = Date.now()): SpendBudgetStoreFile {
  const today = todayDateKey(nowMs);
  const envDaily = envPositiveNumber('ALETHEIA_DAILY_CAP_USD', DEFAULT_DAILY_CAP_USD);
  const envPerRun = envPositiveNumber('ALETHEIA_PER_RUN_CAP_USD', DEFAULT_PER_RUN_CAP_USD);

  let parsed: Partial<SpendBudgetStoreFile> | null = null;
  try {
    if (fs.existsSync(storePath)) {
      parsed = JSON.parse(fs.readFileSync(storePath, 'utf8')) as Partial<SpendBudgetStoreFile>;
    }
  } catch {
    parsed = null;
  }

  const dailyCapUsd =
    typeof parsed?.dailyCapUsd === 'number' && Number.isFinite(parsed.dailyCapUsd) && parsed.dailyCapUsd > 0
      ? parsed.dailyCapUsd
      : envDaily;
  const perRunCapUsd =
    typeof parsed?.perRunCapUsd === 'number' && Number.isFinite(parsed.perRunCapUsd) && parsed.perRunCapUsd > 0
      ? parsed.perRunCapUsd
      : envPerRun;

  if (!parsed || parsed.date !== today) {
    return {
      version: 1,
      date: today,
      dailyCapUsd,
      perRunCapUsd,
      dailySpentUsd: 0,
      callCount: 0,
      updatedAt: new Date(nowMs).toISOString(),
      recentCalls: [],
    };
  }

  return {
    version: 1,
    date: today,
    dailyCapUsd,
    perRunCapUsd,
    dailySpentUsd:
      typeof parsed.dailySpentUsd === 'number' && Number.isFinite(parsed.dailySpentUsd) && parsed.dailySpentUsd >= 0
        ? parsed.dailySpentUsd
        : 0,
    callCount:
      typeof parsed.callCount === 'number' && Number.isFinite(parsed.callCount) && parsed.callCount >= 0
        ? parsed.callCount
        : 0,
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date(nowMs).toISOString(),
    recentCalls: Array.isArray(parsed.recentCalls) ? parsed.recentCalls.slice(0, 50) : [],
  };
}

export function getSpendBudgetStatus(storePath = DEFAULT_SPEND_BUDGET_PATH, nowMs = Date.now()): SpendBudgetStatus {
  const store = readSpendBudgetStore(storePath, nowMs);
  const dailyRemainingUsd = Math.max(0, Number((store.dailyCapUsd - store.dailySpentUsd).toFixed(6)));
  const dailyUtilizationPct =
    store.dailyCapUsd > 0
      ? Math.min(100, Number(((store.dailySpentUsd / store.dailyCapUsd) * 100).toFixed(1)))
      : 100;
  return {
    date: store.date,
    dailyCapUsd: store.dailyCapUsd,
    perRunCapUsd: store.perRunCapUsd,
    dailySpentUsd: Number(store.dailySpentUsd.toFixed(6)),
    dailyRemainingUsd,
    dailyUtilizationPct,
    callCount: store.callCount,
    updatedAt: store.updatedAt,
    capReached: store.dailySpentUsd >= store.dailyCapUsd,
  };
}

export function updateSpendBudgetCaps(
  caps: { dailyCapUsd?: number; perRunCapUsd?: number },
  storePath = DEFAULT_SPEND_BUDGET_PATH,
  nowMs = Date.now(),
): SpendBudgetStatus {
  const store = readSpendBudgetStore(storePath, nowMs);
  if (typeof caps.dailyCapUsd === 'number' && Number.isFinite(caps.dailyCapUsd) && caps.dailyCapUsd > 0) {
    store.dailyCapUsd = Number(caps.dailyCapUsd.toFixed(4));
  }
  if (typeof caps.perRunCapUsd === 'number' && Number.isFinite(caps.perRunCapUsd) && caps.perRunCapUsd > 0) {
    store.perRunCapUsd = Number(caps.perRunCapUsd.toFixed(4));
  }
  store.updatedAt = new Date(nowMs).toISOString();
  writeJsonAtomic(storePath, store);
  return getSpendBudgetStatus(storePath, nowMs);
}

export function checkSpendBudget(params?: {
  runSpendUsd?: number;
  estimatedCostUsd?: number;
  runId?: string;
  sessionKey?: string;
  model?: string;
  storePath?: string;
  logPath?: string;
  writeLog?: boolean;
  nowMs?: number;
}): SpendBudgetStatus {
  const storePath = params?.storePath || DEFAULT_SPEND_BUDGET_PATH;
  const nowMs = params?.nowMs ?? Date.now();
  const status = getSpendBudgetStatus(storePath, nowMs);
  const runSpend = Math.max(0, Number(params?.runSpendUsd || 0));
  const est = Math.max(0, Number(params?.estimatedCostUsd || 0));

  if (status.dailySpentUsd + est >= status.dailyCapUsd) {
    if (params?.writeLog !== false) {
      appendFaultTelemetry(
        'budget_cap_exceeded',
        {
          scope: 'daily',
          dailySpentUsd: status.dailySpentUsd,
          dailyCapUsd: status.dailyCapUsd,
          runId: params?.runId || 'unknown',
          sessionKey: params?.sessionKey || 'unknown',
          model: params?.model || 'unknown',
        },
        params?.logPath || THEIA_DEV_LOG_PATH,
      );
    }
    throw new BudgetCapExceededError({
      scope: 'daily',
      spentUsd: status.dailySpentUsd + est,
      capUsd: status.dailyCapUsd,
    });
  }

  if (runSpend + est >= status.perRunCapUsd) {
    if (params?.writeLog !== false) {
      appendFaultTelemetry(
        'budget_cap_exceeded',
        {
          scope: 'per_run',
          runSpendUsd: runSpend + est,
          perRunCapUsd: status.perRunCapUsd,
          runId: params?.runId || 'unknown',
          sessionKey: params?.sessionKey || 'unknown',
          model: params?.model || 'unknown',
        },
        params?.logPath || THEIA_DEV_LOG_PATH,
      );
    }
    throw new BudgetCapExceededError({
      scope: 'per_run',
      spentUsd: runSpend + est,
      capUsd: status.perRunCapUsd,
    });
  }

  return status;
}

export function recordSpendUsd(params: {
  amountUsd: number;
  model: string;
  runId?: string;
  sessionKey?: string;
  storePath?: string;
  nowMs?: number;
}): SpendBudgetStatus {
  const storePath = params.storePath || DEFAULT_SPEND_BUDGET_PATH;
  const nowMs = params.nowMs ?? Date.now();
  const store = readSpendBudgetStore(storePath, nowMs);
  const safeAmount =
    typeof params.amountUsd === 'number' && Number.isFinite(params.amountUsd) && params.amountUsd > 0
      ? Number(params.amountUsd.toFixed(6))
      : 0;

  store.dailySpentUsd = Number((store.dailySpentUsd + safeAmount).toFixed(6));
  store.callCount += 1;
  store.updatedAt = new Date(nowMs).toISOString();
  store.recentCalls.unshift({
    timestamp: store.updatedAt,
    model: params.model,
    amountUsd: safeAmount,
    ...(params.runId ? { runId: params.runId } : {}),
    ...(params.sessionKey ? { sessionKey: params.sessionKey } : {}),
  });
  if (store.recentCalls.length > 50) {
    store.recentCalls = store.recentCalls.slice(0, 50);
  }
  writeJsonAtomic(storePath, store);
  return getSpendBudgetStatus(storePath, nowMs);
}

// ── 2. Harness-Owned step_id Idempotency + Dead-Letter Queue (DLQ) ───

export type DlqItemStatus = 'dead_letter' | 'retrying' | 'dismissed';

export const MAX_WORKER_SPEC_CHARS = 12_000;
export const NO_DELIVERABLE_EVENT_LIMIT = 12;

export function oversizedSpecMessage(spec: string): string | null {
  const text = String(spec ?? '');
  if (text.length <= MAX_WORKER_SPEC_CHARS) return null;
  return (
    `SPEC_TOO_LARGE: This spec is ${text.length} characters, over the ${MAX_WORKER_SPEC_CHARS} character limit. ` +
    `Split it into smaller cards, each under ${MAX_WORKER_SPEC_CHARS} characters, and submit those instead. ` +
    'This card was not started.'
  );
}

export interface DlqEvent {
  at: string;
  kind: string;
  text: string;
}

export class NoDeliverableError extends Error {
  readonly code = 'NO_DELIVERABLE';
  readonly events: DlqEvent[];

  constructor(events: DlqEvent[]) {
    super(JSON.stringify({
      status: 'bail_out',
      bail_out: true,
      code: 'NO_DELIVERABLE',
      blocked_step: 'worker_deliverable',
      reason: 'The worker finished without a deliverable.',
    }));
    this.name = 'NoDeliverableError';
    this.events = events.slice(-NO_DELIVERABLE_EVENT_LIMIT);
  }
}

export interface DeadLetterItem {
  id: string;
  stepId: string;
  workerLabel: string;
  sessionKey?: string;
  runId?: string;
  error: string;
  code?: string;
  events?: DlqEvent[];
  attempts: number;
  status: DlqItemStatus;
  createdAt: string;
  updatedAt: string;
  payload?: Record<string, unknown>;
  dismissNote?: string;
}

export interface IdempotentStepRecord {
  stepId: string;
  completedAt: string;
  outcome: unknown;
}

interface DlqStoreFile {
  version: 1;
  updatedAt: string;
  items: DeadLetterItem[];
  completedSteps: Record<string, IdempotentStepRecord>;
}

function readDlqStore(storePath = DEFAULT_DLQ_PATH): DlqStoreFile {
  try {
    if (fs.existsSync(storePath)) {
      const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8')) as Partial<DlqStoreFile>;
      return {
        version: 1,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
        items: Array.isArray(parsed.items) ? parsed.items : [],
        completedSteps:
          parsed.completedSteps && typeof parsed.completedSteps === 'object'
            ? parsed.completedSteps
            : {},
      };
    }
  } catch {
    // start fresh on missing/corrupt
  }
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    items: [],
    completedSteps: {},
  };
}

function writeDlqStore(store: DlqStoreFile, storePath = DEFAULT_DLQ_PATH): void {
  store.updatedAt = new Date().toISOString();
  if (store.items.length > 200) {
    store.items = store.items.slice(0, 200);
  }
  const stepKeys = Object.keys(store.completedSteps);
  if (stepKeys.length > 500) {
    const sorted = stepKeys.sort((a, b) =>
      String(store.completedSteps[a]?.completedAt || '').localeCompare(
        String(store.completedSteps[b]?.completedAt || ''),
      ),
    );
    for (const oldKey of sorted.slice(0, stepKeys.length - 500)) {
      delete store.completedSteps[oldKey];
    }
  }
  writeJsonAtomic(storePath, store);
}

export function getIdempotentStepOutcome<T = unknown>(
  stepId: string,
  storePath = DEFAULT_DLQ_PATH,
): { hit: true; outcome: T; completedAt: string } | { hit: false } {
  const key = String(stepId || '').trim();
  if (!key) return { hit: false };
  const store = readDlqStore(storePath);
  const rec = store.completedSteps[key];
  if (!rec) return { hit: false };
  return {
    hit: true,
    outcome: rec.outcome as T,
    completedAt: rec.completedAt,
  };
}

export function saveIdempotentStepOutcome(
  stepId: string,
  outcome: unknown,
  storePath = DEFAULT_DLQ_PATH,
): void {
  const key = String(stepId || '').trim();
  if (!key) return;
  const store = readDlqStore(storePath);
  store.completedSteps[key] = {
    stepId: key,
    completedAt: new Date().toISOString(),
    outcome,
  };
  writeDlqStore(store, storePath);
}

export async function executeIdempotentStep<T>(
  stepId: string,
  fn: () => Promise<T>,
  opts?: { storePath?: string },
): Promise<{ deduplicated: boolean; outcome: T }> {
  const storePath = opts?.storePath || DEFAULT_DLQ_PATH;
  const existing = getIdempotentStepOutcome<T>(stepId, storePath);
  if (existing.hit) {
    return { deduplicated: true, outcome: existing.outcome };
  }
  const outcome = await fn();
  saveIdempotentStepOutcome(stepId, outcome, storePath);
  return { deduplicated: false, outcome };
}

export function recordDeadLetter(
  params: {
    stepId?: string;
    workerLabel: string;
    sessionKey?: string;
    runId?: string;
    error: string;
    code?: string;
    events?: DlqEvent[];
    attempts?: number;
    payload?: Record<string, unknown>;
  },
  storePath = DEFAULT_DLQ_PATH,
  logPath = THEIA_DEV_LOG_PATH,
  writeLog = true,
): DeadLetterItem {
  const store = readDlqStore(storePath);
  const nowIso = new Date().toISOString();
  const stepId =
    (params.stepId || '').trim() ||
    `step-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;

  const existing = store.items.find((i) => i.stepId === stepId && i.status === 'dead_letter');
  if (existing) {
    existing.attempts += 1;
    existing.error = String(params.error || 'Unknown error').slice(0, 2000);
    if (params.code) existing.code = params.code;
    if (params.events && params.events.length > 0) {
      existing.events = params.events.slice(-NO_DELIVERABLE_EVENT_LIMIT);
    }
    existing.updatedAt = nowIso;
    writeDlqStore(store, storePath);
    return existing;
  }

  const item: DeadLetterItem = {
    id: `dlq-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
    stepId,
    workerLabel: String(params.workerLabel || 'worker').slice(0, 140),
    ...(params.sessionKey ? { sessionKey: params.sessionKey } : {}),
    ...(params.runId ? { runId: params.runId } : {}),
    error: String(params.error || 'Unknown worker failure').slice(0, 2000),
    ...(params.code ? { code: params.code } : {}),
    ...(params.events && params.events.length > 0
      ? { events: params.events.slice(-NO_DELIVERABLE_EVENT_LIMIT) }
      : {}),
    attempts: Math.max(1, params.attempts ?? 1),
    status: 'dead_letter',
    createdAt: nowIso,
    updatedAt: nowIso,
    ...(params.payload ? { payload: params.payload } : {}),
  };

  store.items.unshift(item);
  writeDlqStore(store, storePath);

  if (writeLog) {
    appendFaultTelemetry(
      'dlq_recorded',
      {
        dlqId: item.id,
        stepId: item.stepId,
        workerLabel: item.workerLabel,
        runId: item.runId || 'unknown',
        error: item.error.slice(0, 240),
      },
      logPath,
    );
  }

  return item;
}

export function listDeadLetters(storePath = DEFAULT_DLQ_PATH): {
  activeCount: number;
  totalCount: number;
  items: DeadLetterItem[];
} {
  const store = readDlqStore(storePath);
  const activeCount = store.items.filter((i) => i.status === 'dead_letter').length;
  return {
    activeCount,
    totalCount: store.items.length,
    items: store.items,
  };
}

export function getDeadLetterCount(storePath = DEFAULT_DLQ_PATH): number {
  const store = readDlqStore(storePath);
  return store.items.filter((i) => i.status === 'dead_letter').length;
}

export function dismissDeadLetter(
  id: string,
  note?: string,
  storePath = DEFAULT_DLQ_PATH,
): { ok: true; item: DeadLetterItem; activeCount: number } | { ok: false; error: string } {
  const store = readDlqStore(storePath);
  const item = store.items.find((i) => i.id === id);
  if (!item) {
    return { ok: false, error: `DLQ item not found: ${id}` };
  }
  item.status = 'dismissed';
  item.updatedAt = new Date().toISOString();
  if (note && note.trim()) {
    item.dismissNote = note.trim().slice(0, 240);
  }
  writeDlqStore(store, storePath);
  const activeCount = store.items.filter((i) => i.status === 'dead_letter').length;
  return { ok: true, item, activeCount };
}

export function markDeadLetterRetrying(
  id: string,
  storePath = DEFAULT_DLQ_PATH,
): { ok: true; item: DeadLetterItem; activeCount: number } | { ok: false; error: string } {
  const store = readDlqStore(storePath);
  const item = store.items.find((i) => i.id === id);
  if (!item) {
    return { ok: false, error: `DLQ item not found: ${id}` };
  }
  item.status = 'retrying';
  item.attempts += 1;
  item.updatedAt = new Date().toISOString();
  writeDlqStore(store, storePath);
  const activeCount = store.items.filter((i) => i.status === 'dead_letter').length;
  return { ok: true, item, activeCount };
}

// ── 3. Non-Blocking ntfy Mobile Push Notifications ───────────────────

export interface NtfySendParams {
  title: string;
  message: string;
  priority?: 'min' | 'low' | 'default' | 'high' | 'urgent';
  tags?: string[];
  ntfyUrl?: string;
  timeoutMs?: number;
}

export interface NtfySendResult {
  ok: boolean;
  sent: boolean;
  skipped?: boolean;
  reason?: string;
  statusCode?: number;
  error?: string;
}

export function getNtfyUrl(override?: string): string {
  const raw = (override !== undefined ? override : process.env.ALETHEIA_NTFY_URL || '').trim();
  return raw;
}

export function isNtfyConfigured(override?: string): boolean {
  const url = getNtfyUrl(override);
  return /^https?:\/\/.+/i.test(url);
}

export async function sendNtfyNotification(params: NtfySendParams): Promise<NtfySendResult> {
  const targetUrl = getNtfyUrl(params.ntfyUrl);
  if (!isNtfyConfigured(targetUrl)) {
    return {
      ok: true,
      sent: false,
      skipped: true,
      reason: 'ALETHEIA_NTFY_URL is not configured',
    };
  }

  const timeoutMs = Math.max(500, Math.min(10_000, params.timeoutMs ?? 4_000));
  try {
    const headers: Record<string, string> = {
      'Content-Type': 'text/plain; charset=utf-8',
      Title: String(params.title || 'Aletheia Notification').replace(/[\r\n]+/g, ' ').slice(0, 120),
      Priority: params.priority || 'default',
    };
    if (Array.isArray(params.tags) && params.tags.length > 0) {
      headers.Tags = params.tags.join(',');
    }

    const res = await fetch(targetUrl, {
      method: 'POST',
      headers,
      body: String(params.message || '').slice(0, 2000),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
      return {
        ok: false,
        sent: false,
        statusCode: res.status,
        error: `ntfy returned HTTP ${res.status}`,
      };
    }

    return {
      ok: true,
      sent: true,
      statusCode: res.status,
    };
  } catch (err) {
    return {
      ok: false,
      sent: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function fireStopBriefingNtfy(briefing: {
  id: string;
  envelope: {
    runId: string;
    taskTitle: string;
    status: string;
    decisions?: Array<{ code?: string; prompt?: string }>;
  };
}): void {
  if (!isNtfyConfigured()) return;
  const decisions = Array.isArray(briefing.envelope.decisions) ? briefing.envelope.decisions : [];
  const decisionSummary =
    decisions.length > 0
      ? decisions
          .slice(0, 3)
          .map((d) => `${d.code || 'D'}: ${String(d.prompt || '').slice(0, 100)}`)
          .join(' | ')
      : 'Ready for founder review and Gate A decision.';

  void sendNtfyNotification({
    title: `Stop-Briefing: ${briefing.envelope.taskTitle}`,
    message: `Run: ${briefing.envelope.runId} (${briefing.envelope.status})\nBriefing: ${briefing.id}\n${decisionSummary}`,
    priority: 'high',
    tags: ['bell', 'aletheia'],
  }).catch(() => {});
}
