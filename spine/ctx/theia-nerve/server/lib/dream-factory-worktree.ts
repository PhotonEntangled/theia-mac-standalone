/**
 * Dream Factory ZTE — Stage 3: Isolated Git Worktree Builder, Disposable Sandbox,
 * & Deterministic ExecutionGatingInterlock (~60 LOC).
 *
 * - Never mutates the live checkout: creates an isolated git worktree under /srv/aletheia/worktrees/.
 * - Strips host secrets from sandbox env before running pinned checks.
 * - ExecutionGatingInterlock deterministically blocks completion until Constitution Boundary,
 *   LOC/file caps, tsc, build, targeted Vitest, and predicted_fixes[] all verify cleanly
 *   (max 3 rejections -> forced bail_out, preventing infinite loops or premature completion).
 *
 * @module
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  checkConstitutionBoundary,
  MAX_WORK_ORDER_FILES,
  MAX_WORK_ORDER_LOC,
} from './dream-factory-constitution.js';
import type { WorkOrder } from './dream-factory-coordinator.js';

export const DEFAULT_WORKTREES_DIR = '/srv/aletheia/worktrees';

export interface InterlockInput {
  workOrder: WorkOrder;
  diffFiles: string[];
  netLoc: number;
  totalExecutedChecks: number;
  previousTurnHadError: boolean;
  checksRunSinceError: number;
  tscPassed: boolean;
  buildPassed: boolean;
  vitestPassed: boolean;
  lastCheckOutput: string;
  observedFixed: string[];
}

export interface InterlockDecision {
  status: 'ALLOW_EVAL' | 'REJECT_RETRY' | 'FORCE_BAIL_OUT';
  reasons: string[];
  rejectionCount: number;
  observed_fixed: string[];
  observed_missed: string[];
}

const CRASH_SIGNATURE_RE = /\b(FAIL|UnhandledPromiseRejection|HTTP 5\d\d)\b|TS\d{4}:/;

/**
 * Deterministic ~60 LOC ExecutionGatingInterlock (arXiv:2611.18856 Appendix F.2).
 * Runs BEFORE any LLM evaluator sees the candidate patch.
 */
export class ExecutionGatingInterlock {
  private rejections = 0;
  private readonly maxRejections: number;

  constructor(maxRejections = 3) {
    this.maxRejections = maxRejections;
  }

  evaluate(input: InterlockInput): InterlockDecision {
    const reasons: string[] = [];
    const constitution = checkConstitutionBoundary({ paths: input.diffFiles });
    if (!constitution.allowedForZte) {
      reasons.push(...constitution.violations.map((v) => `CONSTITUTION_VETO: ${v.reason}`));
    }
    const maxLoc = Math.min(input.workOrder.max_loc, MAX_WORK_ORDER_LOC);
    const maxFiles = Math.min(input.workOrder.max_files, MAX_WORK_ORDER_FILES);
    if (input.netLoc > maxLoc) reasons.push(`DIFF_CAP_EXCEEDED: netLoc ${input.netLoc} > ${maxLoc}`);
    if (input.diffFiles.length > maxFiles) {
      reasons.push(`FILE_CAP_EXCEEDED: files ${input.diffFiles.length} > ${maxFiles}`);
    }
    if (input.totalExecutedChecks <= 0) {
      reasons.push('NO_CHECKS_EXECUTED: builder must run pinned checks before completion.');
    }
    if (input.previousTurnHadError && input.checksRunSinceError <= 0) {
      reasons.push('UNVERIFIED_ERROR_RECOVERY: previous turn errored with 0 checks run since.');
    }
    if (!input.tscPassed) reasons.push('TSC_FAILED: npx tsc --noEmit must pass.');
    if (!input.buildPassed) reasons.push('BUILD_FAILED: npm run build must pass.');
    if (!input.vitestPassed) reasons.push('VITEST_FAILED: targeted Vitest suite must pass.');
    if (CRASH_SIGNATURE_RE.test(input.lastCheckOutput || '')) {
      reasons.push('CRASH_SIGNATURE_DETECTED: last check output contains active error/FAIL markers.');
    }

    const observedSet = new Set(input.observedFixed.map((s) => s.trim()).filter(Boolean));
    const observedFixed = input.workOrder.predicted_fixes.filter((p) => observedSet.has(p));
    const observedMissed = input.workOrder.predicted_fixes.filter((p) => !observedSet.has(p));
    if (observedMissed.length > 0) {
      reasons.push(`PREDICTED_FIXES_UNVERIFIED: missed [${observedMissed.join(', ')}]`);
    }

    if (reasons.length === 0) {
      return {
        status: 'ALLOW_EVAL',
        reasons: [],
        rejectionCount: this.rejections,
        observed_fixed: observedFixed,
        observed_missed: [],
      };
    }

    this.rejections += 1;
    return {
      status: this.rejections >= this.maxRejections ? 'FORCE_BAIL_OUT' : 'REJECT_RETRY',
      reasons,
      rejectionCount: this.rejections,
      observed_fixed: observedFixed,
      observed_missed: observedMissed,
    };
  }
}

export interface IsolatedWorktreeHandle {
  repoDir: string;
  worktreePath: string;
  branchName: string;
  baseSha: string;
}

export function buildScrubbedSandboxEnv(): Record<string, string> {
  return {
    PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
    HOME: '/tmp',
    NODE_ENV: 'test',
    ALETHEIA_DREAM_SANDBOX: '1',
    NO_NETWORK: '1',
  };
}

export function createIsolatedWorktree(params: {
  repoDir: string;
  runId: string;
  slot: string;
  worktreesRoot?: string;
}): IsolatedWorktreeHandle {
  const root = params.worktreesRoot ?? DEFAULT_WORKTREES_DIR;
  if (!fs.existsSync(root)) {
    fs.mkdirSync(root, { recursive: true });
  }
  const safeRun = params.runId.replace(/[^a-zA-Z0-9_-]/g, '');
  const safeSlot = params.slot.replace(/[^a-zA-Z0-9_-]/g, '');
  const worktreePath = path.join(root, `dream-${safeRun}-${safeSlot}`);
  const branchName = `dream/work-${safeRun}-${safeSlot}`;

  const baseSha = execFileSync('git', ['-C', params.repoDir, 'rev-parse', 'HEAD'], {
    encoding: 'utf8',
    timeout: 5000,
  }).trim();

  if (fs.existsSync(worktreePath)) {
    fs.rmSync(worktreePath, { recursive: true, force: true });
  }
  execFileSync(
    'git',
    ['-C', params.repoDir, 'worktree', 'add', '-B', branchName, worktreePath, baseSha],
    { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] },
  );

  return { repoDir: params.repoDir, worktreePath, branchName, baseSha };
}

export function inspectWorktreeDiff(handle: IsolatedWorktreeHandle): {
  diffFiles: string[];
  netLoc: number;
  rawDiff: string;
} {
  const nameOnly = execFileSync(
    'git',
    ['-C', handle.worktreePath, 'diff', '--name-only', handle.baseSha],
    { encoding: 'utf8', timeout: 5000 },
  )
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  const numstat = execFileSync(
    'git',
    ['-C', handle.worktreePath, 'diff', '--numstat', handle.baseSha],
    { encoding: 'utf8', timeout: 5000 },
  )
    .split(/\r?\n/)
    .filter(Boolean);

  let netLoc = 0;
  for (const line of numstat) {
    const [addedRaw, deletedRaw] = line.split('\t');
    const added = Number(addedRaw);
    const deleted = Number(deletedRaw);
    if (Number.isFinite(added)) netLoc += added;
    if (Number.isFinite(deleted)) netLoc += deleted;
  }

  const rawDiff = execFileSync('git', ['-C', handle.worktreePath, 'diff', handle.baseSha], {
    encoding: 'utf8',
    timeout: 5000,
    maxBuffer: 1024 * 1024,
  });

  return { diffFiles: nameOnly, netLoc, rawDiff };
}

export function runBoundedSandboxCommand(params: {
  worktreePath: string;
  command: string;
  args: string[];
  timeoutMs?: number;
}): { ok: boolean; exitCode: number; output: string } {
  try {
    const stdout = execFileSync(params.command, params.args, {
      cwd: params.worktreePath,
      env: buildScrubbedSandboxEnv(),
      encoding: 'utf8',
      timeout: params.timeoutMs ?? 60_000,
      maxBuffer: 2 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, exitCode: 0, output: stdout.slice(-4096) };
  } catch (err: unknown) {
    const e = err as { status?: number; stdout?: string; stderr?: string; message?: string };
    const combined = `${e.stdout || ''}\n${e.stderr || ''}\n${e.message || ''}`.trim();
    return {
      ok: false,
      exitCode: typeof e.status === 'number' ? e.status : 1,
      output: combined.slice(-4096),
    };
  }
}

export function cleanupIsolatedWorktree(handle: IsolatedWorktreeHandle): void {
  try {
    execFileSync(
      'git',
      ['-C', handle.repoDir, 'worktree', 'remove', '--force', handle.worktreePath],
      { encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] },
    );
  } catch {
    if (fs.existsSync(handle.worktreePath)) {
      fs.rmSync(handle.worktreePath, { recursive: true, force: true });
    }
  }
  try {
    execFileSync('git', ['-C', handle.repoDir, 'worktree', 'prune'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    // non-fatal
  }
  try {
    execFileSync('git', ['-C', handle.repoDir, 'branch', '-D', handle.branchName], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    // non-fatal
  }
}
