import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  resolveScopedWorkerPath,
  WorkerFsJailError,
  buildTaskWorkspaceDirs,
} from './aletheia-worker-fs.js';
import {
  KanbanStore,
  DependencyNotSatisfiedError,
  type KanbanTask,
} from './kanban-store.js';
import {
  resolvePodStageDependencies,
  checkTaskDependencies,
  advanceReadyDependentTasks,
  blockDownstreamTasksOnUpstreamError,
  buildUpstreamContextBlock,
} from './aletheia-kanban-deps.js';

describe('Scoped Worker Filesystem Path Jail', () => {
  let tmpRoot: string;
  let worktreesDir: string;
  let artifactsDir: string;
  let outsideDir: string;
  let siblingEvilDir: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-worker-fs-'));
    worktreesDir = path.join(tmpRoot, 'worktrees');
    artifactsDir = path.join(tmpRoot, 'kanban-artifacts');
    outsideDir = path.join(tmpRoot, 'outside');
    siblingEvilDir = path.join(tmpRoot, 'worktrees-evil');

    fs.mkdirSync(worktreesDir, { recursive: true });
    fs.mkdirSync(artifactsDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.mkdirSync(siblingEvilDir, { recursive: true });

    fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'classified');
    fs.writeFileSync(path.join(siblingEvilDir, 'evil.txt'), 'evil');
    fs.symlinkSync(outsideDir, path.join(worktreesDir, 'escape-dir'));
    fs.symlinkSync(path.join(outsideDir, 'secret.txt'), path.join(worktreesDir, 'escape-file.txt'));
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('allows paths inside worktrees and kanban-artifacts (including non-existent nested subdirs)', () => {
    const opts = { allowedRoots: [worktreesDir, artifactsDir], defaultRoot: worktreesDir };

    const wt = resolveScopedWorkerPath(path.join(worktreesDir, 'pod-1', 'stage-1', 'spec.md'), opts);
    expect(wt.canonicalPath).toBe(path.join(fs.realpathSync(worktreesDir), 'pod-1', 'stage-1', 'spec.md'));

    const art = resolveScopedWorkerPath(path.join(artifactsDir, 'pod-1', 'report.md'), opts);
    expect(art.canonicalPath).toBe(path.join(fs.realpathSync(artifactsDir), 'pod-1', 'report.md'));

    const rel = resolveScopedWorkerPath('task-a/output.md', opts);
    expect(rel.canonicalPath).toBe(path.join(fs.realpathSync(worktreesDir), 'task-a', 'output.md'));
  });

  it('rejects .. traversal, sibling prefix collisions, symlink escapes, .env, and /etc', () => {
    const opts = { allowedRoots: [worktreesDir, artifactsDir], defaultRoot: worktreesDir };

    // .. traversal
    expect(() => resolveScopedWorkerPath(`${worktreesDir}/../outside/secret.txt`, opts)).toThrowError(WorkerFsJailError);
    expect(() => resolveScopedWorkerPath('../outside/secret.txt', opts)).toThrowError(WorkerFsJailError);

    // Sibling prefix collision (/worktrees-evil must not match /worktrees)
    expect(() => resolveScopedWorkerPath(path.join(siblingEvilDir, 'evil.txt'), opts)).toThrowError(WorkerFsJailError);

    // Symlink escaping jail
    expect(() => resolveScopedWorkerPath(path.join(worktreesDir, 'escape-dir', 'secret.txt'), opts)).toThrowError(WorkerFsJailError);
    expect(() => resolveScopedWorkerPath(path.join(worktreesDir, 'escape-file.txt'), opts)).toThrowError(WorkerFsJailError);

    // .env and secret filenames
    expect(() => resolveScopedWorkerPath(path.join(worktreesDir, '.env'), opts)).toThrowError(WorkerFsJailError);
    expect(() => resolveScopedWorkerPath(path.join(worktreesDir, 'sub', '.env.local'), opts)).toThrowError(WorkerFsJailError);
    expect(() => resolveScopedWorkerPath(path.join(worktreesDir, 'dpi-backend.env'), opts)).toThrowError(WorkerFsJailError);
    expect(() => resolveScopedWorkerPath(path.join(worktreesDir, 'server.pem'), opts)).toThrowError(WorkerFsJailError);

    // System paths
    expect(() => resolveScopedWorkerPath('/etc/passwd', opts)).toThrowError(WorkerFsJailError);
  });

  it('builds sanitized workspace directories under worktrees and kanban-artifacts', () => {
    const dirs = buildTaskWorkspaceDirs('stage-2-redteam', 'software-feature-pod-abc');
    expect(dirs.worktreeDir).toBe('/srv/aletheia/worktrees/software-feature-pod-abc');
    expect(dirs.artifactDir).toBe('/srv/aletheia/data/kanban-artifacts/software-feature-pod-abc/stage-2-redteam');
  });
});

describe('Sequential Stage-Dependency Gating', () => {
  let tmpDir: string;
  let store: KanbanStore;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-kanban-deps-'));
    store = new KanbanStore(path.join(tmpDir, 'tasks.json'));
    await store.init();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('blocks stage 2 until stage 1 completes and blocks stage 3 until stage 2 completes, auto-triggering each next stage', async () => {
    const s1 = await store.createTask({
      title: 'Stage 1: Architecture Spec',
      status: 'todo',
      stageOrder: 1,
      stageId: 'stage_1',
      podId: 'pod-seq',
      createdBy: 'agent:main',
    });
    const s2 = await store.createTask({
      title: 'Stage 2: Security Red-Team',
      status: 'todo',
      stageOrder: 2,
      stageId: 'stage_2',
      podId: 'pod-seq',
      dependsOn: [s1.id],
      createdBy: 'agent:main',
    });
    const s3 = await store.createTask({
      title: 'Stage 3: Implementation Verifier',
      status: 'todo',
      stageOrder: 3,
      stageId: 'stage_3',
      podId: 'pod-seq',
      dependsOn: [s2.id],
      createdBy: 'agent:main',
    });

    // Stage 2 and Stage 3 must refuse premature execution
    await expect(store.executeTask(s2.id, undefined, 'agent:main')).rejects.toThrow(DependencyNotSatisfiedError);
    await expect(store.executeTask(s3.id, undefined, 'agent:main')).rejects.toThrow(DependencyNotSatisfiedError);

    // Execute and complete Stage 1 -> moves to review
    const exec1 = await store.executeTask(s1.id, undefined, 'agent:main');
    await store.completeRun(s1.id, exec1.run!.sessionKey, 'Stage 1 spec complete.');

    // Auto-advance after Stage 1: ONLY Stage 2 should launch, NOT Stage 3
    const launchedAfterS1: string[] = [];
    await advanceReadyDependentTasks(s1.id, store, async (nextTask, allTasks) => {
      launchedAfterS1.push(nextTask.id);
      const ctx = buildUpstreamContextBlock(nextTask, allTasks);
      expect(ctx).toContain('Stage 1 spec complete.');
      await store.executeTask(nextTask.id, undefined, 'agent:main');
    });
    expect(launchedAfterS1).toEqual([s2.id]);

    // Stage 3 still blocked while Stage 2 is in-progress
    await expect(store.executeTask(s3.id, undefined, 'agent:main')).rejects.toThrow(DependencyNotSatisfiedError);

    // Complete Stage 2 -> moves to review -> auto-advance launches Stage 3
    const s2Running = await store.getTask(s2.id);
    await store.completeRun(s2.id, s2Running.run!.sessionKey, 'Stage 2 red-team complete.');

    const launchedAfterS2: string[] = [];
    await advanceReadyDependentTasks(s2.id, store, async (nextTask) => {
      launchedAfterS2.push(nextTask.id);
      await store.executeTask(nextTask.id, undefined, 'agent:main');
    });
    expect(launchedAfterS2).toEqual([s3.id]);
  });

  it('infers software-feature-pod fan-in dependencies and waits for BOTH parallel upstream stages', async () => {
    const teamStages = [
      { stage_id: 'system_architect', input_from: [] },
      { stage_id: 'security_redteam', input_from: [] },
      { stage_id: 'impl_verifier', input_from: ['system_architect', 'security_redteam'] },
    ];
    const plans = resolvePodStageDependencies(
      [
        { title: 'Arch Design' },
        { title: 'Red Team' },
        { title: 'Impl Verifier' },
      ],
      teamStages,
    );

    expect(plans[0]!.upstreamIndices).toEqual([]);
    expect(plans[1]!.upstreamIndices).toEqual([]);
    expect(plans[2]!.upstreamIndices).toEqual([0, 1]);
    expect(plans[2]!.stageOrder).toBe(2);

    const t1 = await store.createTask({ title: 'Arch Design', status: 'todo', createdBy: 'agent:main' });
    const t2 = await store.createTask({ title: 'Red Team', status: 'todo', createdBy: 'agent:main' });
    const t3 = await store.createTask({
      title: 'Impl Verifier',
      status: 'todo',
      dependsOn: [t1.id, t2.id],
      createdBy: 'agent:main',
    });

    // Finish only t1: t3 must NOT be ready yet
    const e1 = await store.executeTask(t1.id);
    await store.completeRun(t1.id, e1.run!.sessionKey, 'Arch done');

    const launchedAfterT1: KanbanTask[] = [];
    await advanceReadyDependentTasks(t1.id, store, async (task) => {
      launchedAfterT1.push(task);
    });
    expect(launchedAfterT1).toHaveLength(0);

    // Finish t2: now t3 becomes ready
    const e2 = await store.executeTask(t2.id);
    await store.completeRun(t2.id, e2.run!.sessionKey, 'Red team done');

    const launchedAfterT2: string[] = [];
    await advanceReadyDependentTasks(t2.id, store, async (task) => {
      launchedAfterT2.push(task.id);
    });
    expect(launchedAfterT2).toEqual([t3.id]);
  });

  it('marks downstream stages blocked when an upstream stage errors', async () => {
    const s1 = await store.createTask({ title: 'Stage 1', status: 'todo', createdBy: 'agent:main' });
    const s2 = await store.createTask({ title: 'Stage 2', status: 'todo', dependsOn: [s1.id], createdBy: 'agent:main' });
    const s3 = await store.createTask({ title: 'Stage 3', status: 'todo', dependsOn: [s2.id], createdBy: 'agent:main' });

    const exec1 = await store.executeTask(s1.id);
    await store.completeRun(s1.id, exec1.run!.sessionKey, undefined, 'Upstream worker timeout');

    const blocked = await blockDownstreamTasksOnUpstreamError(s1.id, 'Upstream worker timeout', store);
    expect(blocked.map((t) => t.id).sort()).toEqual([s2.id, s3.id].sort());

    const s2After = await store.getTask(s2.id);
    const s3After = await store.getTask(s3.id);
    expect(s2After.status).toBe('blocked');
    expect(s3After.status).toBe('blocked');
    expect(s2After.blockedReason).toContain(s1.id);

    const check = checkTaskDependencies(s2After, [await store.getTask(s1.id), s2After, s3After]);
    expect(check.ready).toBe(false);
    expect(check.failed.length).toBeGreaterThan(0);
  });
});
