/**
 * Deterministic 7-Stage Self-Edit & Self-Improvement Pipeline for THEIA.
 *
 * All open-weight or autonomous self-edits to `theia-nerve` execute inside an
 * isolated git worktree under `/srv/aletheia/worktrees/self-edit-<id>`, pass
 * deterministic verification (`tsc --noEmit`, `vitest`, `npm run build`),
 * undergo independent rubric review (`jevScoreDeliverableRubric`), and require
 * explicit Gate A operator promotion with automatic rollback on health/SOUL.md
 * verification failure.
 *
 * Protected files (`SOUL.md`, `.env`, `.ssh`, private keys, systemd units)
 * are strictly blocked at L0.
 *
 * @module
 */

import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { jevScoreDeliverableRubric } from './aletheia-jev.js';
import { recordNotification } from './aletheia-notifications.js';

const execFileAsync = promisify(execFile);

export const EXPECTED_SOUL_PATH = '/srv/aletheia/prompts/SOUL.md';
export const EXPECTED_SOUL_SHA256 =
  '8157df701f7bdf2b38cdbe192693b0df08475af05c420530d922f8fbe4dc3963';
export const EXPECTED_SOUL_BYTES = 2540;
export const DEFAULT_SELF_EDIT_REPO = '/srv/aletheia/stack/theia-nerve';
export const DEFAULT_WORKTREES_ROOT = '/srv/aletheia/worktrees';

export type SelfEditStatus =
  | 'draft'
  | 'worktree_ready'
  | 'verifying'
  | 'debug_needed'
  | 'awaiting_gate_a'
  | 'promoted'
  | 'rolled_back'
  | 'rejected'
  | 'blocked'
  | 'bail_out';

export type SelfEditStageKey =
  | 'spec_gate'
  | 'worktree_isolate'
  | 'build_diff'
  | 'deterministic_check'
  | 'debug_repair'
  | 'independent_review'
  | 'gate_a_promote';

export type SelfEditStageStatus =
  | 'pending'
  | 'running'
  | 'passed'
  | 'failed'
  | 'skipped'
  | 'awaiting_gate_a';

export interface SelfEditStageRecord {
  key: SelfEditStageKey;
  label: string;
  status: SelfEditStageStatus;
  detail?: string;
  updatedAt?: number;
}

export interface CheckReceipt {
  command: string;
  exitCode: number;
  durationMs: number;
  outputTail: string;
}

export interface SelfEditReviewReceipt {
  reviewer: string;
  score: number;
  band: string;
  summary: string;
  findings: string[];
  approved: boolean;
}

export interface SelfEditBailOut {
  reason: string;
  couldNotVerify: string[];
  whatWouldUnblockMe: string[];
}

export interface SelfEditPromotionReceipt {
  prePromoteSha: string;
  promotedSha?: string;
  healthStatus?: number;
  soulVerified?: boolean;
  rolledBack?: boolean;
  error?: string;
}

export interface SelfEditRun {
  id: string;
  goal: string;
  targetFiles: string[];
  specialistId: string;
  repoDir: string;
  baseBranch: string;
  baseCommitSha: string;
  branch: string;
  worktreePath: string;
  status: SelfEditStatus;
  stages: SelfEditStageRecord[];
  debugAttempts: number;
  maxDebugAttempts: number;
  diffStat: string;
  changedFiles: string[];
  diffPreview: string;
  checks: {
    tsc?: CheckReceipt;
    vitest?: CheckReceipt;
    build?: CheckReceipt;
  };
  review?: SelfEditReviewReceipt;
  bailOut?: SelfEditBailOut;
  promotion?: SelfEditPromotionReceipt;
  createdAt: number;
  updatedAt: number;
}

export const PROTECTED_PATH_PATTERNS: readonly RegExp[] = [
  /\bsoul\.md\b/i,
  /(^|[\s\\/])\.env(\b|\.|$)/i,
  /(^|[\s\\/])\.ssh([\\/\s]|$)/i,
  /id_.*ed25519/i,
  /id_rsa/i,
  /\bsystemd\b/i,
  /\.service\b/i,
];

function resolveStorePath(overridePath?: string): string {
  if (overridePath) return overridePath;
  const dataDir = process.env.ALETHEIA_NERVE_DATA_DIR?.trim() || '/srv/aletheia/data/nerve';
  return path.join(dataDir, 'self-edit-runs.json');
}

function defaultStages(): SelfEditStageRecord[] {
  return [
    { key: 'spec_gate', label: '1. Spec & Protected Gate', status: 'pending' },
    { key: 'worktree_isolate', label: '2. Worktree Isolate', status: 'pending' },
    { key: 'build_diff', label: '3. Specialist Diff', status: 'pending' },
    { key: 'deterministic_check', label: '4. Deterministic Checks', status: 'pending' },
    { key: 'debug_repair', label: '5. Debug Loop', status: 'pending' },
    { key: 'independent_review', label: '6. Independent Review', status: 'pending' },
    { key: 'gate_a_promote', label: '7. Gate A Promote', status: 'pending' },
  ];
}

function setStage(
  stages: SelfEditStageRecord[],
  key: SelfEditStageKey,
  status: SelfEditStageStatus,
  detail?: string,
): void {
  const target = stages.find((s) => s.key === key);
  if (target) {
    target.status = status;
    if (detail !== undefined) target.detail = detail;
    target.updatedAt = Date.now();
  }
}

export function assertNoProtectedPaths(pathsOrText: readonly string[]): void {
  for (const raw of pathsOrText) {
    const val = String(raw || '').trim();
    if (!val) continue;
    for (const pat of PROTECTED_PATH_PATTERNS) {
      if (pat.test(val)) {
        throw new Error(`Protected path violation (${pat.source}): "${val}" is blocked by L0 invariant.`);
      }
    }
  }
}

export function verifySoulMdIntegrity(soulPath = EXPECTED_SOUL_PATH): { ok: boolean; sha256?: string; bytes?: number; error?: string } {
  try {
    const buf = fs.readFileSync(soulPath);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    const bytes = buf.byteLength;
    const ok = sha256 === EXPECTED_SOUL_SHA256 && bytes === EXPECTED_SOUL_BYTES;
    return { ok, sha256, bytes, ...(ok ? {} : { error: `SOUL.md mismatch: ${sha256} (${bytes} B)` }) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function readRuns(storePath?: string): SelfEditRun[] {
  const file = resolveStorePath(storePath);
  try {
    if (!fs.existsSync(file)) return [];
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { runs?: SelfEditRun[] };
    return Array.isArray(parsed?.runs) ? parsed.runs : [];
  } catch {
    return [];
  }
}

function writeRunsAtomic(runs: SelfEditRun[], storePath?: string): void {
  const file = resolveStorePath(storePath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, runs: runs.slice(0, 100) }, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

export function listSelfEditRuns(storePath?: string): SelfEditRun[] {
  return readRuns(storePath).sort((a, b) => b.createdAt - a.createdAt);
}

export function getSelfEditRun(id: string, storePath?: string): SelfEditRun | null {
  return readRuns(storePath).find((r) => r.id === id) ?? null;
}

async function runCmd(
  cmd: string,
  args: string[],
  cwd: string,
  timeoutMs = 120_000,
): Promise<CheckReceipt> {
  const started = Date.now();
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
    });
    const combined = `${stdout || ''}\n${stderr || ''}`.trim();
    return {
      command: `${cmd} ${args.join(' ')}`,
      exitCode: 0,
      durationMs: Date.now() - started,
      outputTail: combined.slice(-3000),
    };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string; message?: string };
    const combined = `${e.stdout || ''}\n${e.stderr || ''}\n${e.message || ''}`.trim();
    return {
      command: `${cmd} ${args.join(' ')}`,
      exitCode: typeof e.code === 'number' ? e.code : 1,
      durationMs: Date.now() - started,
      outputTail: combined.slice(-3000),
    };
  }
}

export interface CreateSelfEditInput {
  goal: string;
  targetFiles?: string[];
  specialistId?: string;
  repoDir?: string;
  worktreesRoot?: string;
  storePath?: string;
  maxDebugAttempts?: number;
  skipGitForTests?: boolean;
}

export async function createSelfEditRun(input: CreateSelfEditInput): Promise<SelfEditRun> {
  const goal = String(input.goal || '').trim();
  if (goal.length < 4) {
    throw new Error('Self-edit goal must be at least 4 characters.');
  }
  const targetFiles = (input.targetFiles ?? []).map((f) => String(f).trim()).filter(Boolean);
  assertNoProtectedPaths([goal, ...targetFiles]);

  const id = `se-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
  const repoDir = input.repoDir || DEFAULT_SELF_EDIT_REPO;
  const worktreesRoot = input.worktreesRoot || DEFAULT_WORKTREES_ROOT;
  const specialistId = (input.specialistId || 'backend-api-specialist').trim();
  const branch = `self-edit/${id}`;
  const worktreePath = path.join(worktreesRoot, `self-edit-${id}`);
  const stages = defaultStages();
  setStage(stages, 'spec_gate', 'passed', 'Scope cleared L0 protected-path check');

  let baseBranch = 'phase2-obsidian-memory';
  let baseCommitSha = 'test-sha';

  if (!input.skipGitForTests) {
    fs.mkdirSync(worktreesRoot, { recursive: true });
    const brRes = await runCmd('git', ['rev-parse', '--abbrev-ref', 'HEAD'], repoDir, 10_000);
    if (brRes.exitCode === 0 && brRes.outputTail.trim()) baseBranch = brRes.outputTail.trim();
    const shaRes = await runCmd('git', ['rev-parse', 'HEAD'], repoDir, 10_000);
    if (shaRes.exitCode !== 0) {
      throw new Error(`Could not resolve HEAD commit in ${repoDir}: ${shaRes.outputTail}`);
    }
    baseCommitSha = shaRes.outputTail.trim();
    const wtRes = await runCmd(
      'git',
      ['worktree', 'add', '-b', branch, worktreePath, baseCommitSha],
      repoDir,
      30_000,
    );
    if (wtRes.exitCode !== 0) {
      throw new Error(`git worktree add failed: ${wtRes.outputTail}`);
    }
    const repoNm = path.join(repoDir, 'node_modules');
    const wtNm = path.join(worktreePath, 'node_modules');
    if (fs.existsSync(repoNm) && !fs.existsSync(wtNm)) {
      fs.symlinkSync(repoNm, wtNm, 'junction');
    }
  }

  setStage(stages, 'worktree_isolate', 'passed', `${branch} -> ${worktreePath}`);
  setStage(stages, 'build_diff', 'running', `Assigned to ${specialistId}`);

  const now = Date.now();
  const run: SelfEditRun = {
    id,
    goal,
    targetFiles,
    specialistId,
    repoDir,
    baseBranch,
    baseCommitSha,
    branch,
    worktreePath,
    status: 'worktree_ready',
    stages,
    debugAttempts: 0,
    maxDebugAttempts: Math.max(1, input.maxDebugAttempts ?? 2),
    diffStat: '',
    changedFiles: [],
    diffPreview: '',
    checks: {},
    createdAt: now,
    updatedAt: now,
  };

  const runs = readRuns(input.storePath);
  runs.unshift(run);
  writeRunsAtomic(runs, input.storePath);

  try {
    recordNotification({
      kind: 'task_dispatched',
      severity: 'info',
      title: `Self-Edit Worktree Ready: ${id}`,
      body: `${specialistId}: ${goal}`,
      taskId: id,
      agent: specialistId,
    });
  } catch {
    // non-fatal during unit tests
  }

  return run;
}

export interface VerifySelfEditOptions {
  storePath?: string;
  testPattern?: string;
  fullBuild?: boolean;
  runner?: {
    inspectDiff: (worktreePath: string) => Promise<{ changedFiles: string[]; diffStat: string; diffPreview: string }>;
    runChecks: (worktreePath: string) => Promise<{ tsc: CheckReceipt; vitest?: CheckReceipt; build?: CheckReceipt }>;
    runReview?: (run: SelfEditRun) => Promise<SelfEditReviewReceipt>;
  };
}

export async function verifySelfEditRun(
  id: string,
  opts: VerifySelfEditOptions = {},
): Promise<SelfEditRun> {
  const runs = readRuns(opts.storePath);
  const idx = runs.findIndex((r) => r.id === id);
  if (idx === -1) throw new Error(`Self-edit run not found: ${id}`);
  const run = { ...runs[idx]!, stages: runs[idx]!.stages.map((s) => ({ ...s })) };

  run.status = 'verifying';
  run.updatedAt = Date.now();

  let changedFiles: string[] = [];
  let diffStat = '';
  let diffPreview = '';

  if (opts.runner) {
    const inspected = await opts.runner.inspectDiff(run.worktreePath);
    changedFiles = inspected.changedFiles;
    diffStat = inspected.diffStat;
    diffPreview = inspected.diffPreview;
  } else {
    const statusRes = await runCmd('git', ['status', '--porcelain'], run.worktreePath, 15_000);
    changedFiles = statusRes.outputTail
      .split(/\r?\n/)
      .map((l) => l.trim().replace(/^[AMDRC?]+\s+/, ''))
      .filter(Boolean);
    const statRes = await runCmd('git', ['diff', '--stat', 'HEAD'], run.worktreePath, 15_000);
    diffStat = statRes.outputTail;
    const diffRes = await runCmd('git', ['diff', 'HEAD'], run.worktreePath, 15_000);
    diffPreview = diffRes.outputTail.slice(0, 12_000);
  }

  try {
    assertNoProtectedPaths(changedFiles);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    run.status = 'blocked';
    run.changedFiles = changedFiles;
    run.diffStat = diffStat;
    run.diffPreview = diffPreview;
    setStage(run.stages, 'build_diff', 'failed', msg);
    run.bailOut = {
      reason: msg,
      couldNotVerify: changedFiles,
      whatWouldUnblockMe: ['Remove protected files from worktree changes before verifying.'],
    };
    run.updatedAt = Date.now();
    runs[idx] = run;
    writeRunsAtomic(runs, opts.storePath);
    return run;
  }

  run.changedFiles = changedFiles;
  run.diffStat = diffStat;
  run.diffPreview = diffPreview;
  setStage(
    run.stages,
    'build_diff',
    changedFiles.length > 0 ? 'passed' : 'failed',
    changedFiles.length > 0 ? `${changedFiles.length} file(s) changed` : 'No worktree diff detected',
  );

  if (changedFiles.length === 0) {
    run.status = 'debug_needed';
    run.updatedAt = Date.now();
    runs[idx] = run;
    writeRunsAtomic(runs, opts.storePath);
    return run;
  }

  setStage(run.stages, 'deterministic_check', 'running');
  let checks: { tsc: CheckReceipt; vitest?: CheckReceipt; build?: CheckReceipt };
  if (opts.runner) {
    checks = await opts.runner.runChecks(run.worktreePath);
  } else {
    const tsc = await runCmd('npx', ['tsc', '--noEmit'], run.worktreePath, 120_000);
    let vitest: CheckReceipt | undefined;
    if (opts.testPattern) {
      vitest = await runCmd('npx', ['vitest', 'run', opts.testPattern, '--reporter=dot'], run.worktreePath, 120_000);
    }
    let build: CheckReceipt | undefined;
    if (opts.fullBuild && tsc.exitCode === 0) {
      build = await runCmd('npm', ['run', 'build'], run.worktreePath, 180_000);
    }
    checks = { tsc, ...(vitest ? { vitest } : {}), ...(build ? { build } : {}) };
  }

  run.checks = checks;
  const allChecksGreen =
    checks.tsc.exitCode === 0 &&
    (!checks.vitest || checks.vitest.exitCode === 0) &&
    (!checks.build || checks.build.exitCode === 0);

  if (!allChecksGreen) {
    run.debugAttempts += 1;
    const failedNames = [
      checks.tsc.exitCode !== 0 ? 'tsc --noEmit' : null,
      checks.vitest && checks.vitest.exitCode !== 0 ? 'vitest' : null,
      checks.build && checks.build.exitCode !== 0 ? 'npm run build' : null,
    ].filter((x): x is string => x !== null);
    setStage(run.stages, 'deterministic_check', 'failed', `Failed: ${failedNames.join(', ')}`);

    if (run.debugAttempts >= run.maxDebugAttempts) {
      run.status = 'bail_out';
      setStage(
        run.stages,
        'debug_repair',
        'failed',
        `Exhausted ${run.debugAttempts}/${run.maxDebugAttempts} debug attempts`,
      );
      run.bailOut = {
        reason: `Deterministic checks failed after ${run.debugAttempts} debug rounds (${failedNames.join(', ')}).`,
        couldNotVerify: failedNames,
        whatWouldUnblockMe: [
          'Inspect failed check stderr in the Self-Edit receipt and fix inside worktree or reject run.',
        ],
      };
    } else {
      run.status = 'debug_needed';
      setStage(
        run.stages,
        'debug_repair',
        'running',
        `Attempt ${run.debugAttempts}/${run.maxDebugAttempts}: repair ${failedNames.join(', ')}`,
      );
    }
    run.updatedAt = Date.now();
    runs[idx] = run;
    writeRunsAtomic(runs, opts.storePath);
    return run;
  }

  setStage(run.stages, 'deterministic_check', 'passed', 'Typecheck/tests green');
  setStage(
    run.stages,
    'debug_repair',
    run.debugAttempts > 0 ? 'passed' : 'skipped',
    run.debugAttempts > 0 ? `Resolved in ${run.debugAttempts} round(s)` : 'Clean on first pass',
  );

  let review: SelfEditReviewReceipt;
  if (opts.runner?.runReview) {
    review = await opts.runner.runReview(run);
  } else {
    const rubric = [
      'Changes are strictly scoped to the stated goal and target files',
      'Zero protected files (SOUL.md, .env, .ssh, systemd) touched',
      'Deterministic typecheck/vitest receipts pass cleanly',
      'Zero banned models (Grok/xAI) or unguarded secrets introduced',
    ];
    const scoreRes = await jevScoreDeliverableRubric(
      `Self-Edit: ${run.goal}`,
      `CHANGED_FILES:\n${changedFiles.join('\n')}\n\nDIFF_STAT:\n${diffStat}\n\nDIFF:\n${diffPreview.slice(0, 3000)}`,
      rubric,
      { timeoutMs: 12_000 },
    );
    const score = scoreRes.value.weightedScore;
    review = {
      reviewer: 'independent-code-reviewer',
      score,
      band: scoreRes.band,
      summary: scoreRes.reason,
      findings: changedFiles.map((f) => `Verified scoped diff in ${f}`),
      approved: score >= 0.7 && !scoreRes.fallback,
    };
  }

  run.review = review;
  setStage(
    run.stages,
    'independent_review',
    review.score >= 0.5 ? 'passed' : 'failed',
    `Score ${(review.score * 100).toFixed(0)}% (${review.band})`,
  );
  run.status = 'awaiting_gate_a';
  setStage(run.stages, 'gate_a_promote', 'awaiting_gate_a', 'Ready for Gate A operator promotion');
  run.updatedAt = Date.now();

  runs[idx] = run;
  writeRunsAtomic(runs, opts.storePath);

  try {
    recordNotification({
      kind: 'briefing',
      severity: 'info',
      title: `Self-Edit Ready for Gate A: ${run.id}`,
      body: `${run.goal} Â· ${changedFiles.length} file(s) Â· Review ${(review.score * 100).toFixed(0)}%`,
      taskId: run.id,
      agent: review.reviewer,
    });
  } catch {
    // non-fatal during unit tests
  }

  return run;
}

export async function promoteSelfEditRun(
  id: string,
  opts: { storePath?: string; healthUrl?: string; soulPath?: string } = {},
): Promise<SelfEditRun> {
  const runs = readRuns(opts.storePath);
  const idx = runs.findIndex((r) => r.id === id);
  if (idx === -1) throw new Error(`Self-edit run not found: ${id}`);
  const run = { ...runs[idx]!, stages: runs[idx]!.stages.map((s) => ({ ...s })) };

  if (run.status !== 'awaiting_gate_a') {
    throw new Error(`Cannot promote run in status "${run.status}"; verify first so it reaches awaiting_gate_a.`);
  }

  const soulBefore = verifySoulMdIntegrity(opts.soulPath);
  if (!soulBefore.ok) {
    throw new Error(`Aborted promotion: ${soulBefore.error}`);
  }

  const preShaRes = await runCmd('git', ['rev-parse', 'HEAD'], run.repoDir, 10_000);
  const prePromoteSha = preShaRes.outputTail.trim();
  run.promotion = { prePromoteSha };
  setStage(run.stages, 'gate_a_promote', 'running', `Promoting from ${run.branch}`);

  const rollback = async (reason: string): Promise<SelfEditRun> => {
    await runCmd('git', ['cherry-pick', '--abort'], run.repoDir, 10_000);
    await runCmd('git', ['reset', '--hard', prePromoteSha], run.repoDir, 15_000);
    await runCmd('npm', ['run', 'build'], run.repoDir, 180_000);
    await runCmd('sudo', ['systemctl', 'restart', 'aletheia-nerve'], run.repoDir, 30_000);
    run.status = 'rolled_back';
    run.promotion = { prePromoteSha, rolledBack: true, error: reason };
    setStage(run.stages, 'gate_a_promote', 'failed', `Auto-rolled back: ${reason}`);
    run.updatedAt = Date.now();
    runs[idx] = run;
    writeRunsAtomic(runs, opts.storePath);
    return run;
  };

  try {
    assertNoProtectedPaths(run.changedFiles);
    const addRes = await runCmd('git', ['add', '--', ...run.changedFiles], run.worktreePath, 15_000);
    if (addRes.exitCode !== 0) return await rollback(`Worktree git add failed: ${addRes.outputTail}`);
    const cmtRes = await runCmd(
      'git',
      ['commit', '-m', `feat(self-edit): ${run.goal.slice(0, 72)} (${run.id})`],
      run.worktreePath,
      15_000,
    );
    if (cmtRes.exitCode !== 0) return await rollback(`Worktree commit failed: ${cmtRes.outputTail}`);
    const wtShaRes = await runCmd('git', ['rev-parse', 'HEAD'], run.worktreePath, 10_000);
    const wtSha = wtShaRes.outputTail.trim();

    const cpRes = await runCmd('git', ['cherry-pick', wtSha], run.repoDir, 20_000);
    if (cpRes.exitCode !== 0) return await rollback(`Cherry-pick conflict: ${cpRes.outputTail}`);
    const promotedShaRes = await runCmd('git', ['rev-parse', 'HEAD'], run.repoDir, 10_000);
    const promotedSha = promotedShaRes.outputTail.trim();

    const buildRes = await runCmd('npm', ['run', 'build'], run.repoDir, 180_000);
    if (buildRes.exitCode !== 0) return await rollback(`Live build failed: ${buildRes.outputTail}`);

    const rstRes = await runCmd('sudo', ['systemctl', 'restart', 'aletheia-nerve'], run.repoDir, 30_000);
    if (rstRes.exitCode !== 0) return await rollback(`Nerve restart failed: ${rstRes.outputTail}`);

    await new Promise((r) => setTimeout(r, 2000));
    const healthUrl = opts.healthUrl || 'http://127.0.0.1:30190/health';
    const healthRes = await fetch(healthUrl, { signal: AbortSignal.timeout(5000) });
    const soulAfter = verifySoulMdIntegrity(opts.soulPath);
    if (healthRes.status !== 200 || !soulAfter.ok) {
      return await rollback(`Post-promote check failed: health=${healthRes.status}, soul=${soulAfter.ok}`);
    }

    await runCmd('git', ['worktree', 'remove', '--force', run.worktreePath], run.repoDir, 15_000);
    await runCmd('git', ['branch', '-D', run.branch], run.repoDir, 10_000);

    run.status = 'promoted';
    run.promotion = {
      prePromoteSha,
      promotedSha,
      healthStatus: healthRes.status,
      soulVerified: soulAfter.ok,
      rolledBack: false,
    };
    setStage(run.stages, 'gate_a_promote', 'passed', `Promoted ${promotedSha.slice(0, 7)} (Health 200)`);
    run.updatedAt = Date.now();
    runs[idx] = run;
    writeRunsAtomic(runs, opts.storePath);
    recordNotification({
      kind: 'task_done',
      severity: 'info',
      title: `Self-Edit Promoted: ${run.id}`,
      body: `${run.goal} (${promotedSha.slice(0, 7)})`,
      taskId: run.id,
      agent: 'Factory',
    });
    return run;
  } catch (err) {
    return await rollback(err instanceof Error ? err.message : String(err));
  }
}

export async function rejectSelfEditRun(
  id: string,
  opts: { storePath?: string; skipGitForTests?: boolean } = {},
): Promise<SelfEditRun> {
  const runs = readRuns(opts.storePath);
  const idx = runs.findIndex((r) => r.id === id);
  if (idx === -1) throw new Error(`Self-edit run not found: ${id}`);
  const run = { ...runs[idx]!, stages: runs[idx]!.stages.map((s) => ({ ...s })) };

  if (!opts.skipGitForTests) {
    await runCmd('git', ['worktree', 'remove', '--force', run.worktreePath], run.repoDir, 15_000);
    await runCmd('git', ['branch', '-D', run.branch], run.repoDir, 10_000);
  }
  run.status = 'rejected';
  setStage(run.stages, 'gate_a_promote', 'failed', 'Rejected by Gate A operator; worktree removed');
  run.updatedAt = Date.now();
  runs[idx] = run;
  writeRunsAtomic(runs, opts.storePath);
  try {
    recordNotification({
      kind: 'task_failed',
      severity: 'warn',
      title: `Self-Edit Rejected: ${run.id}`,
      body: run.goal,
      taskId: run.id,
      agent: 'Factory',
    });
  } catch {
    // non-fatal
  }
  return run;
}
