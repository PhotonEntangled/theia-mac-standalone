/**
 * Independent Post-Run Verifier for Dark Factory Coding Tasks (H-BUG-3).
 *
 * Ensures single_worker and coding Kanban runs never grade their own work as final
 * proof: inspects the task's git worktree and runs git/typecheck/test checks inside
 * the worker sandbox before transitioning the card to review.
 * @module
 */

import fs from 'node:fs';
import path from 'node:path';
import { isCodingDispatch } from './aletheia-prompt-assembly.js';
import { buildTaskWorkspaceDirs } from './aletheia-worker-fs.js';
import { runWorkerJailCommand, type JailExecOptions, type JailExecResult } from './aletheia-worker-jail.js';

export interface VerificationCheckResult {
  name: string;
  ok: boolean;
  summary: string;
}

export interface IndependentVerificationReceipt {
  status: 'PASSED' | 'FAILED' | 'COULD_NOT_VERIFY' | 'SKIPPED';
  verified: boolean;
  worktreePath?: string;
  checks: VerificationCheckResult[];
  couldNotVerify: string[];
  receiptMarkdown: string;
}

export interface VerifyWorkerInput {
  taskId: string;
  podId?: string;
  title?: string;
  description?: string;
  labels?: string[];
  worktreeOverride?: string;
  runner?: (options: JailExecOptions) => Promise<JailExecResult>;
}

const WORKTREE_PATH_RE = /\/srv\/aletheia\/worktrees\/[a-zA-Z0-9._-]+/g;
const WORKTREES_ROOT = '/srv/aletheia/worktrees';
const TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const CODE_FILE_RE = /\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs)$/i;
const LARGE_VITEST_FILE_THRESHOLD = 80;

const JAIL_SAFE_NERVE_TESTS = [
  'server/lib/aletheia-jev.test.ts',
  'server/lib/aletheia-graphify.test.ts',
  'server/lib/aletheia-harness.test.ts',
  'server/lib/aletheia-masking.test.ts',
  'server/lib/pod-plan.test.ts',
  'server/lib/kanban-verifier.test.ts',
] as const;

const JAIL_UNSAFE_NERVE_TESTS = new Set([
  'server/lib/aletheia-worker-jail.test.ts',
  'server/lib/aletheia-specialists.test.ts',
  'server/lib/aletheia-pod-dispatch.test.ts',
  'server/routes/aletheia-dream-overview.test.ts',
  'server/lib/aletheia-dual-map.test.ts',
  'server/lib/aletheia-reader-discovery.test.ts',
]);

function shellQuoteArg(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function resolveTaskVerificationWorktree(input: {
  taskId: string;
  podId?: string;
  description?: string;
  worktreeOverride?: string;
}): string | null {
  if (input.worktreeOverride && fs.existsSync(path.join(input.worktreeOverride, '.git'))) {
    return input.worktreeOverride;
  }
  const matches = input.description?.match(WORKTREE_PATH_RE) ?? [];
  for (const candidate of matches) {
    if (fs.existsSync(path.join(candidate, '.git'))) {
      return candidate;
    }
  }
  const { worktreeDir } = buildTaskWorkspaceDirs(input.taskId, input.podId);
  if (fs.existsSync(path.join(worktreeDir, '.git'))) {
    return worktreeDir;
  }
  return null;
}

function readPackageMeta(worktreePath: string): { name: string; scripts: Record<string, string> } {
  const pkgPath = path.join(worktreePath, 'package.json');
  if (!fs.existsSync(pkgPath)) return { name: '', scripts: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
      name?: unknown;
      scripts?: Record<string, unknown>;
    };
    const scripts: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed.scripts ?? {})) {
      if (typeof v === 'string') scripts[k] = v;
    }
    return {
      name: typeof parsed.name === 'string' ? parsed.name.trim() : '',
      scripts,
    };
  } catch {
    return { name: '', scripts: {} };
  }
}

export function extractChangedFilesFromGitOutput(output: string): string[] {
  const out: string[] = [];
  for (const rawLine of (output || '').split('\n')) {
    const m = /^([MADRCU?! ][MADRCU?! ])\s+(.+)$/.exec(rawLine.replace(/\r$/, ''));
    if (!m) continue;
    let rel = m[2].trim();
    if (rel.includes(' -> ')) {
      rel = rel.split(' -> ').pop()?.trim() || rel;
    }
    if (rel) out.push(rel.replace(/\\/g, '/'));
  }
  return out;
}

export function countTestFilesBounded(worktreePath: string, limit = LARGE_VITEST_FILE_THRESHOLD + 1): number {
  let count = 0;
  const skipDirs = new Set(['node_modules', '.git', 'dist', 'build', 'server-dist', '.next', 'coverage']);
  const roots = ['src', 'server', 'app', 'tests', 'test']
    .map((dir) => path.join(worktreePath, dir))
    .filter((dir) => fs.existsSync(dir));
  const walkRoots = roots.length > 0 ? roots : [worktreePath];

  const walk = (dir: string) => {
    if (count >= limit) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (count >= limit) break;
      if (skipDirs.has(entry.name)) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile() && TEST_FILE_RE.test(entry.name)) {
        count += 1;
      }
    }
  };

  for (const r of walkRoots) {
    if (count >= limit) break;
    walk(r);
  }
  return count;
}

function findStemTestFilesInDir(dirAbs: string, stem: string, worktreePath: string): string[] {
  if (!fs.existsSync(dirAbs)) return [];
  const lowerStem = stem.toLowerCase();
  const hits: string[] = [];
  try {
    for (const entry of fs.readdirSync(dirAbs, { withFileTypes: true })) {
      if (!entry.isFile() || !TEST_FILE_RE.test(entry.name)) continue;
      const lowerName = entry.name.toLowerCase();
      if (lowerName.startsWith(`${lowerStem}.test.`) || lowerName.startsWith(`${lowerStem}.spec.`) || lowerName.startsWith(`${lowerStem}.`)) {
        hits.push(path.relative(worktreePath, path.join(dirAbs, entry.name)).replace(/\\/g, '/'));
      }
    }
  } catch {
    // ignore unreadable directory
  }
  return hits;
}

export function resolveTargetedVitestFiles(
  worktreePath: string,
  changedFiles: readonly string[],
  promptText: string,
): string[] {
  const picked = new Set<string>();
  const addIfExists = (relPath: string) => {
    const clean = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
    if (clean && fs.existsSync(path.join(worktreePath, clean)) && TEST_FILE_RE.test(clean)) {
      picked.add(clean);
    }
  };

  for (const rel of changedFiles) {
    if (TEST_FILE_RE.test(rel)) {
      addIfExists(rel);
      continue;
    }
    const stem = path.basename(rel).replace(/\.[cm]?[jt]sx?$/i, '');
    if (stem) {
      for (const hit of findStemTestFilesInDir(path.join(worktreePath, path.dirname(rel)), stem, worktreePath)) {
        addIfExists(hit);
      }
    }
  }

  const candidateDirs = ['src/lib', 'src', 'server/lib', 'server/routes', 'server']
    .map((d) => path.join(worktreePath, d))
    .filter((d) => fs.existsSync(d));

  for (const m of (promptText || '').matchAll(/([A-Za-z0-9_./-]+\.[cm]?[jt]sx?)\b/g)) {
    const rawMention = m[1].replace(/\\/g, '/');
    if (TEST_FILE_RE.test(rawMention)) {
      addIfExists(rawMention);
      const base = path.posix.basename(rawMention);
      for (const d of candidateDirs) {
        if (fs.existsSync(path.join(d, base))) {
          addIfExists(path.relative(worktreePath, path.join(d, base)));
        }
      }
      continue;
    }
    const stem = path.posix.basename(rawMention).replace(/\.[cm]?[jt]sx?$/i, '');
    if (stem.length < 3) continue;
    for (const d of candidateDirs) {
      for (const hit of findStemTestFilesInDir(d, stem, worktreePath)) {
        addIfExists(hit);
      }
    }
  }

  return Array.from(picked).slice(0, 12);
}

export async function runIndependentWorkerVerification(
  input: VerifyWorkerInput,
): Promise<IndependentVerificationReceipt> {
  const coding = isCodingDispatch({
    labels: input.labels,
    title: input.title,
    description: input.description,
  });
  const worktreePath = resolveTaskVerificationWorktree(input);
  if (!worktreePath) {
    if (!coding) {
      return {
        status: 'SKIPPED',
        verified: true,
        checks: [],
        couldNotVerify: [],
        receiptMarkdown: '',
      };
    }
    const reason = 'No git worktree directory found under /srv/aletheia/worktrees/.';
    return {
      status: 'COULD_NOT_VERIFY',
      verified: false,
      checks: [],
      couldNotVerify: [reason],
      receiptMarkdown: [
        '## Independent Verification Receipt (Harness)',
        '- Status: `COULD_NOT_VERIFY`',
        `- Reason: ${reason}`,
      ].join('\n'),
    };
  }

  const execRunner = input.runner ?? runWorkerJailCommand;
  const { name: pkgName, scripts } = readPackageMeta(worktreePath);
  const checks: VerificationCheckResult[] = [];
  const couldNotVerify: string[] = [];

  const gitRes = await execRunner({
    cwd: worktreePath,
    writableRoots: [WORKTREES_ROOT],
    timeoutMs: 20_000,
    command: 'git log -1 --oneline && git status --porcelain && git diff --stat',
  }).catch((err: unknown): JailExecResult => ({
    ok: false,
    exitCode: null,
    timedOut: false,
    cwd: worktreePath,
    output: '',
    error: err instanceof Error ? err.message : String(err),
  }));
  const gitHeadLine = gitRes.output.split('\n').map((l) => l.trim()).find(Boolean) || 'Git repository clean';
  const gitStatLine = gitRes.output.split('\n').map((l) => l.trim()).reverse().find((l) => /files? changed|insertion|deletion/.test(l));
  checks.push({
    name: 'git_state',
    ok: gitRes.ok,
    summary: gitRes.ok
      ? `${gitHeadLine}${gitStatLine ? ` | ${gitStatLine}` : ''}`.slice(0, 180)
      : `[GIT_DIFF_FAILED] ${(gitRes.error || gitRes.output || 'git status/diff check failed').slice(0, 150)}`,
  });

  const changedFiles = extractChangedFilesFromGitOutput(gitRes.output);
  const hasCodeChanges = changedFiles.some((f) => CODE_FILE_RE.test(f));

  if (!coding && gitRes.ok && !hasCodeChanges) {
    couldNotVerify.push('npm_test (skipped — non-coding research card with no code changes)');
  } else {
    if (typeof scripts.typecheck === 'string' && scripts.typecheck.trim()) {
      const tcRes = await execRunner({
        cwd: worktreePath,
        writableRoots: [WORKTREES_ROOT],
        timeoutMs: 60_000,
        command: 'npm run typecheck',
      }).catch((err: unknown): JailExecResult => ({
        ok: false,
        exitCode: null,
        timedOut: false,
        cwd: worktreePath,
        output: '',
        error: err instanceof Error ? err.message : String(err),
      }));
      checks.push({
        name: 'npm_typecheck',
        ok: tcRes.ok,
        summary: tcRes.ok
          ? 'npm run typecheck passed (exit 0)'
          : `typecheck failed (exit ${tcRes.exitCode ?? 'null'}): ${(tcRes.error || tcRes.output).slice(-160)}`,
      });
    } else {
      couldNotVerify.push('npm_typecheck (no scripts.typecheck in package.json)');
    }

    const hasVitestScript =
      (typeof scripts.test === 'string' && scripts.test.includes('vitest')) ||
      (typeof scripts['test:lib'] === 'string' && scripts['test:lib'].includes('vitest'));

    let testCmd: string | null = null;
    if (pkgName === 'openclaw-nerve') {
      const nerveTests = new Set<string>(
        JAIL_SAFE_NERVE_TESTS.filter((t) => fs.existsSync(path.join(worktreePath, t))),
      );
      for (const ch of changedFiles) {
        if (TEST_FILE_RE.test(ch) && !JAIL_UNSAFE_NERVE_TESTS.has(ch) && fs.existsSync(path.join(worktreePath, ch))) {
          nerveTests.add(ch);
        }
      }
      if (nerveTests.size > 0) {
        testCmd = `npx vitest run --maxWorkers=2 ${Array.from(nerveTests).map(shellQuoteArg).join(' ')}`;
      }
    } else if (hasVitestScript && countTestFilesBounded(worktreePath, LARGE_VITEST_FILE_THRESHOLD + 1) > LARGE_VITEST_FILE_THRESHOLD) {
      const targeted = resolveTargetedVitestFiles(
        worktreePath,
        changedFiles,
        `${input.title ?? ''}\n${input.description ?? ''}`,
      );
      if (targeted.length > 0) {
        testCmd = `npx vitest run --maxWorkers=2 ${targeted.map(shellQuoteArg).join(' ')}`;
      } else {
        couldNotVerify.push(
          `npm_test (large Vitest repo >${LARGE_VITEST_FILE_THRESHOLD} test files; no changed/targeted test files identified — skipped full-suite OOM run)`,
        );
      }
    } else if (typeof scripts.test === 'string' && scripts.test.trim()) {
      testCmd = scripts.test.includes('vitest') && !scripts.test.includes('--run') && !scripts.test.includes('vitest run')
        ? 'npm test -- --run'
        : 'npm test';
    } else {
      couldNotVerify.push('npm_test (no scripts.test in package.json)');
    }

    if (testCmd) {
      const testRes = await execRunner({
        cwd: worktreePath,
        writableRoots: [WORKTREES_ROOT],
        timeoutMs: 120_000,
        command: testCmd,
      }).catch((err: unknown): JailExecResult => ({
        ok: false,
        exitCode: null,
        timedOut: false,
        cwd: worktreePath,
        output: '',
        error: err instanceof Error ? err.message : String(err),
      }));
      checks.push({
        name: 'npm_test',
        ok: testRes.ok,
        summary: testRes.ok
          ? `${testCmd} passed (exit 0)`
          : `${testCmd} failed (exit ${testRes.exitCode ?? 'null'}): ${(testRes.error || testRes.output).slice(-160)}`,
      });
    }
  }

  const defaultDirs = buildTaskWorkspaceDirs(input.taskId, input.podId);
  const resolvedDiffersFromDefault =
    path.resolve(worktreePath) !== path.resolve(defaultDirs.worktreeDir);
  const failed = checks.some((c) => !c.ok);
  const status = failed ? 'FAILED' : 'PASSED';
  const lines = [
    '## Independent Verification Receipt (Harness)',
    `- Status: \`${status}\`${failed ? ' [INDEPENDENT_VERIFICATION_FAILED]' : ''}`,
    `- Worktree: \`${worktreePath}\``,
    ...(resolvedDiffersFromDefault
      ? [`- Path Resolution: explicit card worktree \`${worktreePath}\` (overrides default \`${defaultDirs.worktreeDir}\`)`]
      : []),
    ...checks.map((c) => `- Check \`${c.name}\`: ${c.ok ? 'PASS' : 'FAIL'} — ${c.summary.replace(/\s+/g, ' ').trim()}`),
    ...(couldNotVerify.length > 0 ? [`- Not run: ${couldNotVerify.join('; ')}`] : []),
  ];

  return {
    status,
    verified: !failed,
    worktreePath,
    checks,
    couldNotVerify,
    receiptMarkdown: lines.join('\n'),
  };
}

export function appendVerificationReceipt(
  resultText: string | undefined,
  receipt: IndependentVerificationReceipt,
): string | undefined {
  if (!receipt.receiptMarkdown) return resultText;
  const base = (resultText ?? '').trim();
  if (base.includes('## Independent Verification Receipt (Harness)')) return resultText;
  return base ? `${base}\n\n${receipt.receiptMarkdown}` : receipt.receiptMarkdown;
}
