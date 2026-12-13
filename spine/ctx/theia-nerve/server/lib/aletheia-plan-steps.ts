/**
 * Per-Session Live Checklist Persistence & Broadcast (Antigravity Parity).
 *
 * Stores structured agent checklists (`pending | in_progress | done | failed | skipped`)
 * atomically in `plan-steps.json` and pushes live SSE updates via `aletheia.plan_steps`
 * and `aletheia-notifications` so Mobile and Desktop chat stay synchronized.
 *
 * @module
 */

import fs from 'node:fs';
import path from 'node:path';
import { broadcast } from '../routes/events.js';
import { recordNotification } from './aletheia-notifications.js';

export type PlanStepStatus = 'pending' | 'in_progress' | 'done' | 'failed' | 'skipped';

export interface PlanStepItem {
  title: string;
  status: PlanStepStatus;
}

export interface SessionPlanChecklist {
  sessionKey: string;
  steps: PlanStepItem[];
  updatedAt: number;
}

const VALID_STATUSES = new Set<PlanStepStatus>([
  'pending',
  'in_progress',
  'done',
  'failed',
  'skipped',
]);

function resolvePlanStepsPath(overridePath?: string): string {
  if (overridePath) return overridePath;
  const dataDir = process.env.ALETHEIA_NERVE_DATA_DIR?.trim() || '/srv/aletheia/data/nerve';
  return path.join(dataDir, 'plan-steps.json');
}

function readAllChecklists(storePath?: string): Record<string, SessionPlanChecklist> {
  const file = resolvePlanStepsPath(storePath);
  try {
    if (!fs.existsSync(file)) return {};
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as {
      sessions?: Record<string, SessionPlanChecklist>;
    };
    return parsed?.sessions && typeof parsed.sessions === 'object' ? parsed.sessions : {};
  } catch {
    return {};
  }
}

function writeAllChecklists(sessions: Record<string, SessionPlanChecklist>, storePath?: string): void {
  const file = resolvePlanStepsPath(storePath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, sessions }, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

export function normalizePlanSteps(rawSteps: ReadonlyArray<{ title?: unknown; status?: unknown }>): PlanStepItem[] {
  const cleaned: PlanStepItem[] = [];
  for (const item of rawSteps.slice(0, 12)) {
    const title = String(item?.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 140);
    if (!title) continue;
    const rawStatus = String(item?.status ?? 'pending').trim().toLowerCase() as PlanStepStatus;
    const status: PlanStepStatus = VALID_STATUSES.has(rawStatus) ? rawStatus : 'pending';
    cleaned.push({ title, status });
  }
  return cleaned;
}

export function getPlanSteps(sessionKey: string, storePath?: string): SessionPlanChecklist | null {
  const key = String(sessionKey || 'agent:main:main').trim() || 'agent:main:main';
  const all = readAllChecklists(storePath);
  return all[key] ?? null;
}

export function setPlanSteps(
  sessionKey: string,
  rawSteps: ReadonlyArray<{ title?: unknown; status?: unknown }>,
  storePath?: string,
): SessionPlanChecklist {
  const key = String(sessionKey || 'agent:main:main').trim() || 'agent:main:main';
  const steps = normalizePlanSteps(rawSteps);
  const all = readAllChecklists(storePath);

  const record: SessionPlanChecklist = {
    sessionKey: key,
    steps,
    updatedAt: Date.now(),
  };

  if (steps.length === 0) {
    delete all[key];
  } else {
    all[key] = record;
  }
  writeAllChecklists(all, storePath);

  if (!storePath) {
    try {
      broadcast('aletheia.plan_steps', record);
      const done = steps.filter((s) => s.status === 'done').length;
      const active = steps.find((s) => s.status === 'in_progress');
      recordNotification({
        kind: 'thread_updated',
        severity: 'info',
        title: `Checklist (${done}/${steps.length})`,
        body: active ? active.title : `${done} of ${steps.length} steps complete`,
        taskId: key,
        agent: 'THEIA',
      });
    } catch {
      // Non-fatal if SSE clients or store unavailable
    }
  }

  return record;
}

export function clearPlanSteps(sessionKey: string, storePath?: string): boolean {
  const key = String(sessionKey || 'agent:main:main').trim() || 'agent:main:main';
  const all = readAllChecklists(storePath);
  if (!(key in all)) return false;
  delete all[key];
  writeAllChecklists(all, storePath);
  if (!storePath) {
    try {
      broadcast('aletheia.plan_steps', { sessionKey: key, steps: [], updatedAt: Date.now() });
    } catch {
      // non-fatal
    }
  }
  return true;
}
