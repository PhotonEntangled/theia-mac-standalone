import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promotePodWorktree } from './pod-promote.js';

function git(cwd: string, args: string[]): void {
  const res = spawnSync('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Promote Test',
      GIT_AUTHOR_EMAIL: 'promote@example.com',
      GIT_COMMITTER_NAME: 'Promote Test',
      GIT_COMMITTER_EMAIL: 'promote@example.com',
    },
    encoding: 'utf8',
  });
  if (res.status !== 0) {
    throw new Error(res.stderr || res.stdout || `git ${args.join(' ')} failed`);
  }
}

describe('promotePodWorktree', () => {
  const temps: string[] = [];

  afterEach(() => {
    while (temps.length > 0) {
      const dir = temps.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTempFixture(pkgName: string) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pod-promote-'));
    temps.push(root);
    const liveRepo = path.join(root, 'live');
    const worktreesRoot = path.join(root, 'worktrees');
    const podId = 'software-feature-pod-test01';
    const wtDir = path.join(worktreesRoot, podId);
    fs.mkdirSync(liveRepo, { recursive: true });
    fs.mkdirSync(worktreesRoot, { recursive: true });
    fs.writeFileSync(path.join(liveRepo, 'package.json'), JSON.stringify({ name: pkgName }) + '\n');
    git(liveRepo, ['init', '-b', 'main']);
    git(liveRepo, ['add', 'package.json']);
    git(liveRepo, ['commit', '-m', 'init']);
    git(worktreesRoot, ['clone', liveRepo, podId]);
    fs.writeFileSync(path.join(wtDir, 'feature.txt'), 'pod change\n');
    git(wtDir, ['add', 'feature.txt']);
    git(wtDir, ['commit', '-m', 'feat: pod change']);
    return { root, liveRepo, worktreesRoot, podId, wtDir };
  }

  it('fast-forwards live nerve repo cleanly when Stage 3 Gate A passes', async () => {
    const { liveRepo, worktreesRoot, podId } = makeTempFixture('openclaw-nerve');
    const res = await promotePodWorktree({
      podId,
      worktreesRoot,
      nerveRepo: liveRepo,
      skipBuild: true,
      stage3ResultText: 'REGRESSION GATE: PASSED',
    });
    expect(res.ok).toBe(true);
    expect(res.commits).toHaveLength(1);
    expect(res.branch).toBe('main');
    expect(fs.existsSync(path.join(liveRepo, 'feature.txt'))).toBe(true);
  });

  it('blocks promotion when Stage 3 reports GATE A READINESS: FAILED unless forced', async () => {
    const { liveRepo, worktreesRoot, podId } = makeTempFixture('openclaw-nerve');
    const blocked = await promotePodWorktree({
      podId,
      worktreesRoot,
      nerveRepo: liveRepo,
      skipBuild: true,
      stage3ResultText: 'GATE A READINESS: FAILED (blocked by D1).',
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.blockedByGateA).toBe(true);
    expect(fs.existsSync(path.join(liveRepo, 'feature.txt'))).toBe(false);

    const forced = await promotePodWorktree({
      podId,
      worktreesRoot,
      nerveRepo: liveRepo,
      skipBuild: true,
      force: true,
      stage3ResultText: 'GATE A READINESS: FAILED (blocked by D1).',
    });
    expect(forced.ok).toBe(true);
    expect(fs.existsSync(path.join(liveRepo, 'feature.txt'))).toBe(true);
  });

  it('creates an isolated pod review branch for external repos without modifying main', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pod-ext-'));
    temps.push(root);
    const extRoot = path.join(root, 'external-repos');
    const extRepo = path.join(extRoot, 'ACC-RemittanceTracker');
    const worktreesRoot = path.join(root, 'worktrees');
    const podId = 'software-feature-pod-sozo01';
    const wtDir = path.join(worktreesRoot, podId);
    fs.mkdirSync(extRepo, { recursive: true });
    fs.mkdirSync(worktreesRoot, { recursive: true });
    fs.writeFileSync(path.join(extRepo, 'package.json'), '{"name":"acc-remittance-tracker"}\n');
    git(extRepo, ['init', '-b', 'main']);
    git(extRepo, ['add', 'package.json']);
    git(extRepo, ['commit', '-m', 'init']);
    git(worktreesRoot, ['clone', extRepo, podId]);
    fs.writeFileSync(path.join(wtDir, 'test-added.ts'), 'export const ok = true;\n');
    git(wtDir, ['add', 'test-added.ts']);
    git(wtDir, ['commit', '-m', 'test: remittance matrix']);

    const res = await promotePodWorktree({
      podId,
      worktreesRoot,
      nerveRepo: path.join(root, 'missing-nerve'),
      externalReposRoot: extRoot,
      stage3ResultText: '',
    });
    expect(res.ok).toBe(true);
    expect(res.branch).toBe(`pod/${podId}`);
    expect(res.built).toBe(false);
    // Main branch working tree stays untouched
    expect(fs.existsSync(path.join(extRepo, 'test-added.ts'))).toBe(false);
  });

  function makeExtFixture(fileName: string, content: string) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pod-main-'));
    temps.push(root);
    const extRoot = path.join(root, 'external-repos');
    const extRepo = path.join(extRoot, 'ACC-RemittanceTracker');
    const worktreesRoot = path.join(root, 'worktrees');
    const podId = 'software-feature-pod-main01';
    const wtDir = path.join(worktreesRoot, podId);
    fs.mkdirSync(extRepo, { recursive: true });
    fs.mkdirSync(worktreesRoot, { recursive: true });
    fs.writeFileSync(path.join(extRepo, 'package.json'), '{"name":"acc-remittance-tracker"}\n');
    git(extRepo, ['init', '-b', 'main']);
    git(extRepo, ['add', 'package.json']);
    git(extRepo, ['commit', '-m', 'init']);
    git(worktreesRoot, ['clone', extRepo, podId]);
    fs.writeFileSync(path.join(wtDir, fileName), content);
    git(wtDir, ['add', fileName]);
    git(wtDir, ['commit', '-m', 'feat: pod change']);
    return { root, extRoot, extRepo, worktreesRoot, podId };
  }

  it('pushToMain=true merges into main when every readiness check passes', async () => {
    const { extRoot, extRepo, worktreesRoot, podId, root } = makeExtFixture('feature.ts', 'export const ok = 1;\n');
    const res = await promotePodWorktree({
      podId,
      worktreesRoot,
      nerveRepo: path.join(root, 'missing-nerve'),
      externalReposRoot: extRoot,
      stage3ResultText: 'REGRESSION GATE: PASSED',
      pushToMain: true,
      skipPush: true,
    });
    expect(res.ok).toBe(true);
    expect(res.pushedToMain).toBe(true);
    expect(res.branch).toBe('main');
    expect(res.readinessChecks?.every((c) => c.ok)).toBe(true);
    expect(fs.existsSync(path.join(extRepo, 'feature.ts'))).toBe(true);
  });

  it('pushToMain=true blocks secret files and dispatches a bounded auto-fix', async () => {
    const { extRoot, extRepo, worktreesRoot, podId, root } = makeExtFixture('.env', 'TOKEN=abc\n');
    const dispatched: string[][] = [];
    const res = await promotePodWorktree({
      podId,
      worktreesRoot,
      nerveRepo: path.join(root, 'missing-nerve'),
      externalReposRoot: extRoot,
      stage3ResultText: 'REGRESSION GATE: PASSED',
      pushToMain: true,
      skipPush: true,
      onAutoFixDispatch: async (ctx) => {
        dispatched.push(ctx.failedChecks);
        return { taskId: 'fix-1' };
      },
    });
    expect(res.ok).toBe(false);
    expect(res.blockedByReadiness).toBe(true);
    expect(res.failedChecks).toContain('no_secret_files');
    expect(res.autoFixDispatched).toBe(true);
    expect(res.fixTaskId).toBe('fix-1');
    expect(dispatched).toHaveLength(1);
    expect(fs.existsSync(path.join(extRepo, '.env'))).toBe(false);

    const exhausted = await promotePodWorktree({
      podId,
      worktreesRoot,
      nerveRepo: path.join(root, 'missing-nerve'),
      externalReposRoot: extRoot,
      stage3ResultText: 'REGRESSION GATE: PASSED',
      pushToMain: true,
      skipPush: true,
      fixRound: 2,
      maxAutoFixRounds: 2,
      onAutoFixDispatch: async () => ({ taskId: 'should-not-run' }),
    });
    expect(exhausted.autoFixDispatched).toBe(false);
    expect(exhausted.error).toMatch(/human Gate A/);
  });
});
