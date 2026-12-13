import { randomBytes } from 'crypto';
import os from 'os';
import type { InstalledApp } from '@/app/lib/appMatch';
import {
  CAPABILITIES,
  type Capability,
  type ErrorCategory,
  type RunOutcome,
  type SkillDefinition,
  type SkillParams,
  type SkillRunRecord,
  type SkillTaskResult,
  type SkillVerification,
} from '@/app/lib/skillsEngine/types';
import { StepError, noteDisplayBefore, runStep, verify, verifyOnly, type ExecContext } from './actions';
import { PLATFORM, allSkills, rankSkills } from './registry';
import { engineState, markRecovered, recordRun, saveState, toUpload } from './runs';
import { skillsCloud } from './cloud';
import { createFlusher, fireAndForget } from './uploadQueue';
import { APP_START_WAIT_MS, LAUNCH_TASK_BUDGET_MS, stillOpenDetail } from './appWaits';
import { STEP_RETRY_WAIT_MS, retryableStep, thrownTaskResult, withOneRetry } from './persistence';

const MAX_METHODS = 3;
const TASK_BUDGET_MS = 30_000;
const OS_VERSION = os.release().split('.').slice(0, 2).join('.');

export const newTaskId = () => `sk_${randomBytes(12).toString('base64url')}`;
const TASK_ID = /^[A-Za-z0-9_-]{8,64}$/;

// ── Parameters ───────────────────────────────────────────────────────────────

const CONTROL = /[\u0000-\u001f\u007f]/;

function cleanParams(capability: Capability, raw: Record<string, unknown>): SkillParams | string {
  const params: SkillParams = {};
  const text = (v: unknown, max: number) =>
    typeof v === 'string' && v.trim() && v.length <= max && !CONTROL.test(v) ? v.trim() : null;

  for (const key of ['app', 'second_app'] as const) {
    if (raw[key] === undefined || raw[key] === '') continue;
    const v = text(raw[key], 80);
    if (!v) return `"${key}" must be an app name.`;
    params[key] = v;
  }
  if (raw.url !== undefined && raw.url !== '') {
    let v = text(raw.url, 2000);
    if (!v) return 'url must be a web address.';
    if (!/^[a-z][a-z0-9+.-]*:/i.test(v)) v = `https://${v}`;
    try {
      const u = new URL(v);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'Only http and https addresses can be opened.';
      if (!u.hostname.includes('.') && u.hostname !== 'localhost') return `"${raw.url}" is not a web address.`;
      params.url = u.toString();
    } catch {
      return `"${raw.url}" is not a web address.`;
    }
  }
  if (raw.query !== undefined && raw.query !== '') {
    const v = text(raw.query, 120)?.replace(/[*?[\]"'`$\\/]/g, '').trim();
    if (!v || v.length < 2) return 'query must be part of a file name.';
    params.query = v;
  }
  if (raw.level !== undefined && raw.level !== '') {
    const n = typeof raw.level === 'number' ? raw.level : Number(String(raw.level).replace('%', ''));
    if (!Number.isFinite(n)) return 'level must be a number from 0 to 100.';
    params.level = Math.max(0, Math.min(100, Math.round(n)));
  }
  if (raw.display !== undefined && raw.display !== '') {
    const v = String(raw.display).toLowerCase().trim();
    const named: Record<string, string> = { other: 'next', second: '2', main: 'primary', first: '1' };
    const d = named[v] ?? v;
    if (!/^(next|primary|[1-6])$/.test(d)) return 'display must be next, primary or a number.';
    params.display = d;
  }

  const required: Record<Capability, (keyof SkillParams)[]> = {
    launch_app: ['app'],
    close_app: ['app'],
    focus_app: ['app'],
    arrange_windows: ['app', 'second_app'],
    switch_monitor: ['app'],
    open_url: ['url'],
    locate_file: ['query'],
    set_volume: ['level'],
  };
  const missing = required[capability].filter((k) => params[k] === undefined);
  if (missing.length) return `Missing ${missing.join(' and ')}.`;
  return params;
}

// ── Execution ────────────────────────────────────────────────────────────────

export interface SkillRequest {
  capability: Capability;
  params: Record<string, unknown>;
  taskId?: string;
  signal?: AbortSignal;
}

function baseRecord(taskId: string, capability: Capability) {
  return { taskId, capability, platform: PLATFORM, osVersion: OS_VERSION };
}

async function runSkill(
  skill: SkillDefinition,
  ctx: ExecContext,
): Promise<{ outcome: RunOutcome; detail: string; errorCategory?: ErrorCategory; needsUser?: boolean; nothingFound?: boolean; noChange?: 'already_open' | 'not_open' }> {
  try {
    for (const step of skill.steps) {
      if (step.tool === 'resolve_app' && ctx.apps.has(step.param)) continue;
      if (step.tool === 'move_to_display' && (ctx.params.display ?? 'next') === 'next') await noteDisplayBefore(ctx, step.param);
      // A step that ran out of time or was refused is tried once more (A60).
      await withOneRetry(
        () => runStep(step, ctx),
        (err) => err instanceof StepError && !ctx.signal.aborted && retryableStep(step.tool, err.category),
        () => new Promise<void>((r) => setTimeout(r, STEP_RETRY_WAIT_MS)),
      );
    }
    const verdict = await verify(skill.verification, ctx);
    if (verdict.needsUser && 'param' in skill.verification) {
      // Put the waiting app in front so its question can be seen and answered.
      const param = skill.verification.param;
      try {
        await runStep({ tool: 'activate_app', param }, ctx);
        const app = ctx.apps.get(param);
        if (app) return { ...verdict, detail: stillOpenDetail(app.name, true) };
      } catch {
        // It stays where it is; the message does not claim otherwise.
      }
      return verdict;
    }
    return verdict.outcome === 'failure' ? { ...verdict, errorCategory: 'verify_failed' } : verdict;
  } catch (err) {
    if (err instanceof StepError) return { outcome: 'failure', detail: err.message, errorCategory: err.category };
    if (ctx.signal.aborted) return { outcome: 'failure', detail: 'Ran out of time.', errorCategory: 'timeout' };
    return { outcome: 'failure', detail: err instanceof Error ? err.message : String(err), errorCategory: 'internal' };
  }
}

/**
 * Tries the best known procedures for a task, verifies each one's real result,
 * records every attempt, and says whether computer use should take over.
 */
export async function executeWithSkills(req: SkillRequest): Promise<SkillTaskResult> {
  const taskId = req.taskId && TASK_ID.test(req.taskId) ? req.taskId : newTaskId();
  const { capability } = req;
  const base = { taskId, capability, tried: [] as SkillTaskResult['tried'] };

  if (!(CAPABILITIES as readonly string[]).includes(capability)) {
    return { ...base, status: 'failed', message: `Unknown capability ${capability}.`, fallback: true, errorCategory: 'invalid_input' };
  }
  const params = cleanParams(capability, req.params ?? {});
  if (typeof params === 'string') {
    return { ...base, status: 'failed', message: params, fallback: false, errorCategory: 'invalid_input' };
  }

  const budget = new AbortController();
  const timer = setTimeout(() => budget.abort(), // arrange_windows may have to start an app first (A41), so it gets the launch allowance too.
    capability === 'launch_app' || capability === 'arrange_windows' ? LAUNCH_TASK_BUDGET_MS : TASK_BUDGET_MS);
  const onAbort = () => budget.abort();
  req.signal?.addEventListener('abort', onAbort);

  const ctx: ExecContext = { params, apps: new Map<string, InstalledApp>(), signal: budget.signal, data: {} };

  try {
    // Resolve the app once up front: it decides which past runs are comparable,
    // and a name that matches nothing installed is not a job for computer use.
    if (params.app) {
      try {
        await runStep({ tool: 'resolve_app', param: 'app' }, ctx);
        if (params.second_app) await runStep({ tool: 'resolve_app', param: 'second_app' }, ctx);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const category = err instanceof StepError ? err.category : 'internal';
        return { ...base, status: 'failed', message, fallback: category !== 'not_found', errorCategory: category };
      }
    }
    const app = ctx.apps.get('app');
    const appIdentity = app?.name;

    const ranked = rankSkills(capability, appIdentity);
    const runnable = ranked.filter((r) => !r.skipReason).slice(0, MAX_METHODS);
    const avoid = ranked.filter((r) => r.skipReason).map((r) => `${r.skill.name} (${r.skipReason})`);

    if (!runnable.length) {
      return {
        ...base,
        status: 'no_skill',
        appName: appIdentity,
        message: ranked.length
          ? `Every known way to do this has failed here recently: ${avoid.join('; ')}.`
          : 'No skill covers this on this computer.',
        fallback: true,
        avoid,
      };
    }

    for (const candidate of runnable) {
      if (budget.signal.aborted) break;
      const started = Date.now();
      const result = await runSkill(candidate.skill, ctx);
      const record: SkillRunRecord = {
        ...baseRecord(taskId, capability),
        method: candidate.method,
        outcome: result.outcome,
        errorCategory: result.errorCategory,
        detail: result.detail.slice(0, 300),
        durationMs: Date.now() - started,
        appIdentity,
        ...(result.needsUser ? { needsUser: true } : {}),
        ...(result.nothingFound ? { nothingFound: true } : {}),
        ...(result.noChange ? { noChange: result.noChange } : {}),
        at: new Date().toISOString(),
      };
      recordRun(record);
      base.tried.push({ method: candidate.method, outcome: result.outcome, errorCategory: result.errorCategory, detail: result.detail });

      if (result.outcome !== 'failure') {
        if (!result.needsUser) markRecovered(taskId);
        scheduleUpload();
        return {
          ...base,
          status: result.needsUser ? 'needs_user' : result.outcome === 'success' ? 'success' : 'unverified',
          method: candidate.method,
          skillName: candidate.skill.name,
          appName: appIdentity,
          message: result.detail,
          ...(result.noChange ? { noChange: result.noChange } : {}),
          ...(ctx.data.files ? { data: { files: ctx.data.files, ...(result.nothingFound ? { nothing_found: true } : {}) } } : {}),
          fallback: false,
        };
      }
      if (result.errorCategory === 'cancelled') break;
      avoid.push(`${candidate.skill.name} (${result.detail})`);
    }

    scheduleUpload();
    const last = base.tried[base.tried.length - 1];
    // A file search that could not run is not handed to computer control (A40).
    const nothingToFind = capability === 'locate_file';
    return {
      ...base,
      status: 'failed',
      appName: appIdentity,
      message: last?.detail ?? 'The skills did not work.',
      fallback: !nothingToFind && last?.errorCategory !== 'cancelled',
      avoid,
      errorCategory: last?.errorCategory,
    };
  } finally {
    clearTimeout(timer);
    req.signal?.removeEventListener('abort', onAbort);
  }
}

// ── Background tasks (so a voice tool can answer within its timeout) ─────────

interface TaskEntry {
  promise: Promise<SkillTaskResult>;
  result?: SkillTaskResult;
  controller: AbortController;
  startedAt: number;
}

const tasks = new Map<string, TaskEntry>();

export function startSkillTask(req: SkillRequest): { taskId: string; entry: TaskEntry } {
  for (const [id, t] of tasks) if (Date.now() - t.startedAt > 10 * 60 * 1000) tasks.delete(id);
  const taskId = req.taskId && TASK_ID.test(req.taskId) ? req.taskId : newTaskId();
  const existing = tasks.get(taskId);
  if (existing) return { taskId, entry: existing };
  const controller = new AbortController();
  const entry: TaskEntry = {
    controller,
    startedAt: Date.now(),
    // If the engine itself throws, the task ends as failed instead of reading
    // as running until it is cleared ten minutes later (A60).
    promise: executeWithSkills({ ...req, taskId, signal: controller.signal }).catch(
      (err): SkillTaskResult => ({ ...thrownTaskResult(taskId, req.capability, err), capability: req.capability }),
    ),
  };
  entry.promise.then((r) => (entry.result = r));
  tasks.set(taskId, entry);
  return { taskId, entry };
}

export function getSkillTask(taskId: string): SkillTaskResult | 'running' | null {
  const t = tasks.get(taskId);
  if (!t) return null;
  return t.result ?? 'running';
}

export function cancelSkillTask(taskId: string): boolean {
  const t = tasks.get(taskId);
  if (!t || t.result) return false;
  t.controller.abort();
  return true;
}

// ── Outcomes that happened outside the engine (computer use) ─────────────────

const TRACE_KINDS = new Set(['click', 'double_click', 'drag', 'keypress', 'move', 'screenshot', 'scroll', 'type', 'wait']);

export function verificationFor(capability: Capability): SkillVerification | null {
  const skill = allSkills().find((s) => s.capability === capability && s.platforms.includes(PLATFORM));
  return skill?.verification ?? null;
}

/**
 * Records a computer-use result. When the capability is known, the claim is
 * checked the same way a skill's would be; otherwise it stays unverified. A
 * verified success after the skills failed becomes a candidate for a new skill.
 */
export async function recordComputerUse(input: {
  taskId: string;
  capability: Capability;
  params: Record<string, unknown>;
  claimedSuccess: boolean;
  durationMs: number;
  trace?: unknown;
  afterSkillFailure: boolean;
}): Promise<{ outcome: RunOutcome; detail: string }> {
  const params = cleanParams(input.capability, input.params);
  let verdict: { outcome: RunOutcome; detail: string } = input.claimedSuccess
    ? { outcome: 'unverified', detail: 'Computer use reported success.' }
    : { outcome: 'failure', detail: 'Computer use did not finish.' };

  let appIdentity: string | undefined;
  if (input.claimedSuccess && typeof params !== 'string') {
    const check = verificationFor(input.capability);
    if (check) {
      const controller = new AbortController();
      // Must outlast the longest check (waiting for an app to appear), or a
      // claim that is simply false would end as "unverified" instead of failed.
      const timer = setTimeout(() => controller.abort(), APP_START_WAIT_MS + 7_000);
      try {
        verdict = await verifyOnly(check, params, controller.signal);
      } catch {
        // Stays unverified.
      } finally {
        clearTimeout(timer);
      }
    }
  }
  if (typeof params !== 'string' && params.app) {
    try {
      const ctx: ExecContext = { params, apps: new Map(), signal: new AbortController().signal, data: {} };
      await runStep({ tool: 'resolve_app', param: 'app' }, ctx);
      appIdentity = ctx.apps.get('app')?.name;
    } catch {
      // Unknown app; record without it.
    }
  }

  const trace = Array.isArray(input.trace)
    ? input.trace.filter((k): k is string => typeof k === 'string' && TRACE_KINDS.has(k)).slice(0, 100)
    : undefined;

  recordRun({
    ...baseRecord(input.taskId, input.capability),
    method: 'computer_use',
    outcome: verdict.outcome,
    errorCategory: verdict.outcome === 'failure' ? 'verify_failed' : undefined,
    detail: verdict.detail,
    recovered: verdict.outcome === 'success' && input.afterSkillFailure,
    durationMs: Math.max(0, Math.round(input.durationMs)),
    appIdentity,
    trace: trace?.length ? trace : undefined,
    at: new Date().toISOString(),
  });
  if (verdict.outcome === 'success') markRecovered(input.taskId);
  scheduleUpload();
  return verdict;
}

// ── Sharing ──────────────────────────────────────────────────────────────────

let uploadTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleUpload() {
  if (uploadTimer || !engineState().shareRuns) return;
  // A short delay lets a later success mark earlier failures as recovered.
  uploadTimer = setTimeout(() => {
    uploadTimer = null;
    fireAndForget(flushUploads);
  }, 20_000);
}

const flusher = createFlusher<SkillRunRecord>({
  queue: () => engineState().pending,
  enabled: () => engineState().shareRuns,
  send: (batch) => {
    const installationId = engineState().installationId;
    return skillsCloud('/skills/runs', '/api/desktop/skills/runs', {
      runs: batch.map((r) => toUpload(r, installationId)),
    });
  },
  onSent: (remaining) => {
    saveState();
    if (remaining) scheduleUpload();
  },
});

export function flushUploads(): Promise<{ sent: number; error?: string }> {
  return flusher();
}
