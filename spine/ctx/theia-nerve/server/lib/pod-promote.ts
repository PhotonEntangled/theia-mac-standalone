/**
 * Typed Pod Worktree Promotion Service.
 *
 * Replaces fragile raw bash merge/deploy loops with a deterministic, Gate-A-aware
 * promotion flow: verifies clean worktree state, checks Stage 3 readiness unless
 * forced, promotes `theia-nerve` commits + runs `npm run build`, isolates external
 * repo changes onto a local `pod/<podId>` review branch, or (when `pushToMain: true`)
 * enforces deterministic readiness checks before landing & pushing to `main` with
 * bounded auto-fix dispatch on failure.
 *
 * @module
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { recordNotification } from './aletheia-notifications.js';
import { isModelBanned } from './openrouter-pricing.js';
import { NERVE_CONTRACT_ROOT } from './aletheia-worker-fs.js';
import { getKanbanStore } from './kanban-store.js';

const POD_ID_RE = /^[a-zA-Z0-9_-]{3,80}$/;

const SECRET_FILE_RE =
  /(?:^|\/)(?:\.env(?:\.[^/]*)?|credentials\.json|secrets\.[^/]+|id_(?:rsa|ed25519|ecdsa))$|\.(?:pem|key|p12|pfx)$/i;

const GUARD_FILE_ALLOW_RE =
  /(?:openrouter-pricing|aletheia-gateway|aletheia-security|kanban-verifier|pod-promote|dream-factory-constitution)\.ts$|\.(?:test|spec)\.[cm]?[jt]sx?$/i;

export interface ReadinessCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface AutoFixDispatchContext {
  podId: string;
  targetRepo: string;
  failedChecks: string[];
  nextFixRound: number;
}

export interface PromotePodOptions {
  podId: string;
  force?: boolean;
  skipBuild?: boolean;
  pushToMain?: boolean;
  autoFixOnFail?: boolean;
  maxAutoFixRounds?: number;
  fixRound?: number;
  skipPush?: boolean;
  worktreesRoot?: string;
  nerveRepo?: string;
  externalReposRoot?: string;
  targetRepoOverride?: string;
  stage3ResultText?: string;
  onAutoFixDispatch?: (ctx: AutoFixDispatchContext) => Promise<{ taskId?: string }>;
}

export interface PromotePodResult {
  ok: boolean;
  podId: string;
  targetRepo?: string;
  branch?: string;
  commits?: string[];
  built?: boolean;
  restartRequired?: boolean;
  blockedByGateA?: boolean;
  pushedToMain?: boolean;
  blockedByReadiness?: boolean;
  readinessChecks?: ReadinessCheck[];
  failedChecks?: string[];
  autoFixDispatched?: boolean;
  fixTaskId?: string;
  worktreeCleaned?: boolean;
  note?: string;
  error?: string;
}

function cleanupPromotedWorktree(targetRepo: string, worktreeDir: string): boolean {
  try {
    if (!fs.existsSync(worktreeDir)) return true;
    runCmd('git', ['worktree', 'remove', '--force', worktreeDir], targetRepo, 15_000);
    runCmd('git', ['worktree', 'prune'], targetRepo, 10_000);
    if (fs.existsSync(worktreeDir)) {
      fs.rmSync(worktreeDir, { recursive: true, force: true });
    }
    return !fs.existsSync(worktreeDir);
  } catch {
    return false;
  }
}

function runCmd(
  cmd: string,
  args: string[],
  cwd: string,
  timeoutMs = 60_000,
): { ok: boolean; status: number | null; stdout: string; stderr: string } {
  const res = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: timeoutMs });
  return {
    ok: res.status === 0,
    status: res.status,
    stdout: (res.stdout || '').trim(),
    stderr: (res.stderr || '').trim(),
  };
}

function readPackageName(repoDir: string): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(repoDir, 'package.json'), 'utf8')) as { name?: unknown };
    return typeof pkg.name === 'string' ? pkg.name.trim() : '';
  } catch {
    return '';
  }
}

function resolveTargetRepo(
  worktreeDir: string,
  nerveRepo: string,
  externalReposRoot: string,
  override?: string,
): { targetRepo: string; isSelfNerve: boolean } | null {
  if (override?.trim()) {
    const resolved = path.resolve(override.trim());
    return {
      targetRepo: resolved,
      isSelfNerve: resolved === path.resolve(nerveRepo),
    };
  }
  const pkgName = readPackageName(worktreeDir);
  const remoteRes = runCmd('git', ['remote', 'get-url', 'origin'], worktreeDir, 10_000);
  const originUrl = remoteRes.ok ? remoteRes.stdout : '';
  const originBase = originUrl.split(/[\\/]/).pop()?.replace(/\.git$/i, '') || '';

  if (pkgName === 'openclaw-nerve' || /theia-nerve/i.test(originUrl)) {
    if (fs.existsSync(path.join(nerveRepo, '.git'))) {
      return { targetRepo: nerveRepo, isSelfNerve: true };
    }
  }

  if (externalReposRoot && fs.existsSync(externalReposRoot)) {
    try {
      for (const entry of fs.readdirSync(externalReposRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const candidate = path.join(externalReposRoot, entry.name);
        if (!fs.existsSync(path.join(candidate, '.git'))) continue;
        if (
          (originBase && entry.name.toLowerCase() === originBase.toLowerCase()) ||
          (pkgName && readPackageName(candidate) === pkgName)
        ) {
          return { targetRepo: candidate, isSelfNerve: false };
        }
      }
    } catch {
      // ignore unreadable external root
    }
  }

  return null;
}

async function resolveStage3Result(podId: string, provided?: string): Promise<string> {
  if (typeof provided === 'string') return provided;
  try {
    const { items } = await getKanbanStore().listTasks({ limit: 300 });
    const stage3 = items.find((t) => t.podId === podId && t.stageOrder === 3);
    return stage3?.result || '';
  } catch {
    return '';
  }
}

export function evaluateMainPushReadiness(params: {
  worktreeDir: string;
  targetRepo: string;
  stage3ResultText: string;
  commits: string[];
  force?: boolean;
}): { ok: boolean; checks: ReadinessCheck[] } {
  const { worktreeDir, targetRepo, stage3ResultText, commits, force } = params;
  const checks: ReadinessCheck[] = [];

  // 1. clean_worktree
  const wtStatus = runCmd('git', ['status', '--porcelain'], worktreeDir, 15_000);
  const cleanWt = wtStatus.ok && wtStatus.stdout.length === 0 && commits.length > 0;
  checks.push({
    name: 'clean_worktree',
    ok: cleanWt,
    detail: cleanWt
      ? `${commits.length} clean commit(s) ready`
      : wtStatus.stdout.length > 0
        ? 'Pod worktree has uncommitted changes'
        : 'Pod worktree has 0 commits ahead of main',
  });

  // 2. stage3_gate_a
  const gateFailed = /GATE A READINESS:\s*FAILED/i.test(stage3ResultText);
  const bailOutHit = /"status"\s*:\s*"bail_out"|\bbail_out\b/i.test(stage3ResultText);
  const gateOk = Boolean(force) || (!gateFailed && !bailOutHit);
  checks.push({
    name: 'stage3_gate_a',
    ok: gateOk,
    detail: gateOk
      ? 'Stage 3 Gate A clear (no failure or bail_out)'
      : gateFailed
        ? 'Stage 3 reported GATE A READINESS: FAILED'
        : 'Stage 3 output contains a bail_out blocker',
  });

  // 3. no_secret_files (diff target HEAD..FETCH_HEAD inside targetRepo)
  const diffFilesRes = runCmd('git', ['diff', '--name-only', 'HEAD..FETCH_HEAD'], targetRepo, 15_000);
  const changedFiles = diffFilesRes.ok
    ? diffFilesRes.stdout.split(/\r?\n/).map((f) => f.trim()).filter(Boolean)
    : [];
  const secretHits = changedFiles.filter((f) => SECRET_FILE_RE.test(f));
  checks.push({
    name: 'no_secret_files',
    ok: diffFilesRes.ok && secretHits.length === 0,
    detail: !diffFilesRes.ok
      ? `Unable to inspect diff files: ${diffFilesRes.stderr || diffFilesRes.stdout}`
      : secretHits.length === 0
        ? `${changedFiles.length} changed file(s) clean of secrets`
        : `Blocked sensitive files: ${secretHits.join(', ')}`,
  });

  // 4. no_banned_providers (added lines in non-guard files)
  const nonGuardFiles = changedFiles.filter((f) => !GUARD_FILE_ALLOW_RE.test(f));
  const bannedHits: string[] = [];
  if (nonGuardFiles.length > 0) {
    const diffRes = runCmd('git', ['diff', '-U0', 'HEAD..FETCH_HEAD', '--', ...nonGuardFiles], targetRepo, 20_000);
    if (diffRes.ok) {
      let currentFile = '';
      for (const line of diffRes.stdout.split(/\r?\n/)) {
        if (line.startsWith('+++ b/')) {
          currentFile = line.slice(6).trim();
          continue;
        }
        if (line.startsWith('+') && !line.startsWith('+++')) {
          const added = line.slice(1);
          if (isModelBanned(added)) {
            bannedHits.push(currentFile || 'diff');
          }
        }
      }
    }
  }
  const uniqueBanned = Array.from(new Set(bannedHits));
  checks.push({
    name: 'no_banned_providers',
    ok: uniqueBanned.length === 0,
    detail: uniqueBanned.length === 0
      ? 'Zero banned provider strings in added lines'
      : `Banned provider reference in: ${uniqueBanned.join(', ')}`,
  });

  // 5. clean_merge_check
  const targetDirty = runCmd('git', ['status', '--porcelain'], targetRepo, 15_000);
  const mergeTree = runCmd('git', ['merge-tree', '--write-tree', 'HEAD', 'FETCH_HEAD'], targetRepo, 20_000);
  const mergeClean = targetDirty.ok && targetDirty.stdout.length === 0 && mergeTree.ok;
  checks.push({
    name: 'clean_merge_check',
    ok: mergeClean,
    detail: targetDirty.stdout.length > 0
      ? 'Target repo working tree is dirty'
      : mergeTree.ok
        ? 'Clean merge verified with main HEAD (0 conflicts)'
        : `Merge conflict with main HEAD: ${(mergeTree.stderr || mergeTree.stdout).slice(0, 180)}`,
  });

  return { ok: checks.every((c) => c.ok), checks };
}

export async function promotePodWorktree(options: PromotePodOptions): Promise<PromotePodResult> {
  const podId = String(options.podId || '').trim();
  if (!POD_ID_RE.test(podId)) {
    return { ok: false, podId, error: 'Invalid podId format.' };
  }

  const worktreesRoot = options.worktreesRoot || process.env.ALETHEIA_WORKTREES_DIR || '/srv/aletheia/worktrees';
  const nerveRepo = options.nerveRepo || NERVE_CONTRACT_ROOT;
  const externalReposRoot = options.externalReposRoot || process.env.ALETHEIA_EXTERNAL_REPOS_DIR || '/srv/aletheia/external-repos';
  const worktreeDir = path.join(worktreesRoot, podId);

  if (!fs.existsSync(path.join(worktreeDir, '.git'))) {
    return { ok: false, podId, error: `Pod worktree not found: ${worktreeDir}` };
  }

  const wtStatus = runCmd('git', ['status', '--porcelain'], worktreeDir, 15_000);
  if (!wtStatus.ok || wtStatus.stdout.length > 0) {
    return {
      ok: false,
      podId,
      error: `Pod worktree has uncommitted changes; commit cleanly before promoting.`,
    };
  }

  const stage3Text = await resolveStage3Result(podId, options.stage3ResultText);
  if (!options.pushToMain && !options.force && /GATE A READINESS:\s*FAILED/i.test(stage3Text)) {
    return {
      ok: false,
      podId,
      blockedByGateA: true,
      error: 'Stage 3 reported GATE A READINESS: FAILED. Resolve Stage 2 defects or pass force=true to override.',
    };
  }

  const target = resolveTargetRepo(worktreeDir, nerveRepo, externalReposRoot, options.targetRepoOverride);
  if (!target) {
    return {
      ok: false,
      podId,
      error: 'Could not map pod worktree to a known live stack or external repository.',
    };
  }

  const { targetRepo, isSelfNerve } = target;
  const targetHeadRes = runCmd('git', ['rev-parse', 'HEAD'], targetRepo, 10_000);
  if (!targetHeadRes.ok) {
    return { ok: false, podId, targetRepo, error: `Target repo has no valid HEAD: ${targetHeadRes.stderr}` };
  }
  const targetHead = targetHeadRes.stdout;

  const commitsRes = runCmd('git', ['log', `${targetHead}..HEAD`, '--oneline'], worktreeDir, 15_000);
  let commits = commitsRes.ok
    ? commitsRes.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    : [];
  if (!commitsRes.ok) {
    const branchRes = runCmd('git', ['log', '-n', '10', '--oneline'], worktreeDir, 15_000);
    commits = branchRes.ok ? branchRes.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : [];
  }
  if (commits.length === 0) {
    return { ok: false, podId, targetRepo, error: 'Pod worktree has 0 commits ahead of target HEAD.' };
  }

  if (!isSelfNerve && !options.pushToMain) {
    const reviewBranch = `pod/${podId}`;
    const fetchRes = runCmd('git', ['fetch', worktreeDir, `HEAD:refs/heads/${reviewBranch}`], targetRepo, 30_000);
    if (!fetchRes.ok) {
      return { ok: false, podId, targetRepo, error: `git fetch failed: ${fetchRes.stderr || fetchRes.stdout}` };
    }
    const exactCommits = runCmd('git', ['log', `${targetHead}..${reviewBranch}`, '--oneline'], targetRepo, 15_000);
    const landed = exactCommits.ok
      ? exactCommits.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
      : commits;
    if (landed.length === 0) {
      return { ok: false, podId, targetRepo, error: 'Pod worktree has 0 commits ahead of target HEAD.' };
    }
    return {
      ok: true,
      podId,
      targetRepo,
      branch: reviewBranch,
      commits: landed,
      built: false,
      note: 'Created local review branch; push manually after Gate A review.',
    };
  }

  if (!isSelfNerve && options.pushToMain) {
    const preFetch = runCmd('git', ['fetch', worktreeDir, 'HEAD'], targetRepo, 30_000);
    if (!preFetch.ok) {
      return { ok: false, podId, targetRepo, pushedToMain: false, error: `git fetch failed: ${preFetch.stderr || preFetch.stdout}` };
    }
    const exactAhead = runCmd('git', ['log', 'HEAD..FETCH_HEAD', '--oneline'], targetRepo, 15_000);
    const landedCommits = exactAhead.ok
      ? exactAhead.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
      : commits;

    const readiness = evaluateMainPushReadiness({
      worktreeDir,
      targetRepo,
      stage3ResultText: stage3Text,
      commits: landedCommits,
      force: options.force,
    });

    if (!readiness.ok) {
      const failedChecks = readiness.checks.filter((c) => !c.ok).map((c) => c.name);
      const maxRounds = Math.max(1, Math.min(3, options.maxAutoFixRounds ?? 2));
      const round = options.fixRound ?? 0;
      const canFix = options.autoFixOnFail !== false && round < maxRounds;

      recordNotification({
        kind: 'task_failed',
        severity: 'warn',
        title: `Main push readiness blocked for ${podId}`,
        body: `Failed checks: ${failedChecks.join(', ')}`,
        agent: 'Verifier',
      });

      if (canFix) {
        let fixTaskId: string | undefined;
        try {
          if (options.onAutoFixDispatch) {
            const dispatched = await options.onAutoFixDispatch({
              podId,
              targetRepo,
              failedChecks,
              nextFixRound: round + 1,
            });
            fixTaskId = dispatched?.taskId;
          } else {
            const failedSummary = readiness.checks
              .filter((c) => !c.ok)
              .map((c) => `- ${c.name}: ${c.detail}`)
              .join('\n');
            const created = await getKanbanStore().createTask({
              title: `[Fix Readiness Round ${round + 1}/${maxRounds}] ${podId}`,
              description: [
                `Automated main-push readiness gate blocked pod \`${podId}\` for \`${targetRepo}\`.`,
                `[WORKTREE: ${worktreeDir}]`,
                '',
                'Failed checks:',
                failedSummary,
                '',
                `Resolve each failed check cleanly inside ${worktreeDir} and re-run promote_pod with pushToMain=true, fixRound=${round + 1}.`,
              ].join('\n'),
              status: 'todo',
              priority: 'high',
              createdBy: 'agent:main',
              labels: ['dark-factory', 'harness-infra-specialist'],
              podId,
            });
            fixTaskId = created.id;
          }
        } catch (err) {
          console.warn('[pod-promote] Auto-fix dispatch warning:', (err as Error).message);
        }

        return {
          ok: false,
          podId,
          targetRepo,
          pushedToMain: false,
          blockedByReadiness: true,
          blockedByGateA: failedChecks.includes('stage3_gate_a'),
          readinessChecks: readiness.checks,
          failedChecks,
          autoFixDispatched: true,
          fixTaskId,
          error: `Main push readiness failed (${failedChecks.join(', ')}); queued fix round ${round + 1}/${maxRounds}.`,
        };
      }

      return {
        ok: false,
        podId,
        targetRepo,
        pushedToMain: false,
        blockedByReadiness: true,
        blockedByGateA: failedChecks.includes('stage3_gate_a'),
        readinessChecks: readiness.checks,
        failedChecks,
        autoFixDispatched: false,
        error: `Main push readiness failed after ${round} auto-fix round(s) (${failedChecks.join(', ')}); human Gate A intervention required.`,
      };
    }

    const activeBranchRes = runCmd('git', ['rev-parse', '--abbrev-ref', 'HEAD'], targetRepo, 10_000);
    const activeBranch = activeBranchRes.ok ? activeBranchRes.stdout : 'HEAD';
    if (activeBranch !== 'main') {
      const co = runCmd('git', ['checkout', 'main'], targetRepo, 15_000);
      if (!co.ok) {
        return {
          ok: false,
          podId,
          targetRepo,
          pushedToMain: false,
          error: `Could not switch target repo to main: ${co.stderr || co.stdout}`,
        };
      }
    }

    const isAncestor = runCmd('git', ['merge-base', '--is-ancestor', 'HEAD', 'FETCH_HEAD'], targetRepo, 10_000);
    if (isAncestor.ok) {
      const ff = runCmd('git', ['merge', '--ff-only', 'FETCH_HEAD'], targetRepo, 30_000);
      if (!ff.ok) {
        return { ok: false, podId, targetRepo, pushedToMain: false, error: `git merge --ff-only failed: ${ff.stderr || ff.stdout}` };
      }
    } else {
      const mg = runCmd(
        'git',
        ['merge', '--no-ff', 'FETCH_HEAD', '-m', `merge(pod): land verified pod ${podId} to main`],
        targetRepo,
        30_000,
      );
      if (!mg.ok) {
        runCmd('git', ['merge', '--abort'], targetRepo, 10_000);
        return { ok: false, podId, targetRepo, pushedToMain: false, error: `git merge failed: ${mg.stderr || mg.stdout}` };
      }
    }

    if (!options.skipPush) {
      const pushRes = runCmd('git', ['push', 'origin', 'main'], targetRepo, 60_000);
      if (!pushRes.ok) {
        return {
          ok: false,
          podId,
          targetRepo,
          branch: 'main',
          commits: landedCommits,
          pushedToMain: false,
          readinessChecks: readiness.checks,
          error: `Merged into local main, but git push origin main failed: ${pushRes.stderr || pushRes.stdout}`,
        };
      }
    }

    recordNotification({
      kind: 'task_done',
      severity: 'info',
      title: `Pushed ${podId} to main`,
      body: `Verified readiness checks and landed ${landedCommits.length} commit(s) on main.`,
      agent: 'Verifier',
    });

    const worktreeCleaned = cleanupPromotedWorktree(targetRepo, worktreeDir);

    return {
      ok: true,
      podId,
      targetRepo,
      branch: 'main',
      commits: landedCommits,
      built: false,
      pushedToMain: true,
      worktreeCleaned,
      readinessChecks: readiness.checks,
      note: options.skipPush
        ? 'Verified readiness checks and merged to main (skipPush=true).'
        : 'Verified readiness checks, merged to main, and pushed origin/main.',
    };
  }

  const targetDirty = runCmd('git', ['status', '--porcelain'], targetRepo, 15_000);
  if (!targetDirty.ok || targetDirty.stdout.length > 0) {
    return {
      ok: false,
      podId,
      targetRepo,
      error: 'Live target repo working tree is dirty; refusing to merge over uncommitted changes.',
    };
  }

  const activeBranchRes = runCmd('git', ['rev-parse', '--abbrev-ref', 'HEAD'], targetRepo, 10_000);
  const activeBranch = activeBranchRes.ok ? activeBranchRes.stdout : 'HEAD';

  const fetchSelf = runCmd('git', ['fetch', worktreeDir, 'HEAD'], targetRepo, 30_000);
  if (!fetchSelf.ok) {
    return { ok: false, podId, targetRepo, error: `git fetch failed: ${fetchSelf.stderr || fetchSelf.stdout}` };
  }

  const exactSelfCommits = runCmd('git', ['log', 'HEAD..FETCH_HEAD', '--oneline'], targetRepo, 15_000);
  const selfCommits = exactSelfCommits.ok
    ? exactSelfCommits.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    : commits;
  if (selfCommits.length === 0) {
    return { ok: false, podId, targetRepo, error: 'Pod worktree has 0 commits ahead of target HEAD.' };
  }

  const isAncestor = runCmd('git', ['merge-base', '--is-ancestor', 'HEAD', 'FETCH_HEAD'], targetRepo, 10_000);
  if (isAncestor.ok) {
    const ff = runCmd('git', ['merge', '--ff-only', 'FETCH_HEAD'], targetRepo, 30_000);
    if (!ff.ok) {
      return { ok: false, podId, targetRepo, error: `git merge --ff-only failed: ${ff.stderr || ff.stdout}` };
    }
  } else {
    const baseRes = runCmd('git', ['merge-base', 'HEAD', 'FETCH_HEAD'], targetRepo, 10_000);
    if (!baseRes.ok || !baseRes.stdout) {
      return { ok: false, podId, targetRepo, error: 'No common ancestor between live repo HEAD and pod worktree HEAD.' };
    }
    const cp = runCmd('git', ['cherry-pick', `${baseRes.stdout}..FETCH_HEAD`], targetRepo, 30_000);
    if (!cp.ok) {
      runCmd('git', ['cherry-pick', '--abort'], targetRepo, 10_000);
      return {
        ok: false,
        podId,
        targetRepo,
        error: `Pod commits conflict with newer live commits: ${cp.stderr || cp.stdout}`,
      };
    }
  }

  if (!options.skipBuild) {
    const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const buildRes = runCmd(npmBin, ['run', 'build'], targetRepo, 180_000);
    if (!buildRes.ok) {
      return {
        ok: false,
        podId,
        targetRepo,
        branch: activeBranch,
        commits: selfCommits,
        built: false,
        error: `Merged commits, but npm run build failed: ${(buildRes.stderr || buildRes.stdout).slice(-400)}`,
      };
    }
  }

  const worktreeCleaned = cleanupPromotedWorktree(targetRepo, worktreeDir);

  return {
    ok: true,
    podId,
    targetRepo,
    branch: activeBranch,
    commits: selfCommits,
    built: !options.skipBuild,
    worktreeCleaned,
    restartRequired: true,
  };
}
