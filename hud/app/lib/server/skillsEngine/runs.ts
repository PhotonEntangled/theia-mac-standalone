import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { brokenReason } from './persistence';
import {
  wilsonLowerBound,
  type Capability,
  type MethodStats,
  type SkillRunRecord,
} from '@/app/lib/skillsEngine/types';

/**
 * Every attempt is logged here on this machine, in full. What leaves the
 * machine is a much smaller record, and only when the user has turned on
 * sharing: no task text, file names, URLs or error output.
 */

const dataDir = () => process.env.JARVIS_DATA_DIR || process.cwd();
const runsFile = () => path.join(dataDir(), 'jarvis-skill-runs.jsonl');
const stateFile = () => path.join(dataDir(), 'jarvis-skills-engine.json');

const MAX_LOCAL_RUNS = 5000;

export interface EngineState {
  installationId: string;
  /** Opt-in: share anonymised outcomes with the registry. */
  shareRuns: boolean;
  /** Per-slug on/off; missing means on. */
  enabled: Record<string, boolean>;
  /** Not yet uploaded (only filled while sharing is on). */
  pending: SkillRunRecord[];
}

let state: EngineState | null = null;
let runs: SkillRunRecord[] | null = null;

export function engineState(): EngineState {
  if (state) return state;
  try {
    const parsed = JSON.parse(fs.readFileSync(stateFile(), 'utf8')) as Partial<EngineState>;
    state = {
      installationId: typeof parsed.installationId === 'string' ? parsed.installationId : randomUUID(),
      shareRuns: parsed.shareRuns === true,
      enabled: parsed.enabled && typeof parsed.enabled === 'object' ? parsed.enabled : {},
      pending: Array.isArray(parsed.pending) ? parsed.pending.slice(-500) : [],
    };
  } catch {
    state = { installationId: randomUUID(), shareRuns: false, enabled: {}, pending: [] };
  }
  saveState();
  return state;
}

export function saveState() {
  if (!state) return;
  try {
    fs.writeFileSync(stateFile(), JSON.stringify(state, null, 2), { mode: 0o600 });
  } catch (err) {
    console.warn('[skills] Could not save engine state:', err);
  }
}

export function localRuns(): SkillRunRecord[] {
  if (runs) return runs;
  runs = [];
  try {
    for (const line of fs.readFileSync(runsFile(), 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        runs.push(JSON.parse(line) as SkillRunRecord);
      } catch {
        // A torn last line from a crash; skip it.
      }
    }
  } catch {
    // No log yet.
  }
  if (runs.length > MAX_LOCAL_RUNS) {
    runs = runs.slice(-MAX_LOCAL_RUNS);
    rewriteLog();
  }
  return runs;
}

function rewriteLog() {
  try {
    fs.writeFileSync(runsFile(), runs!.map((r) => JSON.stringify(r)).join('\n') + '\n', { mode: 0o600 });
  } catch (err) {
    console.warn('[skills] Could not rewrite the run log:', err);
  }
}

/** Records one attempt the moment it is known, and queues it for sharing. */
export function recordRun(run: SkillRunRecord) {
  localRuns().push(run);
  try {
    fs.appendFileSync(runsFile(), JSON.stringify(run) + '\n', { mode: 0o600 });
  } catch (err) {
    console.warn('[skills] Could not append to the run log:', err);
  }
  if (runs!.length > MAX_LOCAL_RUNS * 1.2) {
    runs = runs!.slice(-MAX_LOCAL_RUNS);
    rewriteLog();
  }
  const s = engineState();
  if (s.shareRuns) {
    s.pending.push(run);
    if (s.pending.length > 500) s.pending.splice(0, s.pending.length - 500);
    saveState();
  }
}

/** Marks earlier failures in the same task as recovered once something worked. */
export function markRecovered(taskId: string) {
  let changed = false;
  for (const r of localRuns()) {
    if (r.taskId === taskId && r.outcome === 'failure' && !r.recovered) {
      r.recovered = true;
      changed = true;
    }
  }
  if (changed) rewriteLog();
}

const statKey = (method: string, app?: string) => (app ? `${method}|${app.toLowerCase()}` : method);

/** Local statistics per method, and per method and app. */
export function localStats(): Map<string, MethodStats> {
  const stats = new Map<string, MethodStats>();
  const bump = (key: string, r: SkillRunRecord) => {
    const s = stats.get(key) ?? { attempts: 0, successes: 0, failures: 0, confidence: 0 };
    if (r.outcome !== 'unverified') s.attempts += 1;
    if (r.outcome === 'success') {
      s.successes += 1;
      s.lastSuccessAt = r.at;
    }
    if (r.outcome === 'failure' && r.errorCategory !== 'not_found' && r.errorCategory !== 'cancelled') {
      s.failures += 1;
      s.lastFailureAt = r.at;
    }
    stats.set(key, s);
  };
  for (const r of localRuns()) {
    bump(statKey(r.method), r);
    if (r.appIdentity) bump(statKey(r.method, r.appIdentity), r);
  }
  for (const s of stats.values()) s.confidence = wilsonLowerBound(s.successes, s.attempts);
  return stats;
}

export { statKey };

/**
 * A method that keeps failing for this app on this machine is not tried again
 * until it has been left alone for a while: two failures in a row with no
 * success since. One failure is not enough, and a missing permission never
 * counts (A60; the rule is in `persistence.ts`).
 */
export function knownBroken(method: string, app: string | undefined, now = Date.now()): string | null {
  const relevant = localRuns().filter(
    (r) => r.method === method && (!app || r.appIdentity?.toLowerCase() === app.toLowerCase()),
  );
  return brokenReason(relevant, now);
}

export function recentRuns(limit = 50, capability?: Capability): SkillRunRecord[] {
  const all = localRuns();
  const filtered = capability ? all.filter((r) => r.capability === capability) : all;
  return filtered.slice(-limit).reverse();
}

/** The shareable form of a run. */
export function toUpload(run: SkillRunRecord, installationId: string) {
  return {
    task_id: run.taskId,
    installation_id: installationId,
    method: run.method,
    capability: run.capability,
    outcome: run.outcome,
    error_category: run.errorCategory ?? null,
    recovered: run.recovered === true,
    duration_ms: run.durationMs,
    platform: run.platform,
    os_version: run.osVersion,
    app_identity: run.appIdentity ?? null,
    trace: run.trace ?? null,
  };
}
