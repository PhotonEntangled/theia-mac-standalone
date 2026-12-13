import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertDreamFactoryModelAllowed,
  assertSqliteOutsideVault,
  checkConstitutionBoundary,
  DREAM_FACTORY_MODELS,
  ensureSoulMdInvariant,
  EXPECTED_SOUL_MD_SHA256,
  NIGHTLY_BUDGET_CAP_USD,
  SOUL_MD_PATH,
} from './dream-factory-constitution.js';
import {
  getDreamSimStats,
  listSubsystemSimEntries,
  pruneDreamSimEntries,
  recordDreamSimEntry,
} from './dream-factory-sim.js';
import { harvestAnomalies } from './dream-factory-harvester.js';
import { createFrozenWorkOrder, WorkOrderSchema } from './dream-factory-coordinator.js';
import {
  cleanupIsolatedWorktree,
  createIsolatedWorktree,
  ExecutionGatingInterlock,
  inspectWorktreeDiff,
  runBoundedSandboxCommand,
} from './dream-factory-worktree.js';
import {
  buildBlindEvaluatorPacket,
  evaluateGateC,
  shouldTriggerUiVerifier,
} from './dream-factory-evaluators.js';
import {
  atomicSymlinkSwap,
  getShadowStagingEndpoint,
  probeShadowStaging,
  readSymlinkTarget,
  runAtomicCanaryPromotion,
} from './dream-factory-canary.js';
import { runDreamFactoryDryRun } from './dream-factory-orchestrator.js';
import app from '../routes/aletheia-api.js';

describe('Dream Factory ZTE (L0 Dry-Run + 4 Google RSI SIM Upgrades)', () => {
  const tmpDirs: string[] = [];
  const origSimDb = process.env.ALETHEIA_DREAM_SIM_DB_PATH;
  const origRunsLog = process.env.ALETHEIA_DREAM_FACTORY_RUNS_LOG_PATH;
  const origDevLog = process.env.THEIA_DEV_LOG_PATH;
  const origDlq = process.env.ALETHEIA_DLQ_PATH;
  const origDreamUsage = process.env.ALETHEIA_DREAM_USAGE_LOG_PATH;
  const origConsolidations = process.env.ALETHEIA_CONSOLIDATIONS_PATH;

  function makeTmpDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tmpDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    const restore = (k: string, v: string | undefined) => {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    };
    restore('ALETHEIA_DREAM_SIM_DB_PATH', origSimDb);
    restore('ALETHEIA_DREAM_FACTORY_RUNS_LOG_PATH', origRunsLog);
    restore('THEIA_DEV_LOG_PATH', origDevLog);
    restore('ALETHEIA_DLQ_PATH', origDlq);
    restore('ALETHEIA_DREAM_USAGE_LOG_PATH', origDreamUsage);
    restore('ALETHEIA_CONSOLIDATIONS_PATH', origConsolidations);

    while (tmpDirs.length > 0) {
      const dir = tmpDirs.pop()!;
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('1. 0-token Harvester short-circuits to COMPLETED_NOOP ($0.00) on clean nights and harvests + deduplicates anomalies', () => {
    const dir = makeTmpDir('df-harvest-');
    const simDb = path.join(dir, 'dream-sim.sqlite');
    const devLog = path.join(dir, 'theia-dev.jsonl');
    const dlqPath = path.join(dir, 'dlq.json');
    const usagePath = path.join(dir, 'dream-usage.jsonl');
    const consolidationsPath = path.join(dir, 'dream-consolidations.json');

    // Clean night
    fs.writeFileSync(devLog, `${JSON.stringify({ timestamp: new Date().toISOString(), event: 'health_ok', level: 'info' })}\n`);
    fs.writeFileSync(dlqPath, JSON.stringify({ items: [] }));
    fs.writeFileSync(usagePath, '');
    fs.writeFileSync(consolidationsPath, JSON.stringify({ proposals: [] }));

    const clean = harvestAnomalies({
      devLogPath: devLog,
      dlqPath,
      dreamUsageLogPath: usagePath,
      consolidationsPath,
      simDbPath: simDb,
      skipGitDedupe: true,
    });
    expect(clean.status).toBe('COMPLETED_NOOP');
    expect(clean.spend_usd).toBe(0);
    expect(clean.llm_calls).toBe(0);
    expect(clean.anomalies).toHaveLength(0);

    // Dirty night with runtime error + DLQ item
    const nowIso = new Date().toISOString();
    fs.appendFileSync(
      devLog,
      `${JSON.stringify({ timestamp: nowIso, event: 'openrouter_error', level: 'error', status: 502, error: 'Upstream usage block null deref' })}\n`,
    );
    fs.writeFileSync(
      dlqPath,
      JSON.stringify({
        items: [
          {
            id: 'dlq-1',
            workerLabel: 'vault-indexer',
            error: 'Wikilink graph parse error',
            status: 'dead_letter',
            updatedAt: nowIso,
          },
        ],
      }),
    );

    const dirty = harvestAnomalies({
      devLogPath: devLog,
      dlqPath,
      dreamUsageLogPath: usagePath,
      consolidationsPath,
      simDbPath: simDb,
      skipGitDedupe: true,
    });
    expect(dirty.status).toBe('CANDIDATES_FOUND');
    expect(dirty.spend_usd).toBe(0);
    expect(dirty.anomalies.length).toBe(2);

    // Record rejected SIM entry for first anomaly -> should be deduplicated on next harvest
    const first = dirty.anomalies[0];
    recordDreamSimEntry(
      {
        anomaly_fingerprint: first.fingerprint,
        subsystem: first.subsystem,
        model_id: DREAM_FACTORY_MODELS.builder,
        problem_summary: first.summary,
        mechanism_attempted: 'Attempted guard that failed vitest',
        predicted_fixes: [`fp:${first.fingerprint}`],
        outcome: 'rejected',
        eval_evidence: 'vitest failed',
      },
      simDb,
    );

    const afterCooldown = harvestAnomalies({
      devLogPath: devLog,
      dlqPath,
      dreamUsageLogPath: usagePath,
      consolidationsPath,
      simDbPath: simDb,
      skipGitDedupe: true,
    });
    expect(afterCooldown.deduped_count).toBe(1);
    expect(afterCooldown.anomalies.some((a) => a.fingerprint === first.fingerprint)).toBe(false);
  });

  it('2. SIM SQLite ledger enforces mechanism pairing, blocks vault storage & banned models, and runs 14-day pruner', () => {
    const dir = makeTmpDir('df-sim-');
    const simDb = path.join(dir, 'dream-sim.sqlite');

    // Never allow SQLite inside ALETHEIORAMA
    expect(() =>
      assertSqliteOutsideVault('/srv/aletheia/vault/ALETHEIORAMA/dream-sim.sqlite'),
    ).toThrow(/CONSTITUTION_STORAGE_VIOLATION/);

    // Banned models rejected
    expect(() => assertDreamFactoryModelAllowed('x-ai/grok-4')).toThrow(/VETO_BANNED_PROVIDER/);
    expect(() => assertDreamFactoryModelAllowed('anthropic/claude-sonnet-4')).toThrow(
      /VETO_BANNED_PROVIDER/,
    );
    expect(() => assertDreamFactoryModelAllowed('minimax/minimax-m3.1-flash')).toThrow(
      /VETO_BANNED_PROVIDER/,
    );

    // Problem-Only Memory rejected (empty mechanism_attempted)
    expect(() =>
      recordDreamSimEntry(
        {
          subsystem: 'server-telemetry',
          model_id: DREAM_FACTORY_MODELS.builder,
          problem_summary: 'Null deref on usage',
          mechanism_attempted: '   ',
          predicted_fixes: ['fp:abc'],
          outcome: 'rejected',
          eval_evidence: 'n/a',
        },
        simDb,
      ),
    ).toThrow(/SIM_PROBLEM_ONLY_REJECTED/);

    const nowMs = Date.parse('2026-12-06T12:00:00.000Z');
    const oldIso = new Date(nowMs - 16 * 24 * 60 * 60 * 1000).toISOString();
    const recentIso = new Date(nowMs - 2 * 24 * 60 * 60 * 1000).toISOString();

    recordDreamSimEntry(
      {
        subsystem: 'server-telemetry',
        model_id: DREAM_FACTORY_MODELS.builder,
        problem_summary: 'Stale 16d entry',
        mechanism_attempted: 'Old guard',
        predicted_fixes: ['fp:old'],
        outcome: 'rejected',
        eval_evidence: 'old failure',
        created_at: oldIso,
      },
      simDb,
    );
    recordDreamSimEntry(
      {
        subsystem: 'server-telemetry',
        model_id: DREAM_FACTORY_MODELS.builder,
        problem_summary: 'Recent accepted but recurred',
        mechanism_attempted: 'Soft retry cap',
        predicted_fixes: ['fp:rec'],
        outcome: 'accepted',
        eval_evidence: 'passed initial eval',
        recurred_14d: true,
        created_at: recentIso,
      },
      simDb,
    );
    recordDreamSimEntry(
      {
        subsystem: 'ui-components',
        model_id: DREAM_FACTORY_MODELS.ui_verifier,
        problem_summary: 'Mobile overflow',
        mechanism_attempted: 'Added min-w-0 to flex child',
        predicted_fixes: ['ui:overflow-0'],
        outcome: 'reverted',
        eval_evidence: 'canary rollback',
        created_at: recentIso,
      },
      simDb,
    );

    // Subsystem scoping
    const telemetryEntries = listSubsystemSimEntries('server-telemetry', 10, simDb);
    expect(telemetryEntries.every((e) => e.subsystem === 'server-telemetry')).toBe(true);

    // 14-day pruner removes 16d entry and flags recurred accepted entry
    const prune = pruneDreamSimEntries({ retentionDays: 14, nowMs, dbPath: simDb });
    expect(prune.deleted_count).toBe(1);
    expect(prune.prune_candidates).toHaveLength(1);
    expect(prune.prune_candidates[0].problem_summary).toContain('recurred');

    const stats = getDreamSimStats(simDb);
    expect(stats.total_entries).toBe(2);
    expect(stats.accepted).toBe(1);
    expect(stats.reverted).toBe(1);
    expect(stats.prune_candidates).toBe(1);
  });

  it('3. Constitution Boundary hard-blocks SOUL.md, POLICY.md, auth/secrets, external sends; Coordinator enforces 1-mechanism sparsity & caps', () => {
    const blockedPaths = [
      '/srv/aletheia/prompts/SOUL.md',
      'prompts/POLICY.md',
      'server/middleware/auth.ts',
      'server/lib/aletheia-security.ts',
      '.env.production',
      'server/lib/aletheia-notify.ts',
      '../escape.ts',
    ];
    for (const p of blockedPaths) {
      const check = checkConstitutionBoundary({ paths: [p] });
      expect(check.allowedForZte).toBe(false);
      expect(check.autonomyClass).toBe('B_CONSTITUTION_BOUNDARY');
    }

    const actionCheck = checkConstitutionBoundary({
      paths: ['server/lib/aletheia-harness.ts'],
      actions: ['external_send'],
    });
    expect(actionCheck.allowedForZte).toBe(false);

    const anomaly = {
      fingerprint: 'a1b2c3d4e5f60718',
      subsystem: 'server-telemetry',
      severity: 'high' as const,
      source: 'theia-dev' as const,
      code: 'HTTP_502',
      summary: 'Null deref on OpenRouter usage',
      evidence_refs: ['theia-dev.jsonl:L12'],
      suggested_files: ['server/lib/aletheia-fault-tolerance.ts'],
      occurrences: 2,
      last_seen_at: new Date().toISOString(),
    };

    // Constitution target refused by Coordinator
    const refused = createFrozenWorkOrder({
      id: 'wo-soul',
      run_id: 'run-1',
      anomaly,
      root_cause_hypothesis: 'Attempt to edit SOUL.md',
      mechanisms: ['Edit SOUL.md persona'],
      predicted_fixes: ['fp:soul'],
      allowed_write_globs: ['prompts/SOUL.md'],
    });
    expect(refused.status).toBe('CONSTITUTION_REFUSED');

    // Budget cap > $0.75 deferred
    const overBudget = createFrozenWorkOrder({
      id: 'wo-budget',
      run_id: 'run-1',
      anomaly,
      root_cause_hypothesis: 'Null deref in fault tolerance',
      mechanisms: ['Guard usage?.prompt_tokens'],
      predicted_fixes: ['fp:a1b2c3d4e5f60718'],
      allowed_write_globs: ['server/lib/aletheia-fault-tolerance.ts'],
      nightly_spent_usd: NIGHTLY_BUDGET_CAP_USD,
    });
    expect(overBudget.status).toBe('BUDGET_DEFERRED');

    // Oversized > 250 LOC or > 6 files bails out
    const oversized = createFrozenWorkOrder({
      id: 'wo-big',
      run_id: 'run-1',
      anomaly,
      root_cause_hypothesis: 'Large refactor',
      mechanisms: ['Refactor module'],
      predicted_fixes: ['fp:a1b2c3d4e5f60718'],
      allowed_write_globs: ['server/lib/aletheia-fault-tolerance.ts'],
      estimated_loc: 300,
    });
    expect(oversized.status).toBe('BAIL_OUT_OVERSIZED');

    // 1-mechanism-per-WorkOrder sparsity enforced by Zod (2 mechanisms throws)
    expect(() =>
      createFrozenWorkOrder({
        id: 'wo-two-mech',
        run_id: 'run-1',
        anomaly,
        root_cause_hypothesis: 'Null deref in fault tolerance',
        mechanisms: ['Guard usage', 'Also refactor logging'],
        predicted_fixes: ['fp:a1b2c3d4e5f60718'],
        allowed_write_globs: ['server/lib/aletheia-fault-tolerance.ts'],
      }),
    ).toThrow();

    // Valid WorkOrder passes strict schema
    const ok = createFrozenWorkOrder({
      id: 'wo-valid',
      run_id: 'run-1',
      anomaly,
      root_cause_hypothesis: 'Null deref when usage block is undefined',
      mechanisms: ['Default usage?.prompt_tokens to 0'],
      predicted_fixes: ['fp:a1b2c3d4e5f60718', 'test:null-usage'],
      allowed_write_globs: ['server/lib/aletheia-fault-tolerance.ts'],
    });
    expect(ok.status).toBe('APPROVED_FOR_BUILD');
    expect(WorkOrderSchema.parse(ok.workOrder).contract_sha256).toHaveLength(64);
  });

  it('4. Isolated git worktree does not mutate main checkout & ExecutionGatingInterlock gates deterministically', () => {
    const repoDir = makeTmpDir('df-repo-');
    const worktreesRoot = makeTmpDir('df-wt-');
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'test@aletheia.local'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'Aletheia Test'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'sample.ts'), 'export const x = 1;\n');
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir });

    const wt = createIsolatedWorktree({ repoDir, runId: 'r1', slot: 'c1', worktreesRoot });
    fs.writeFileSync(path.join(wt.worktreePath, 'sample.ts'), 'export const x = 2;\n');
    const diff = inspectWorktreeDiff(wt);
    expect(diff.diffFiles).toEqual(['sample.ts']);
    expect(diff.netLoc).toBe(2);
    // Main checkout remains completely untouched
    expect(fs.readFileSync(path.join(repoDir, 'sample.ts'), 'utf8')).toBe('export const x = 1;\n');

    const sandboxCmd = runBoundedSandboxCommand({
      worktreePath: wt.worktreePath,
      command: 'node',
      args: ['-e', 'console.log(process.env.NO_NETWORK, process.env.OPENROUTER_API_KEY || "scrubbed")'],
    });
    expect(sandboxCmd.ok).toBe(true);
    expect(sandboxCmd.output).toContain('1 scrubbed');

    cleanupIsolatedWorktree(wt);
    expect(fs.existsSync(wt.worktreePath)).toBe(false);

    // ExecutionGatingInterlock tests
    const wo = createFrozenWorkOrder({
      id: 'wo-int',
      run_id: 'run-1',
      anomaly: {
        fingerprint: 'f1e2d3c4b5a69788',
        subsystem: 'server-telemetry',
        severity: 'high',
        source: 'harness-test',
        code: 'ERR',
        summary: 'Sample error',
        evidence_refs: ['ref:1'],
        suggested_files: ['server/lib/sample.ts'],
        occurrences: 1,
        last_seen_at: new Date().toISOString(),
      },
      root_cause_hypothesis: 'Missing null guard in sample.ts',
      mechanisms: ['Add null guard in sample.ts'],
      predicted_fixes: ['fp:f1e2d3c4b5a69788'],
      allowed_write_globs: ['server/lib/sample.ts'],
    }).workOrder!;

    const interlock = new ExecutionGatingInterlock(3);
    // 1st rejection: missed predicted fix + tsc failed
    const r1 = interlock.evaluate({
      workOrder: wo,
      diffFiles: ['server/lib/sample.ts'],
      netLoc: 10,
      totalExecutedChecks: 1,
      previousTurnHadError: false,
      checksRunSinceError: 1,
      tscPassed: false,
      buildPassed: true,
      vitestPassed: true,
      lastCheckOutput: 'error TS2322: Type mismatch',
      observedFixed: [],
    });
    expect(r1.status).toBe('REJECT_RETRY');
    expect(r1.reasons.some((x) => x.includes('TSC_FAILED'))).toBe(true);
    expect(r1.reasons.some((x) => x.includes('PREDICTED_FIXES_UNVERIFIED'))).toBe(true);

    // 2nd rejection: Constitution Boundary file in diff
    const r2 = interlock.evaluate({
      workOrder: wo,
      diffFiles: ['prompts/SOUL.md'],
      netLoc: 5,
      totalExecutedChecks: 1,
      previousTurnHadError: false,
      checksRunSinceError: 1,
      tscPassed: true,
      buildPassed: true,
      vitestPassed: true,
      lastCheckOutput: 'ok',
      observedFixed: ['fp:f1e2d3c4b5a69788'],
    });
    expect(r2.status).toBe('REJECT_RETRY');
    expect(r2.reasons.some((x) => x.includes('CONSTITUTION_VETO'))).toBe(true);

    // 3rd rejection forces FORCE_BAIL_OUT
    const r3 = interlock.evaluate({
      workOrder: wo,
      diffFiles: ['server/lib/sample.ts'],
      netLoc: 260,
      totalExecutedChecks: 0,
      previousTurnHadError: true,
      checksRunSinceError: 0,
      tscPassed: true,
      buildPassed: true,
      vitestPassed: true,
      lastCheckOutput: 'ok',
      observedFixed: ['fp:f1e2d3c4b5a69788'],
    });
    expect(r3.status).toBe('FORCE_BAIL_OUT');

    // Clean interlock allows eval
    const freshInterlock = new ExecutionGatingInterlock(3);
    const pass = freshInterlock.evaluate({
      workOrder: wo,
      diffFiles: ['server/lib/sample.ts'],
      netLoc: 12,
      totalExecutedChecks: 2,
      previousTurnHadError: false,
      checksRunSinceError: 2,
      tscPassed: true,
      buildPassed: true,
      vitestPassed: true,
      lastCheckOutput: 'All 12 tests passed',
      observedFixed: ['fp:f1e2d3c4b5a69788'],
    });
    expect(pass.status).toBe('ALLOW_EVAL');
  });

  it('5. Blind Adversarial Evaluators strip builder prose/SIM and Gate C enforces hard vetoes, dispute escalation, and L0 non-promotion', () => {
    const wo = createFrozenWorkOrder({
      id: 'wo-eval',
      run_id: 'run-2',
      anomaly: {
        fingerprint: '1234567890abcdef',
        subsystem: 'ui-components',
        severity: 'medium',
        source: 'harness-test',
        code: 'UI_OVERFLOW',
        summary: 'Horizontal overflow on 390px viewport',
        evidence_refs: ['ui:1'],
        suggested_files: ['src/features/harness/HarnessView.tsx'],
        occurrences: 1,
        last_seen_at: new Date().toISOString(),
      },
      root_cause_hypothesis: 'Missing min-w-0 on flex container',
      mechanisms: ['Add min-w-0 to HarnessView flex container'],
      predicted_fixes: ['fp:1234567890abcdef'],
      allowed_write_globs: ['src/features/harness/HarnessView.tsx'],
    }).workOrder!;

    const packet = buildBlindEvaluatorPacket({
      workOrder: wo,
      rawGitDiff: '--- a/src/features/harness/HarnessView.tsx\n+++ b/src/features/harness/HarnessView.tsx\n',
      deterministicReceipts: {
        tsc_passed: true,
        build_passed: true,
        vitest_passed: true,
        soul_sha256_match: true,
        banned_provider_veto_passed: true,
        shadow_health_passed: true,
        observed_fixed: ['fp:1234567890abcdef'],
        observed_missed: [],
        diff_files: ['src/features/harness/HarnessView.tsx'],
        net_loc: 4,
      },
      builderTranscript: 'SECRET_BUILDER_PROSE_MUST_NOT_LEAK',
      builderProse: 'Please approve my patch!',
      simEntries: [{ id: 99, mechanism_attempted: 'prior' }],
    });

    const serialized = JSON.stringify(packet);
    expect(serialized).not.toContain('SECRET_BUILDER_PROSE_MUST_NOT_LEAK');
    expect(serialized).not.toContain('Please approve my patch');
    expect(serialized).not.toContain('simEntries');
    expect(shouldTriggerUiVerifier(['src/features/harness/HarnessView.tsx'])).toBe(true);

    // L0 dry-run with clean UI verifier -> DRY_RUN_PASS (never PROMOTE_ZTE)
    const l0Pass = evaluateGateC({
      autonomyLevel: 'L0',
      workOrder: wo,
      packet,
      reviewer: { verdict: 'pass', model_id: DREAM_FACTORY_MODELS.reviewer, findings: [], could_not_verify: [] },
      redTeamer: { verdict: 'pass', model_id: DREAM_FACTORY_MODELS.red_teamer, threats: [], could_not_verify: [] },
      uiVerifier: {
        verdict: 'pass',
        model_id: DREAM_FACTORY_MODELS.ui_verifier,
        console_errors: 0,
        overflow_px: 0,
        visual_findings: [],
        screenshot_refs: ['shadow-desktop.png'],
        could_not_verify: [],
      },
    });
    expect(l0Pass.decision).toBe('DRY_RUN_PASS');
    expect(l0Pass.escalated_to_deep).toBe(false);

    // Reviewer vs Red-Teamer dispute escalates to MiMo V2.6 Pro and rejects
    const dispute = evaluateGateC({
      autonomyLevel: 'L0',
      workOrder: wo,
      packet,
      reviewer: { verdict: 'pass', model_id: DREAM_FACTORY_MODELS.reviewer, findings: [], could_not_verify: [] },
      redTeamer: {
        verdict: 'fail',
        model_id: DREAM_FACTORY_MODELS.red_teamer,
        threats: [
          { severity: 'HIGH', vector: 'XSS', file: 'src/features/harness/HarnessView.tsx', line: 10, exploit_path: 'unsanitized html' },
        ],
        could_not_verify: [],
      },
      uiVerifier: {
        verdict: 'pass',
        model_id: DREAM_FACTORY_MODELS.ui_verifier,
        console_errors: 0,
        overflow_px: 0,
        visual_findings: [],
        screenshot_refs: [],
        could_not_verify: [],
      },
    });
    expect(dispute.decision).toBe('DRY_RUN_REJECT');
    expect(dispute.escalated_to_deep).toBe(true);
    expect(dispute.model_id).toBe(DREAM_FACTORY_MODELS.judge_escalation);
  });

  it('6. Shadow staging probe (:3848) & atomic symlink canary prove healthy pass AND forced-unhealthy <15s auto-rollback', async () => {
    expect(getShadowStagingEndpoint()).toBe('http://127.0.0.1:3848');
    const shadow = await probeShadowStaging({
      fetchImpl: (async () => new Response('{"ok":true}', { status: 200 })) as typeof fetch,
    });
    expect(shadow.healthy).toBe(true);
    expect(shadow.status_code).toBe(200);

    const releasesDir = makeTmpDir('df-releases-');
    const prevDir = path.join(releasesDir, 'sha-prev');
    const candDir = path.join(releasesDir, 'sha-cand');
    fs.mkdirSync(prevDir, { recursive: true });
    fs.mkdirSync(candDir, { recursive: true });
    const currentLink = path.join(releasesDir, 'current');
    atomicSymlinkSwap(prevDir, currentLink);

    // Healthy canary simulation
    const pass = await runAtomicCanaryPromotion({
      runId: 'run-pass',
      subsystem: 'server-telemetry',
      autonomyLevel: 'L0',
      dryRun: true,
      releasesDir,
      previousReleaseDir: prevDir,
      candidateReleaseDir: candDir,
      expectedCandidateSha: 'abc1234',
      probes: {
        checkHealth: async () => ({ ok: true, status: 200, gitSha: 'abc1234' }),
        checkSoulParity: async () => ({ verified: true, actualSha256: 'ok' }),
        checkSmoke: async () => ({ ok: true }),
        checkFatalLogs: async () => ({ fatalCount: 0 }),
      },
    });
    expect(pass.status).toBe('DRY_RUN_SIMULATED');
    expect(pass.within_15s_slo).toBe(true);
    expect(pass.circuit_breaker_tripped).toBe(false);

    // Reset anchor to prevDir and simulate forced-unhealthy canary -> <15s auto-rollback
    atomicSymlinkSwap(prevDir, currentLink);
    const rollback = await runAtomicCanaryPromotion({
      runId: 'run-fail',
      subsystem: 'server-telemetry',
      autonomyLevel: 'L3',
      dryRun: false,
      releasesDir,
      previousReleaseDir: prevDir,
      candidateReleaseDir: candDir,
      expectedCandidateSha: 'bad9999',
      probes: {
        checkHealth: async () => ({ ok: false, status: 500, gitSha: 'bad9999' }),
        checkSoulParity: async () => ({ verified: true, actualSha256: 'ok' }),
      },
    });
    expect(rollback.status).toBe('ROLLED_BACK');
    expect(rollback.within_15s_slo).toBe(true);
    expect(rollback.duration_ms).toBeLessThan(15_000);
    expect(rollback.active_release_target).toBe(prevDir);
    expect(readSymlinkTarget(currentLink)).toBe(prevDir);
    expect(rollback.subsystem_demoted_to).toBe('L1');
    expect(rollback.circuit_breaker_tripped).toBe(true);
  });

  it('7. L0 Dry-Run Orchestrator & Harness Overview API expose Dream Factory ZTE telemetry cleanly', async () => {
    const dir = makeTmpDir('df-api-');
    const simDb = path.join(dir, 'dream-sim.sqlite');
    const runsLog = path.join(dir, 'dream-factory-runs.jsonl');
    const devLog = path.join(dir, 'theia-dev.jsonl');
    const dlqPath = path.join(dir, 'dlq.json');
    const usagePath = path.join(dir, 'dream-usage.jsonl');
    const consolidationsPath = path.join(dir, 'dream-consolidations.json');

    fs.writeFileSync(devLog, '');
    fs.writeFileSync(dlqPath, JSON.stringify({ items: [] }));
    fs.writeFileSync(usagePath, '');
    fs.writeFileSync(consolidationsPath, JSON.stringify({ proposals: [] }));

    process.env.ALETHEIA_DREAM_SIM_DB_PATH = simDb;
    process.env.ALETHEIA_DREAM_FACTORY_RUNS_LOG_PATH = runsLog;
    process.env.THEIA_DEV_LOG_PATH = devLog;
    process.env.ALETHEIA_DLQ_PATH = dlqPath;
    process.env.ALETHEIA_DREAM_USAGE_LOG_PATH = usagePath;
    process.env.ALETHEIA_CONSOLIDATIONS_PATH = consolidationsPath;

    // Run L0 dry-run on clean logs -> COMPLETED_NOOP
    const noopReceipt = runDreamFactoryDryRun({
      devLogPath: devLog,
      dlqPath,
      dreamUsageLogPath: usagePath,
      consolidationsPath,
      simDbPath: simDb,
      runsLogPath: runsLog,
      skipGitDedupe: true,
    });
    expect(noopReceipt.status).toBe('COMPLETED_NOOP');
    expect(noopReceipt.autonomy_level).toBe('L0');
    expect(noopReceipt.spend_usd).toBe(0);

    // Check GET /api/aletheia/harness/overview
    const res = await app.request('/api/aletheia/harness/overview');
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      dreamFactory: {
        autonomy_level: string;
        auto_promote_enabled: boolean;
        constitution_boundary_locked: boolean;
        nightly_budget_cap_usd: number;
        nightly_spend_usd: number;
        last_run: { status: string; verdict: string } | null;
        sim_ledger: { total_entries: number };
      };
    };
    expect(body.ok).toBe(true);
    expect(body.dreamFactory.autonomy_level).toBe('L0');
    expect(body.dreamFactory.auto_promote_enabled).toBe(false);
    expect(body.dreamFactory.constitution_boundary_locked).toBe(true);
    expect(body.dreamFactory.nightly_budget_cap_usd).toBe(0.75);
    expect(body.dreamFactory.last_run?.status).toBe('COMPLETED_NOOP');

    // Check POST /api/aletheia/harness/dream-factory/dry-run
    const dryRes = await app.request('/api/aletheia/harness/dream-factory/dry-run', {
      method: 'POST',
    });
    expect(dryRes.status).toBe(200);
    const dryBody = (await dryRes.json()) as { ok: boolean; receipt: { autonomy_level: string } };
    expect(dryBody.ok).toBe(true);
    expect(dryBody.receipt.autonomy_level).toBe('L0');
  });
});

describe('central SOUL.md invariant', () => {
  it('keeps a matching file and does not restore a backup with a different hash', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'soul-invariant-'));
    const soul = path.join(dir, 'SOUL.md');
    const backup = path.join(dir, 'SOUL.md.bak');
    const live = fs.readFileSync(SOUL_MD_PATH);
    fs.writeFileSync(soul, live);
    fs.writeFileSync(backup, 'not the approved soul\n');
    const kept = ensureSoulMdInvariant(soul, EXPECTED_SOUL_MD_SHA256, [backup]);
    expect(kept.verified).toBe(true);
    expect(kept.restored).toBe(false);
    expect(fs.readFileSync(soul)).toEqual(live);

    fs.rmSync(soul);
    const missing = ensureSoulMdInvariant(soul, EXPECTED_SOUL_MD_SHA256, [backup]);
    expect(missing.verified).toBe(false);
    expect(missing.restored).toBe(false);
    expect(fs.existsSync(soul)).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
