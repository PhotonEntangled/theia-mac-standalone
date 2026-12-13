import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { NERVE_CONTRACT_ROOT } from './aletheia-worker-fs.js';
import { findMatchingNodeModulesDonor, inferCloneSpec, prepareTaskWorktree, runWorkerJailCommand, selectCloneSpec } from './aletheia-worker-jail.js';

function git(cwd: string, args: string[]): void {
  const result = spawnSync('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Jail Test',
      GIT_AUTHOR_EMAIL: 'jail@example.com',
      GIT_COMMITTER_NAME: 'Jail Test',
      GIT_COMMITTER_EMAIL: 'jail@example.com',
    },
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout || `git ${args.join(' ')} failed`);
  }
}

describe('worker jail', () => {
  it('infers a GitHub target ahead of a mentioned nerve path', () => {
    const spec = inferCloneSpec(
      'TARGET REPO https://github.com/PhotonEntangled/aletheia-desktop branch feat/aletheia-phase3-devmode-widgets. Also read /srv/aletheia/stack/theia-nerve.',
    );
    expect(spec?.kind).toBe('remote');
    expect(spec?.repo).toBe('https://github.com/PhotonEntangled/aletheia-desktop.git');
    expect(spec?.branch).toBe('feat/aletheia-phase3-devmode-widgets');
  });

  it('defaults an unnamed task to the aletheia-server checkout', () => {
    const spec = selectCloneSpec('implement the responses store', true);
    expect(spec).toEqual({
      kind: 'local',
      repo: NERVE_CONTRACT_ROOT,
      branch: 'phase2-obsidian-memory',
    });
    expect(selectCloneSpec('implement the responses store', false)).toBeNull();
    const named = selectCloneSpec(
      'TARGET REPO https://github.com/PhotonEntangled/aletheia-desktop branch feat/widgets',
      true,
    );
    expect(named?.kind).toBe('remote');
  });

  it('seeds a writable clone when the task names no repository', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jail-seed-'));
    const source = path.join(root, 'source');
    const worktrees = path.join(root, 'worktrees');
    fs.mkdirSync(source, { recursive: true });
    fs.writeFileSync(path.join(source, 'package.json'), '{"name":"server-checkout"}\n');
    git(source, ['init', '-b', 'phase2-obsidian-memory']);
    git(source, ['add', 'package.json']);
    git(source, ['commit', '-m', 'init']);

    const prepared = await prepareTaskWorktree({
      taskId: 'card-seed',
      title: 'implement the store',
      description: 'no repository url is named',
      worktreesRoot: worktrees,
      artifactsRoot: path.join(root, 'artifacts'),
      fallbackRepo: source,
      fallbackBranch: 'phase2-obsidian-memory',
    });

    expect(prepared.cloned).toBe(true);
    expect(prepared.gitDirPresent).toBe(true);
    expect(prepared.repo).toBe(source);
    expect(fs.existsSync(path.join(prepared.worktreeDir, '.git'))).toBe(true);
    expect(fs.readFileSync(path.join(prepared.worktreeDir, 'package.json'), 'utf8')).toContain('server-checkout');
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('pre-clones a local repo into the task worktree with .git', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jail-clone-'));
    const source = path.join(root, 'source');
    const worktrees = path.join(root, 'worktrees');
    fs.mkdirSync(source, { recursive: true });
    fs.writeFileSync(path.join(source, 'package.json'), '{"name":"fixture"}\n');
    git(source, ['init', '-b', 'phase2-obsidian-memory']);
    git(source, ['add', 'package.json']);
    git(source, ['commit', '-m', 'init']);

    const prepared = await prepareTaskWorktree({
      taskId: 'card-1',
      repoPath: source,
      repoBranch: 'phase2-obsidian-memory',
      worktreesRoot: worktrees,
      artifactsRoot: path.join(root, 'artifacts'),
    });

    expect(prepared.cloned).toBe(true);
    expect(prepared.gitDirPresent).toBe(true);
    expect(fs.existsSync(path.join(prepared.worktreeDir, '.git'))).toBe(true);
    expect(fs.readFileSync(path.join(prepared.worktreeDir, 'package.json'), 'utf8')).toContain('fixture');
  });

  it('infers cached external repositories by path or owner/repo slug and matches donor node_modules', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jail-ext-'));
    const prevExt = process.env.ALETHEIA_EXTERNAL_REPOS_DIR;
    try {
      const extRoot = path.join(root, 'external-repos');
      const repoDir = path.join(extRoot, 'ACC-RemittanceTracker');
      const wtDir = path.join(root, 'wt');
      fs.mkdirSync(path.join(repoDir, '.git'), { recursive: true });
      fs.mkdirSync(path.join(repoDir, 'node_modules', '.bin'), { recursive: true });
      fs.writeFileSync(path.join(repoDir, 'package.json'), '{"name":"acc-remittance-tracker"}\n');
      fs.mkdirSync(wtDir, { recursive: true });
      fs.writeFileSync(path.join(wtDir, 'package.json'), '{"name":"acc-remittance-tracker"}\n');

      process.env.ALETHEIA_EXTERNAL_REPOS_DIR = extRoot;

      const byPath = inferCloneSpec('Inspect /srv/aletheia/external-repos/ACC-RemittanceTracker');
      expect(byPath).toEqual({ kind: 'local', repo: repoDir, branch: undefined });

      const bySlug = inferCloneSpec('Mission 1 for kitty99source/ACC-RemittanceTracker branch main');
      expect(bySlug).toEqual({ kind: 'local', repo: repoDir, branch: 'main' });

      const donor = findMatchingNodeModulesDonor(wtDir, path.join(root, 'nerve'), extRoot);
      expect(donor).toBe(path.join(repoDir, 'node_modules'));
    } finally {
      if (prevExt === undefined) delete process.env.ALETHEIA_EXTERNAL_REPOS_DIR;
      else process.env.ALETHEIA_EXTERNAL_REPOS_DIR = prevExt;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform !== 'linux')('runs git and node in the jail, reads the contract, and hides secrets', async () => {
    const root = fs.mkdtempSync(path.join('/srv/aletheia/worktrees', '.jail-exec-'));
    fs.chmodSync(root, 0o755);
    const contract = path.join(root, 'contract');
    const worktrees = path.join(root, 'worktrees');
    const taskDir = path.join(worktrees, 'card-1');
    fs.mkdirSync(contract, { recursive: true });
    fs.mkdirSync(taskDir, { recursive: true });
    fs.chmodSync(contract, 0o755);
    fs.chmodSync(worktrees, 0o755);
    fs.chmodSync(taskDir, 0o755);
    fs.writeFileSync(path.join(contract, 'SYSTEM_MANIFEST.md'), '# contract line\n');
    fs.writeFileSync(path.join(contract, '.env'), 'GATEWAY_TOKEN=super-secret\n', { mode: 0o600 });
    fs.writeFileSync(path.join(taskDir, 'note.txt'), 'hello-jail\n');

    let result: Awaited<ReturnType<typeof runWorkerJailCommand>> | undefined;
    try {
    result = await runWorkerJailCommand({
      cwd: taskDir,
      contractRoot: contract,
      writableRoots: [worktrees],
      timeoutMs: 30_000,
      command: [
        'set -e',
        'git --version',
        'node -v',
        'npm -v',
        'echo NOTE=$(cat note.txt)',
        `echo MANIFEST=$(head -n 1 ${contract}/SYSTEM_MANIFEST.md)`,
        `echo ENV=$(cat ${contract}/.env || true)`,
        `echo secret > ${contract}/NO_WRITE 2>/dev/null || echo WRITE_DENIED`,
        'echo secret > note-out.txt',
        'echo WROTE=$(cat note-out.txt)',
        'echo UID=$(id -u)',
        'echo TMPDIR_VAL=$TMPDIR',
        'echo ok > /tmp/jail-tmp-test && cat /tmp/jail-tmp-test',
        'git init -q',
        'git add note-out.txt',
        'git commit -m "jail scratch"',
        'git status -sb',
        'echo COMMIT_OK',
        'test -r /etc/resolv.conf',
        'grep -q ^nameserver /etc/resolv.conf',
        'echo RESOLV_OK',
        'timeout 8 getent hosts github.com >/dev/null',
        'timeout 8 getent hosts registry.npmjs.org >/dev/null',
        'echo DNS_OK',
        'echo GIT_OK',
      ].join('\n'),
    });

    expect(result.ok, result.output + (result.error ?? '')).toBe(true);
    expect(result.output).toContain('git version');
    expect(result.output).toContain('NOTE=hello-jail');
    expect(result.output).toContain('MANIFEST=# contract line');
    expect(result.output).not.toContain('super-secret');
    expect(result.output).toContain('WRITE_DENIED');
    expect(result.output).toContain('WROTE=secret');
    expect(fs.existsSync(path.join(contract, 'NO_WRITE'))).toBe(false);
    expect(fs.readFileSync(path.join(taskDir, 'note-out.txt'), 'utf8')).toBe('secret\n');
    expect(result.output).toContain('UID=1000');
    expect(result.output).toContain('TMPDIR_VAL=/tmp');
    expect(result.output).toContain('ok');
    expect(result.output).toContain('GIT_OK');
    expect(result.output).toContain('COMMIT_OK');
    expect(result.output).toContain('RESOLV_OK');
    expect(result.output).toContain('DNS_OK');
    const hostGit = spawnSync('git', ['-C', taskDir, 'status', '-sb'], { encoding: 'utf8' });
    expect(hostGit.status, hostGit.stderr || hostGit.stdout).toBe(0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
    if (!result) throw new Error('jail command did not run');
  }, 40_000);

  it('links matching donor node_modules into prepared external-repo worktrees cleanly', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jail-donor-link-'));
    const prevExt = process.env.ALETHEIA_EXTERNAL_REPOS_DIR;
    try {
      const extDir = path.join(root, 'external-repos');
      const donorRepo = path.join(extDir, 'SozoDonor');
      fs.mkdirSync(path.join(donorRepo, 'node_modules', '.bin'), { recursive: true });
      fs.writeFileSync(path.join(donorRepo, 'package.json'), '{"name":"sozo-donor"}\n');
      fs.writeFileSync(path.join(donorRepo, '.gitignore'), 'node_modules/\n');
      fs.writeFileSync(path.join(donorRepo, 'node_modules', '.bin', 'vitest'), '#!/bin/sh\necho ok\n');
      git(donorRepo, ['init', '-b', 'main']);
      git(donorRepo, ['add', 'package.json', '.gitignore']);
      git(donorRepo, ['commit', '-m', 'init']);

      process.env.ALETHEIA_EXTERNAL_REPOS_DIR = extDir;
      const prepared = await prepareTaskWorktree({
        taskId: 'card-donor-link',
        description: 'Inspect https://github.com/kitty99source/SozoDonor',
        worktreesRoot: path.join(root, 'worktrees'),
        artifactsRoot: path.join(root, 'artifacts'),
      });

      expect(prepared.cloned).toBe(true);
      expect(fs.existsSync(path.join(prepared.worktreeDir, 'node_modules', '.bin', 'vitest'))).toBe(true);
      const wtStatus = spawnSync('git', ['-C', prepared.worktreeDir, 'status', '--porcelain'], { encoding: 'utf8' });
      expect(wtStatus.status).toBe(0);
      expect(wtStatus.stdout.trim()).toBe('');
    } finally {
      if (prevExt === undefined) delete process.env.ALETHEIA_EXTERNAL_REPOS_DIR;
      else process.env.ALETHEIA_EXTERNAL_REPOS_DIR = prevExt;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('matches Sozo alias to cached ACC-RemittanceTracker without explicit GitHub slug', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jail-sozo-alias-'));
    const prevExt = process.env.ALETHEIA_EXTERNAL_REPOS_DIR;
    try {
      const extDir = path.join(root, 'external-repos');
      const sozoDir = path.join(extDir, 'ACC-RemittanceTracker');
      fs.mkdirSync(path.join(sozoDir, '.git'), { recursive: true });
      process.env.ALETHEIA_EXTERNAL_REPOS_DIR = extDir;

      const spec = inferCloneSpec('Sozo Phase 1: Remittance import hardening — extend fixture matrix and review-gate tests');
      expect(spec).toEqual({
        kind: 'local',
        repo: sozoDir,
        branch: undefined,
      });
    } finally {
      if (prevExt === undefined) delete process.env.ALETHEIA_EXTERNAL_REPOS_DIR;
      else process.env.ALETHEIA_EXTERNAL_REPOS_DIR = prevExt;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
