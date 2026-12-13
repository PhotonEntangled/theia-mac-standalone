import { describe, expect, it, vi } from 'vitest';
import type { KanbanTask } from './kanban-store.js';
import {
  MAX_WORKER_POLLS,
  classifyDpiWorkerPollResult,
  reconcileOrphanedKanbanRuns,
} from './aletheia-gateway.js';

function makeInProgressTask(overrides: Partial<KanbanTask> = {}): KanbanTask {
  return {
    id: 'factory-stage-1-test-task',
    title: '[Factory Stage 1] Implement: Test Remediation',
    description: 'Implement phase changes',
    status: 'in-progress',
    priority: 'high',
    createdBy: 'operator',
    createdAt: 1000,
    updatedAt: 1000,
    version: 2,
    labels: ['dark-factory', 'harness-infra-specialist', 'stage_1'],
    columnOrder: 0,
    podId: 'software-feature-pod-test',
    run: {
      sessionKey: 'kb-factory-stage-1-test-task-1000',
      childSessionKey: 'agent:main:subagent:factory-stage-1-test-task-abcd',
      startedAt: 1000,
      status: 'running',
    },
    feedback: [],
    ...overrides,
  };
}

describe('reconcileOrphanedKanbanRuns', () => {
  it('Case A: re-attaches to a still-busy dpi-backend session, polls until idle, and finalizes the task', async () => {
    const task = makeInProgressTask();
    const stopMonitor = vi.fn();
    const finalizeRun = vi.fn().mockResolvedValue(undefined);
    let sessionBusy = true;

    const fakeStore = {
      listTasks: vi.fn().mockResolvedValue({ items: [task], total: 1 }),
      completeRun: vi.fn().mockResolvedValue(task),
      getTask: vi.fn().mockResolvedValue(task),
      updateTask: vi.fn().mockResolvedValue(task),
    } as unknown as Parameters<typeof reconcileOrphanedKanbanRuns>[0]['store'];

    const res = await reconcileOrphanedKanbanRuns({
      store: fakeStore,
      listDpiSessions: vi.fn().mockResolvedValue([
        {
          id: 'dpi-live-1',
          name: 'harness-infra-specialist: [Factory Stage 1] Implement: Test Remediation (agent:main:sub',
          busy: true,
        },
      ]),
      getDpiSession: vi.fn().mockImplementation(async () => ({
        id: 'dpi-live-1',
        name: 'harness-infra-specialist: [Factory Stage 1] Implement: Test Remediation',
        busy: sessionBusy,
      })),
      getDpiLastAssistantText: vi.fn().mockResolvedValue('Final Stage 1 Report deliverable'),
      readArtifactDeliverable: vi.fn().mockReturnValue(''),
      startToolMonitor: vi.fn().mockReturnValue(stopMonitor),
      finalizeRun,
      pollIntervalMs: 5,
      maxWatchMs: 500,
    });

    expect(res).toEqual({ reattached: 1, finalized: 0, failed: 0 });
    sessionBusy = false;

    await vi.waitFor(() => {
      expect(finalizeRun).toHaveBeenCalledTimes(1);
    }, { timeout: 1000 });

    expect(finalizeRun).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: task.id,
        runKey: task.run?.sessionKey,
        finalText: 'Final Stage 1 Report deliverable',
        workerRole: 'harness-infra-specialist',
        podId: 'software-feature-pod-test',
      }),
    );
    expect(stopMonitor).toHaveBeenCalled();
  });

  it('Case B: immediately finalizes an already-finished dpi-backend session using transcript text', async () => {
    const task = makeInProgressTask();
    const finalizeRun = vi.fn().mockResolvedValue(undefined);
    const fakeStore = {
      listTasks: vi.fn().mockResolvedValue({ items: [task], total: 1 }),
      completeRun: vi.fn().mockResolvedValue(task),
      getTask: vi.fn().mockResolvedValue(task),
      updateTask: vi.fn().mockResolvedValue(task),
    } as unknown as Parameters<typeof reconcileOrphanedKanbanRuns>[0]['store'];

    const res = await reconcileOrphanedKanbanRuns({
      store: fakeStore,
      listDpiSessions: vi.fn().mockResolvedValue([
        {
          id: 'dpi-done-1',
          name: 'harness-infra-specialist: [Factory Stage 1] Implement: Test Remediation (agent:main:sub',
          busy: false,
        },
      ]),
      getDpiSession: vi.fn().mockResolvedValue({
        id: 'dpi-done-1',
        busy: false,
      }),
      getDpiLastAssistantText: vi.fn().mockResolvedValue('Completed report from transcript'),
      readArtifactDeliverable: vi.fn().mockReturnValue(''),
      finalizeRun,
    });

    expect(res).toEqual({ reattached: 0, finalized: 1, failed: 0 });
    expect(finalizeRun).toHaveBeenCalledTimes(1);
    expect(finalizeRun).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: task.id,
        finalText: 'Completed report from transcript',
      }),
    );
  });

  it('Case C: fails zombie in-progress tasks cleanly when durable worker session is missing', async () => {
    const task = makeInProgressTask();
    const downstream = makeInProgressTask({
      id: 'factory-stage-2-test-task',
      title: '[Factory Stage 2] Review',
      status: 'todo',
      dependsOn: [task.id],
      run: undefined,
    });
    const completeRun = vi.fn().mockResolvedValue({ ...task, status: 'todo' });
    const updateTask = vi.fn().mockResolvedValue(downstream);
    const fakeStore = {
      listTasks: vi.fn()
        .mockResolvedValueOnce({ items: [task], total: 1 })
        .mockResolvedValueOnce({ items: [task, downstream], total: 2 }),
      completeRun,
      getTask: vi.fn().mockResolvedValue(task),
      updateTask,
    } as unknown as Parameters<typeof reconcileOrphanedKanbanRuns>[0]['store'];

    const res = await reconcileOrphanedKanbanRuns({
      store: fakeStore,
      listDpiSessions: vi.fn().mockResolvedValue([]),
      getDpiSession: vi.fn().mockResolvedValue(null),
      getDpiLastAssistantText: vi.fn().mockResolvedValue(''),
      readArtifactDeliverable: vi.fn().mockReturnValue(''),
    });

    expect(res).toEqual({ reattached: 0, finalized: 0, failed: 1 });
    expect(completeRun).toHaveBeenCalledWith(
      task.id,
      task.run?.sessionKey,
      undefined,
      'interrupted_by_restart: durable worker session not found',
    );
    expect(updateTask).toHaveBeenCalledWith(
      downstream.id,
      downstream.version,
      expect.objectContaining({
        status: 'blocked',
      }),
      'agent:main',
    );
  });
});

describe('classifyDpiWorkerPollResult (poll-loop guard)', () => {
  it('raises the worker poll limit to handle long multi-phase pods', () => {
    expect(MAX_WORKER_POLLS).toBeGreaterThanOrEqual(22);
  });

  it('returns still_running when status is running at poll cap so AUTOMATIC REQUEUE is NOT injected', () => {
    expect(classifyDpiWorkerPollResult({ status: 'running', answer: { text: '' } })).toEqual({
      kind: 'still_running',
    });
    expect(classifyDpiWorkerPollResult({ status: 'queued' })).toEqual({
      kind: 'still_running',
    });
  });

  it('returns empty_done only when durable-pi explicitly finished done with no answer text', () => {
    expect(classifyDpiWorkerPollResult({ status: 'done', answer: { text: '' } })).toEqual({
      kind: 'empty_done',
    });
    expect(classifyDpiWorkerPollResult({ status: 'done', answer: { text: 'Deliverable ready' } })).toEqual({
      kind: 'done',
      finalText: 'Deliverable ready',
    });
  });
});
