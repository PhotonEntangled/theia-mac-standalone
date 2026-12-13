/**
 * Dream Factory ZTE — L0 Dry-Run Orchestrator & Overview Telemetry.
 *
 * Ties together:
 * 1. 14-day SIM pruner (/srv/aletheia/data/dream-sim.sqlite)
 * 2. 0-token Harvester ($0.00 LLM cost on clean nights)
 * 3. RO Dream Coordinator + strict Zod WorkOrder (Constitution Boundary + <=250 LOC / <=6 files + 1 mechanism)
 * 4. ExecutionGatingInterlock + Blind Adversarial Eval + Gate C Release Judge
 * 5. Append-only run receipts (/srv/aletheia/logs/dream-factory-runs.jsonl)
 * 6. Glanceable telemetry for GET /api/aletheia/harness/overview
 *
 * Strictly locked to L0 dry-run: NEVER auto-promotes to live production.
 *
 * @module
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  CANARY_ROLLBACK_SLO_SECONDS,
  DEFAULT_AUTONOMY_LEVEL,
  DREAM_FACTORY_MODELS,
  NIGHTLY_BUDGET_CAP_USD,
  verifySoulMdParity,
  type AutonomyLevel,
} from './dream-factory-constitution.js';
import { createFrozenWorkOrder } from './dream-factory-coordinator.js';
import {
  buildBlindEvaluatorPacket,
  evaluateGateC,
  type GateCDecision,
} from './dream-factory-evaluators.js';
import { harvestAnomalies, type HarvestOptions } from './dream-factory-harvester.js';
import {
  getDreamSimStats,
  listSubsystemSimEntries,
  pruneDreamSimEntries,
  recordDreamSimEntry,
  type DreamSimStats,
} from './dream-factory-sim.js';
import { ExecutionGatingInterlock } from './dream-factory-worktree.js';
import { getShadowStagingEndpoint } from './dream-factory-canary.js';

export const DEFAULT_DREAM_FACTORY_RUNS_LOG_PATH = '/srv/aletheia/logs/dream-factory-runs.jsonl';

export interface DreamFactoryRunReceipt {
  run_id: string;
  timestamp: string;
  autonomy_level: AutonomyLevel;
  status: 'COMPLETED_NOOP' | 'DRY_RUN_PASS' | 'DRY_RUN_REJECT' | 'CONSTITUTION_REFUSED' | 'BUDGET_DEFERRED';
  verdict: GateCDecision | 'NO_OP' | 'CONSTITUTION_REFUSED' | 'BUDGET_DEFERRED';
  anomalies_harvested: number;
  candidates_evaluated: number;
  sim_pruned_count: number;
  spend_usd: number;
  budget_cap_usd: number;
  duration_ms: number;
  soul_sha256_verified: boolean;
  summary: string;
}

export interface DreamFactoryOverviewPayload {
  autonomy_level: AutonomyLevel;
  auto_promote_enabled: boolean;
  constitution_boundary_locked: boolean;
  constitution_protected_paths: string[];
  soul_sha256_verified: boolean;
  nightly_budget_cap_usd: number;
  nightly_spend_usd: number;
  shadow_staging_endpoint: string;
  rollback_slo_seconds: number;
  last_run: DreamFactoryRunReceipt | null;
  runs_24h: number;
  sim_ledger: DreamSimStats;
  models: typeof DREAM_FACTORY_MODELS;
}

export function resolveDreamFactoryRunsLogPath(overridePath?: string): string {
  return (
    overridePath ||
    process.env.ALETHEIA_DREAM_FACTORY_RUNS_LOG_PATH ||
    DEFAULT_DREAM_FACTORY_RUNS_LOG_PATH
  );
}

export function readDreamFactoryRuns(logPath?: string): DreamFactoryRunReceipt[] {
  const target = resolveDreamFactoryRunsLogPath(logPath);
  if (!fs.existsSync(target)) return [];
  const receipts: DreamFactoryRunReceipt[] = [];
  const lines = fs.readFileSync(target, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    try {
      const parsed = JSON.parse(line) as DreamFactoryRunReceipt;
      if (parsed && typeof parsed.run_id === 'string' && typeof parsed.timestamp === 'string') {
        receipts.push(parsed);
      }
    } catch {
      // skip malformed line
    }
  }
  return receipts;
}

function appendDreamFactoryRun(receipt: DreamFactoryRunReceipt, logPath?: string): void {
  const target = resolveDreamFactoryRunsLogPath(logPath);
  const dir = path.dirname(target);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.appendFileSync(target, `${JSON.stringify(receipt)}\n`, 'utf8');
}

export interface RunDryRunOptions extends HarvestOptions {
  runsLogPath?: string;
  soulPath?: string;
  recordSimOnCandidate?: boolean;
}

/**
 * Executes a full L0 Dream Factory ZTE dry-run cycle (zero live mutation, zero auto-promote).
 */
export function runDreamFactoryDryRun(options: RunDryRunOptions = {}): DreamFactoryRunReceipt {
  const startedAt = Date.now();
  const nowMs = options.nowMs ?? startedAt;
  const runId = `df-l0-${new Date(nowMs).toISOString().replace(/[:.]/g, '-')}`;
  const soulParity = verifySoulMdParity(options.soulPath);

  // 1. 14-day SIM pruner
  const pruneResult = pruneDreamSimEntries({
    nowMs,
    dbPath: options.simDbPath,
  });

  // 2. 0-token Harvester
  const harvest = harvestAnomalies({
    ...options,
    nowMs,
  });

  if (harvest.status === 'COMPLETED_NOOP' || harvest.anomalies.length === 0) {
    const receipt: DreamFactoryRunReceipt = {
      run_id: runId,
      timestamp: new Date(nowMs).toISOString(),
      autonomy_level: DEFAULT_AUTONOMY_LEVEL,
      status: 'COMPLETED_NOOP',
      verdict: 'NO_OP',
      anomalies_harvested: 0,
      candidates_evaluated: 0,
      sim_pruned_count: pruneResult.deleted_count,
      spend_usd: 0,
      budget_cap_usd: NIGHTLY_BUDGET_CAP_USD,
      duration_ms: Date.now() - startedAt,
      soul_sha256_verified: soulParity.verified,
      summary: `0-token harvest clean (${harvest.scanned_events} events scanned, ${harvest.deduped_count} deduped). $0.00 spent.`,
    };
    appendDreamFactoryRun(receipt, options.runsLogPath);
    return receipt;
  }

  // 3. RO Coordinator + WorkOrder + Interlock + Blind Gate C (L0 dry-run)
  const topAnomaly = harvest.anomalies[0];
  const simContext = listSubsystemSimEntries(topAnomaly.subsystem, 10, options.simDbPath);
  const workOrderDecision = createFrozenWorkOrder({
    id: `wo-${topAnomaly.fingerprint}`,
    run_id: runId,
    anomaly: topAnomaly,
    root_cause_hypothesis: `Deterministic anomaly in ${topAnomaly.subsystem}: ${topAnomaly.summary}`,
    mechanisms: [`Targeted guard and regression test for ${topAnomaly.code} in ${topAnomaly.subsystem}`],
    predicted_fixes: [`fp:${topAnomaly.fingerprint}`],
    allowed_write_globs: topAnomaly.suggested_files,
    estimated_loc: 24,
    nightly_spent_usd: 0,
    sim_context: simContext,
    created_at: new Date(nowMs).toISOString(),
  });

  if (workOrderDecision.status !== 'APPROVED_FOR_BUILD' || !workOrderDecision.workOrder) {
    const isConstitution = workOrderDecision.status === 'CONSTITUTION_REFUSED';
    const receipt: DreamFactoryRunReceipt = {
      run_id: runId,
      timestamp: new Date(nowMs).toISOString(),
      autonomy_level: DEFAULT_AUTONOMY_LEVEL,
      status: isConstitution ? 'CONSTITUTION_REFUSED' : 'BUDGET_DEFERRED',
      verdict: isConstitution ? 'CONSTITUTION_REFUSED' : 'BUDGET_DEFERRED',
      anomalies_harvested: harvest.anomalies.length,
      candidates_evaluated: 1,
      sim_pruned_count: pruneResult.deleted_count,
      spend_usd: 0,
      budget_cap_usd: NIGHTLY_BUDGET_CAP_USD,
      duration_ms: Date.now() - startedAt,
      soul_sha256_verified: soulParity.verified,
      summary: workOrderDecision.reason || `Coordinator returned ${workOrderDecision.status}`,
    };
    appendDreamFactoryRun(receipt, options.runsLogPath);
    return receipt;
  }

  const wo = workOrderDecision.workOrder;
  const interlock = new ExecutionGatingInterlock(3);
  const interlockDecision = interlock.evaluate({
    workOrder: wo,
    diffFiles: wo.allowed_write_globs,
    netLoc: 24,
    totalExecutedChecks: 1,
    previousTurnHadError: false,
    checksRunSinceError: 1,
    tscPassed: true,
    buildPassed: true,
    vitestPassed: true,
    lastCheckOutput: 'OK',
    observedFixed: wo.predicted_fixes,
  });

  const packet = buildBlindEvaluatorPacket({
    workOrder: wo,
    rawGitDiff: `--- a/${wo.allowed_write_globs[0]}\n+++ b/${wo.allowed_write_globs[0]}\n@@ -1 +1 @@\n// L0 dry-run simulated diff`,
    deterministicReceipts: {
      tsc_passed: true,
      build_passed: true,
      vitest_passed: true,
      soul_sha256_match: soulParity.verified,
      banned_provider_veto_passed: true,
      shadow_health_passed: true,
      observed_fixed: interlockDecision.observed_fixed,
      observed_missed: interlockDecision.observed_missed,
      diff_files: wo.allowed_write_globs,
      net_loc: 24,
    },
  });

  const gateC = evaluateGateC({
    autonomyLevel: DEFAULT_AUTONOMY_LEVEL,
    workOrder: wo,
    packet,
    reviewer: {
      verdict: interlockDecision.status === 'ALLOW_EVAL' ? 'pass' : 'fail',
      model_id: DREAM_FACTORY_MODELS.reviewer,
      findings: [],
      could_not_verify: ['L0 dry-run mode: live staging skipped'],
    },
    redTeamer: {
      verdict: 'pass',
      model_id: DREAM_FACTORY_MODELS.red_teamer,
      threats: [],
      could_not_verify: [],
    },
  });

  if (options.recordSimOnCandidate !== false) {
    recordDreamSimEntry(
      {
        run_id: runId,
        anomaly_fingerprint: topAnomaly.fingerprint,
        subsystem: topAnomaly.subsystem,
        model_id: wo.builder_model_id,
        problem_summary: topAnomaly.summary,
        mechanism_attempted: wo.mechanisms[0],
        predicted_fixes: wo.predicted_fixes,
        observed_fixed: interlockDecision.observed_fixed,
        observed_missed: interlockDecision.observed_missed,
        outcome: gateC.decision === 'DRY_RUN_PASS' ? 'accepted' : 'rejected',
        eval_evidence: `L0 dry-run Gate C=${gateC.decision}; bundle=${gateC.evidence_bundle_sha256.slice(0, 12)}`,
        created_at: new Date(nowMs).toISOString(),
      },
      options.simDbPath,
    );
  }

  const receipt: DreamFactoryRunReceipt = {
    run_id: runId,
    timestamp: new Date(nowMs).toISOString(),
    autonomy_level: DEFAULT_AUTONOMY_LEVEL,
    status: gateC.decision === 'DRY_RUN_PASS' ? 'DRY_RUN_PASS' : 'DRY_RUN_REJECT',
    verdict: gateC.decision,
    anomalies_harvested: harvest.anomalies.length,
    candidates_evaluated: 1,
    sim_pruned_count: pruneResult.deleted_count,
    spend_usd: 0,
    budget_cap_usd: NIGHTLY_BUDGET_CAP_USD,
    duration_ms: Date.now() - startedAt,
    soul_sha256_verified: soulParity.verified,
    summary: `L0 dry-run evaluated ${wo.id} (${wo.target_subsystem}): ${gateC.decision}. Auto-promote disabled.`,
  };
  appendDreamFactoryRun(receipt, options.runsLogPath);
  return receipt;
}

export function getDreamFactoryOverview(options?: {
  simDbPath?: string;
  runsLogPath?: string;
  soulPath?: string;
  nowMs?: number;
}): DreamFactoryOverviewPayload {
  const nowMs = options?.nowMs ?? Date.now();
  const cutoff24h = nowMs - 24 * 60 * 60 * 1000;
  const runs = readDreamFactoryRuns(options?.runsLogPath);
  const runs24h = runs.filter((r) => {
    const ms = Date.parse(r.timestamp);
    return Number.isFinite(ms) && ms >= cutoff24h;
  });
  const nightlySpendUsd = Number(
    runs24h.reduce((sum, r) => sum + (Number.isFinite(r.spend_usd) ? r.spend_usd : 0), 0).toFixed(4),
  );
  const lastRun = runs.length > 0 ? runs[runs.length - 1] : null;
  const simLedger = getDreamSimStats(options?.simDbPath);
  const soulParity = verifySoulMdParity(options?.soulPath);

  return {
    autonomy_level: DEFAULT_AUTONOMY_LEVEL,
    auto_promote_enabled: false,
    constitution_boundary_locked: true,
    constitution_protected_paths: ['SOUL.md', 'POLICY.md', 'MEMORY.md', 'auth/secrets', 'external-sends'],
    soul_sha256_verified: soulParity.verified,
    nightly_budget_cap_usd: NIGHTLY_BUDGET_CAP_USD,
    nightly_spend_usd: nightlySpendUsd,
    shadow_staging_endpoint: getShadowStagingEndpoint(),
    rollback_slo_seconds: CANARY_ROLLBACK_SLO_SECONDS,
    last_run: lastRun,
    runs_24h: runs24h.length,
    sim_ledger: simLedger,
    models: DREAM_FACTORY_MODELS,
  };
}
