import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pruneStalePodWorktrees, resolveCanonicalPodTarget } from './aletheia-gateway.js';

function git(args: string[], cwd: string) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${res.stderr || res.stdout}`);
  }
  return res.stdout.trim();
}

describe('worktree targeting guard & GC (O1/O2/O3)', () => {
  const temps: string[] = [];
  afterEach(() => {
    while (temps.length > 0) fs.rmSync(temps.pop()!, { recursive: true, force: true });
  });

  function mkTmp(prefix: string) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    temps.push(dir);
    return dir;
  }

  it('O1b: rejects mission goals that hardcode /srv/aletheia/worktrees/* paths unless explicitly allowed', () => {
    expect(() =>
      resolveCanonicalPodTarget({
        goal: 'Edit files in /srv/aletheia/worktrees/sozo-remediation-mxhhd85d directly.',
      }),
    ).toThrow(/STALE_WORKTREE_TARGET/);

    const allowed = resolveCanonicalPodTarget({
      goal: 'Read artifact in /srv/aletheia/worktrees/software-feature-pod-mxhm9srt.',
      allowWorktreeReference: true,
    });
    expect(allowed.cwd).toBeUndefined();
  });

  it('O1a: rejects unresolvable / standalone /srv/aletheia/worktrees/* cwd targets', () => {
    expect(() =>
      resolveCanonicalPodTarget({
        cwd: '/srv/aletheia/worktrees/sozo-remediation-mxhhd85d',
      }),
    ).toThrow(/STALE_WORKTREE_TARGET/);
  });

  it('O3: resolves canonical repo alias ("sozo") and bare repo slugs', () => {
    const extRoot = mkTmp('ext-repos-');
    const stackRoot = mkTmp('stack-repos-');
    fs.mkdirSync(path.join(extRoot, 'ACC-RemittanceTracker'), { recursive: true });
    fs.mkdirSync(path.join(stackRoot, 'theia-nerve'), { recursive: true });

    const r1 = resolveCanonicalPodTarget({
      repo: 'sozo',
      externalReposRoot: extRoot,
      stackRoot,
    });
    expect(r1.cwd).toBe(path.join(extRoot, 'ACC-RemittanceTracker').replace(/\\/g, '/'));

    const r2 = resolveCanonicalPodTarget({
      repo: 'theia-nerve',
      externalReposRoot: extRoot,
      stackRoot,
    });
    expect(r2.cwd).toBe(path.join(stackRoot, 'theia-nerve').replace(/\\/g, '/'));

    expect(() =>
      resolveCanonicalPodTarget({ repo: 'nonexistent-repo', externalReposRoot: extRoot, stackRoot }),
    ).toThrow(/UNKNOWN_CANONICAL_REPO/);
  });

  it('O2b: pruneStalePodWorktrees removes clean merged aged worktrees and preserves active or dirty ones', async () => {
    const repo = mkTmp('parent-repo-');
    const wtRoot = mkTmp('wt-root-');
    git(['init', '-b', 'main'], repo);
    git(['config', 'user.email', 'test@aletheia.local'], repo);
    git(['config', 'user.name', 'Test'], repo);
    fs.writeFileSync(path.join(repo, 'a.txt'), 'hello\n');
    git(['add', 'a.txt'], repo);
    git(['commit', '-m', 'init'], repo);

    const wtClean = path.join(wtRoot, 'pod-clean-old');
    const wtDirty = path.join(wtRoot, 'pod-dirty-old');
    const wtActive = path.join(wtRoot, 'pod-active-old');
    git(['worktree', 'add', '--detach', wtClean, 'HEAD'], repo);
    git(['worktree', 'add', '--detach', wtDirty, 'HEAD'], repo);
    git(['worktree', 'add', '--detach', wtActive, 'HEAD'], repo);
    fs.writeFileSync(path.join(wtDirty, 'uncommitted.txt'), 'keep me\n');

    const fakeStore = {
      listTasks: vi.fn().mockResolvedValue({
        items: [{ podId: 'pod-active-old', status: 'review' }],
        total: 1,
      }),
    } as unknown as Parameters<typeof pruneStalePodWorktrees>[0]['store'];

    const res = await pruneStalePodWorktrees({
      worktreesRoot: wtRoot,
      maxAgeMs: 1000,
      nowMs: Date.now() + 10_000,
      store: fakeStore,
    });

    expect(res.removed).toEqual(['pod-clean-old']);
    expect(res.skippedDirtyOrUnmerged).toEqual(['pod-dirty-old']);
    expect(res.skippedActive).toEqual(['pod-active-old']);
    expect(fs.existsSync(wtClean)).toBe(false);
    expect(fs.existsSync(wtDirty)).toBe(true);
    expect(fs.existsSync(wtActive)).toBe(true);
  });
});
