/**
 * Dreaming Specialist Hygiene (F35 / R8 / R14)
 *
 * Autonomous 12-hour maintenance pass over `origin: 'dynamic'` specialists:
 * - Never touches `origin: 'core'` specialists.
 * - Hard-skips any specialist referenced by an active Kanban task (`todo`/`in-progress`/`review`).
 * - Requires `ageHours >= 24` before any retirement/consolidation eligibility.
 * - Uses `typesafe/jev-1.14` (`jevAuditDynamicSpecialist`) to classify `keep` | `improve` | `consolidate` | `retire`.
 * - Persists mandatory structured `why` + evidence receipts to `specialist-hygiene-log.jsonl`
 *   and `_archive/<id>.reason.json` (100% reversible).
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  archiveDynamicSpecialist,
  loadSpecialistTemplates,
  readSpecialistTelemetry,
  type LoadedSpecialistTemplate,
} from './aletheia-specialists.js';
import { jevAuditDynamicSpecialist, type JevCallOptions, type JevSpecialistHygieneVerdict } from './aletheia-jev.js';
import { KanbanStore } from './kanban-store.js';

export const DEFAULT_HYGIENE_LOG_PATH = '/srv/aletheia/data/specialist-hygiene-log.jsonl';
const MIN_RETIRE_AGE_HOURS = 24;
const UNUSED_RETIRE_DAYS = 7;

export interface SpecialistHygieneActionEntry {
  ts: string;
  specialistId: string;
  action: JevSpecialistHygieneVerdict | 'skipped_active' | 'skipped_young';
  executed: boolean;
  why: string;
  evidence: {
    ageHours: number;
    usageCount: number;
    passCount: number;
    failCount: number;
    passRate: number | null;
    jevConfidence?: number;
    jevBand?: string;
    jevReason?: string;
    jevModel?: string;
    archivedPath?: string;
    reasonPath?: string;
  };
}

export interface DreamSpecialistHygieneReport {
  ok: true;
  ranAt: string;
  dynamicScanned: number;
  archivedCount: number;
  improveCount: number;
  keptCount: number;
  skippedCount: number;
  actions: SpecialistHygieneActionEntry[];
}

function appendHygieneLog(entry: SpecialistHygieneActionEntry, logPathOverride?: string): void {
  const logPath = logPathOverride?.trim() || process.env.ALETHEIA_HYGIENE_LOG_PATH?.trim() || DEFAULT_HYGIENE_LOG_PATH;
  try {
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.appendFileSync(logPath, `${JSON.stringify(entry)}\n`, 'utf8');
  } catch {
    // non-fatal
  }
}

async function getActiveSpecialistIdsFromKanban(store?: KanbanStore): Promise<Set<string>> {
  const active = new Set<string>();
  try {
    const s = store ?? new KanbanStore();
    const listed = await s.listTasks({ limit: 120 });
    const tasks = Array.isArray(listed) ? listed : listed.items || [];
    for (const t of tasks) {
      if (t.status === 'todo' || t.status === 'in-progress' || t.status === 'review') {
        for (const lbl of t.labels || []) {
          active.add(lbl);
        }
      }
    }
  } catch {
    // ignore if kanban store unavailable in isolated tests
  }
  return active;
}

export async function runDreamSpecialistHygiene(opts?: {
  specialistsDir?: string;
  policyFilePath?: string;
  telemetryPath?: string;
  logPath?: string;
  activeSpecialistIds?: Set<string>;
  nowMs?: number;
  jevOpts?: JevCallOptions;
  onNotify?: (summary: { title: string; body: string }) => void;
}): Promise<DreamSpecialistHygieneReport> {
  const nowMs = opts?.nowMs ?? Date.now();
  const ranAt = new Date(nowMs).toISOString();
  const loaded = loadSpecialistTemplates(opts?.specialistsDir);
  const telemetry = readSpecialistTelemetry(opts?.telemetryPath);
  const activeIds = opts?.activeSpecialistIds ?? (await getActiveSpecialistIdsFromKanban());

  const dynamicSpecs: LoadedSpecialistTemplate[] = loaded.templates.filter(
    (t) => t.enabled && (t.origin ?? 'core') === 'dynamic',
  );
  const actions: SpecialistHygieneActionEntry[] = [];
  let archivedCount = 0;
  let improveCount = 0;
  let keptCount = 0;
  let skippedCount = 0;

  for (const spec of dynamicSpecs) {
    const rec = telemetry[spec.id];
    const createdMs = Date.parse(spec.created_at || rec?.createdAt || ranAt);
    const ageHours = Number.isFinite(createdMs) ? Math.max(0, (nowMs - createdMs) / 3_600_000) : 0;
    const usageCount = rec?.usageCount ?? 0;
    const passCount = rec?.passCount ?? 0;
    const failCount = rec?.failCount ?? 0;
    const totalOutcomes = passCount + failCount;
    const passRate = totalOutcomes > 0 ? Number((passCount / totalOutcomes).toFixed(3)) : null;

    if (activeIds.has(spec.id)) {
      skippedCount += 1;
      const entry: SpecialistHygieneActionEntry = {
        ts: ranAt,
        specialistId: spec.id,
        action: 'skipped_active',
        executed: false,
        why: `Skipped "${spec.id}" because it is referenced by an active pod task (R8 active-pod protection).`,
        evidence: { ageHours: Number(ageHours.toFixed(1)), usageCount, passCount, failCount, passRate },
      };
      actions.push(entry);
      appendHygieneLog(entry, opts?.logPath);
      continue;
    }

    if (ageHours < MIN_RETIRE_AGE_HOURS) {
      skippedCount += 1;
      const entry: SpecialistHygieneActionEntry = {
        ts: ranAt,
        specialistId: spec.id,
        action: 'skipped_young',
        executed: false,
        why: `Skipped "${spec.id}" because age is ${ageHours.toFixed(1)}h (< ${MIN_RETIRE_AGE_HOURS}h grace window before Dreaming evaluation).`,
        evidence: { ageHours: Number(ageHours.toFixed(1)), usageCount, passCount, failCount, passRate },
      };
      actions.push(entry);
      appendHygieneLog(entry, opts?.logPath);
      continue;
    }

    const peers = loaded.templates
      .filter((p) => p.enabled && p.id !== spec.id)
      .map((p) => ({ id: p.id, mode: p.mode, role: p.role }));

    const verdict = await jevAuditDynamicSpecialist(
      {
        specialist: {
          id: spec.id,
          mode: spec.mode,
          role: spec.role,
          skills: spec.skills,
          justification: spec.justification,
        },
        ageHours,
        usageCount,
        passCount,
        failCount,
        peers,
      },
      opts?.jevOpts,
    );

    const staleUnused = usageCount === 0 && ageHours >= UNUSED_RETIRE_DAYS * 24;
    const shouldAutoArchive =
      ((verdict.value === 'retire' || verdict.value === 'consolidate') &&
        verdict.band === 'auto' &&
        !verdict.fallback) ||
      staleUnused;

    if (shouldAutoArchive) {
      const archiveAction: 'retire' | 'consolidate' = verdict.value === 'consolidate' ? 'consolidate' : 'retire';
      const why = staleUnused
        ? `Archived unused dynamic specialist "${spec.id}" after ${Math.round(ageHours / 24)} days with 0 pod dispatches (${verdict.reason}).`
        : `JEV 1.14 (${Math.round(verdict.confidence * 100)}% ${verdict.band}) recommended ${archiveAction} for "${spec.id}": ${verdict.reason}. Metrics: uses=${usageCount}, pass=${passCount}, fail=${failCount}.`;

      const evidence = {
        ageHours: Number(ageHours.toFixed(1)),
        usageCount,
        passCount,
        failCount,
        passRate,
        jevConfidence: verdict.confidence,
        jevBand: verdict.band,
        jevReason: verdict.reason,
        jevModel: verdict.model,
      };
      const arch = archiveDynamicSpecialist(
        spec.id,
        { action: archiveAction, why, evidence },
        { specialistsDir: opts?.specialistsDir, policyFilePath: opts?.policyFilePath },
      );
      if (arch.ok) archivedCount += 1;
      const entry: SpecialistHygieneActionEntry = {
        ts: ranAt,
        specialistId: spec.id,
        action: archiveAction,
        executed: arch.ok,
        why,
        evidence: {
          ...evidence,
          ...(arch.archivedPath ? { archivedPath: arch.archivedPath } : {}),
          ...(arch.reasonPath ? { reasonPath: arch.reasonPath } : {}),
        },
      };
      actions.push(entry);
      appendHygieneLog(entry, opts?.logPath);
    } else if (verdict.value === 'improve') {
      improveCount += 1;
      const why = `JEV 1.14 (${Math.round(verdict.confidence * 100)}% ${verdict.band}) flagged "${spec.id}" for rubric/policy tightening: ${verdict.reason}. Metrics: uses=${usageCount}, pass=${passCount}, fail=${failCount}.`;
      const entry: SpecialistHygieneActionEntry = {
        ts: ranAt,
        specialistId: spec.id,
        action: 'improve',
        executed: false,
        why,
        evidence: {
          ageHours: Number(ageHours.toFixed(1)),
          usageCount,
          passCount,
          failCount,
          passRate,
          jevConfidence: verdict.confidence,
          jevBand: verdict.band,
          jevReason: verdict.reason,
          jevModel: verdict.model,
        },
      };
      actions.push(entry);
      appendHygieneLog(entry, opts?.logPath);
    } else {
      keptCount += 1;
      const why = `Kept dynamic specialist "${spec.id}": ${verdict.reason}. Metrics: uses=${usageCount}, pass=${passCount}, fail=${failCount}.`;
      const entry: SpecialistHygieneActionEntry = {
        ts: ranAt,
        specialistId: spec.id,
        action: 'keep',
        executed: false,
        why,
        evidence: {
          ageHours: Number(ageHours.toFixed(1)),
          usageCount,
          passCount,
          failCount,
          passRate,
          jevConfidence: verdict.confidence,
          jevBand: verdict.band,
          jevReason: verdict.reason,
          jevModel: verdict.model,
        },
      };
      actions.push(entry);
      appendHygieneLog(entry, opts?.logPath);
    }
  }

  if (opts?.onNotify && (archivedCount > 0 || improveCount > 0)) {
    const summaryLines = actions
      .filter((a) => a.executed || a.action === 'improve')
      .map((a) => `- [${a.action.toUpperCase()}] ${a.specialistId}: ${a.why}`);
    opts.onNotify({
      title: `Dreaming Specialist Hygiene: ${archivedCount} archived, ${improveCount} improve`,
      body: summaryLines.join('\n').slice(0, 1200),
    });
  }

  return {
    ok: true,
    ranAt,
    dynamicScanned: dynamicSpecs.length,
    archivedCount,
    improveCount,
    keptCount,
    skippedCount,
    actions,
  };
}

let hygieneTimer: NodeJS.Timeout | null = null;

export function startSpecialistHygieneScheduler(
  intervalMs = 12 * 60 * 60 * 1000,
  onNotify?: (summary: { title: string; body: string }) => void,
): void {
  if (hygieneTimer) clearInterval(hygieneTimer);
  const clamped = Math.max(60_000, intervalMs);
  hygieneTimer = setInterval(() => {
    void runDreamSpecialistHygiene({ onNotify }).catch((err) => {
      console.warn('[dream-specialist-hygiene] Sweep error:', err instanceof Error ? err.message : String(err));
    });
  }, clamped);
  hygieneTimer.unref?.();
}
