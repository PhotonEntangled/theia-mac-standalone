/**
 * Async execute (202 + idempotency) and queued-card cancel.
 * ALETHEIA_MODE is supplied by the gateway mock so the suite does not call a model.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Hono } from 'hono';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { KanbanTask } from '../lib/kanban-store.js';

let tmpDir: string;
const spawnMock = vi.fn(async () => ({ childSessionKey: 'agent:main:subagent:test', runId: 'run-test' }));

beforeEach(async () => {
  vi.resetModules();
  spawnMock.mockClear();
  tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'kanban-control-'));
  process.env.ALETHEIA_MODE = 'true';
  vi.doMock('../middleware/rate-limit.js', () => ({
    rateLimitGeneral: vi.fn((_c: unknown, next: () => Promise<void>) => next()),
  }));
  vi.doMock('../lib/aletheia-gateway.js', () => ({
    ALETHEIA_MODE: true,
    DEFAULT_WORKER_MODEL: 'deepseek/deepseek-v4.1-flash',
    assertNoGrok: (model: string) => {
      if (/grok|xai|claude|anthropic/i.test(model)) throw new Error(`VETO_GROK_PROVIDER ${model}`);
    },
    buildWorkerFilesystemInstructions: () => '=== SCOPED WORKSPACE & FILESYSTEM TOOLS ===',
    compileMetaPromptForTask: vi.fn(async () => ({
      compiledSystemPrompt: 'sys',
      compiledTaskPrompt: 'task',
      criticRubric: ['rubric'],
    })),
    launchQueuedKanbanTask: vi.fn(),
    spawnAndRunWorkerSubagent: spawnMock,
  }));
  vi.doMock('../lib/gateway-client.js', () => ({ invokeGatewayTool: vi.fn(async () => ({})) }));
  vi.doMock('../lib/gateway-rpc.js', () => ({ gatewayRpcCall: vi.fn(async () => ({ sessions: [] })) }));
});

afterEach(async () => {
  try {
    const mod = await import('./kanban.js');
    await mod.cleanupKanbanPollers();
  } catch {
    // route module may not have loaded
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
  await fs.promises.rm(tmpDir, { recursive: true, force: true });
});

async function buildApp(): Promise<Hono> {
  const storeModule = await import('../lib/kanban-store.js');
  const store = new storeModule.KanbanStore(path.join(tmpDir, 'tasks.json'));
  await store.init();
  storeModule.setKanbanStore(store);
  const mod = await import('./kanban.js');
  const app = new Hono();
  app.route('/', mod.default);
  return app;
}

function post(body: unknown): RequestInit {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

async function waitFor(check: () => void): Promise<void> {
  let last: unknown;
  for (let i = 0; i < 50; i += 1) {
    try {
      check();
      return;
    } catch (err) {
      last = err;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  throw last;
}

describe('kanban control plane', () => {
  it('cancels a never-started queued card through the abort API', async () => {
    const app = await buildApp();
    const created = await app.request('/api/kanban/tasks', post({
      title: 'Never-started queued card',
      createdBy: 'operator',
      status: 'todo',
    }));
    expect(created.status).toBe(201);
    const task = await created.json() as KanbanTask;

    const before = await app.request('/api/kanban/tasks');
    const beforeBody = await before.json() as { items: KanbanTask[] };
    expect(beforeBody.items.some((item) => item.id === task.id)).toBe(true);

    const cancelled = await app.request(`/api/kanban/tasks/${task.id}/abort`, post({
      note: 'Remove queued card',
    }));
    expect(cancelled.status).toBe(200);
    expect(await cancelled.json()).toEqual({ ok: true, id: task.id, state: 'deleted' });

    const after = await app.request('/api/kanban/tasks');
    const afterBody = await after.json() as { items: KanbanTask[] };
    expect(afterBody.items.some((item) => item.id === task.id)).toBe(false);
  });

  it('returns 202 immediately and reuses an idempotency key', async () => {
    const app = await buildApp();
    const created = await app.request('/api/kanban/tasks', post({
      title: 'Dispatch once',
      createdBy: 'operator',
      idempotencyKey: 'desktop-retry-key-1',
    }));
    expect(created.status).toBe(201);
    const task = await created.json() as KanbanTask;

    const replay = await app.request('/api/kanban/tasks', post({
      title: 'Dispatch once',
      createdBy: 'operator',
      idempotencyKey: 'desktop-retry-key-1',
    }));
    expect(replay.status).toBe(200);
    const replayed = await replay.json() as KanbanTask;
    expect(replayed.id).toBe(task.id);

    const startedAt = Date.now();
    const exec = await app.request(`/api/kanban/tasks/${task.id}/execute`, post({
      idempotencyKey: 'desktop-retry-key-1',
    }));
    expect(Date.now() - startedAt).toBeLessThan(5_000);
    expect(exec.status).toBe(202);
    const running = await exec.json() as KanbanTask;
    expect(running.id).toBe(task.id);
    expect(running.status).toBe('in-progress');
    expect(running.run?.status).toBe('running');

    await waitFor(() => {
      expect(spawnMock).toHaveBeenCalledTimes(1);
    });

    const second = await app.request(`/api/kanban/tasks/${task.id}/execute`, post({
      idempotencyKey: 'desktop-retry-key-1',
    }));
    expect(second.status).toBe(202);
    const again = await second.json() as KanbanTask;
    expect(again.id).toBe(task.id);
    expect(spawnMock).toHaveBeenCalledTimes(1);

    const other = await app.request('/api/kanban/tasks', post({
      title: 'Dispatch once',
      createdBy: 'operator',
    }));
    const otherTask = await other.json() as KanbanTask;
    const redirected = await app.request(`/api/kanban/tasks/${otherTask.id}/execute`, post({
      idempotencyKey: 'desktop-retry-key-1',
    }));
    expect(redirected.status).toBe(202);
    const redirectedBody = await redirected.json() as KanbanTask;
    expect(redirectedBody.id).toBe(task.id);
    expect(spawnMock).toHaveBeenCalledTimes(1);
  });

  it('cancels a queued card with a dead run, refuses an active run, and is idempotent', async () => {
    const app = await buildApp();
    const created = await app.request('/api/kanban/tasks', post({
      title: 'Queued duplicate',
      createdBy: 'operator',
      status: 'todo',
    }));
    const task = await created.json() as KanbanTask;

    const exec = await app.request(`/api/kanban/tasks/${task.id}/execute`, post({}));
    expect(exec.status).toBe(202);
    const refused = await app.request(`/api/kanban/tasks/${task.id}/cancel`, post({}));
    expect(refused.status).toBe(409);
    const refusedBody = await refused.json() as { error: string };
    expect(refusedBody.error).toBe('active_run');

    const aborted = await app.request(`/api/kanban/tasks/${task.id}/abort`, post({ note: 'dead run' }));
    expect(aborted.status).toBe(200);
    const queued = await aborted.json() as KanbanTask;
    expect(queued.status).toBe('todo');
    expect(queued.run?.status).toBe('aborted');

    const removed = await app.request(`/api/kanban/tasks/${task.id}/cancel`, post({}));
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ ok: true, id: task.id, state: 'deleted' });

    const repeat = await app.request(`/api/kanban/tasks/${task.id}/cancel`, post({}));
    expect(repeat.status).toBe(200);
    expect(await repeat.json()).toEqual({ ok: true, id: task.id, state: 'deleted' });

    const missing = await app.request('/api/kanban/tasks/missing');
    expect(missing.status).toBe(404);
  });

  it('does not let DELETE remove a card with an active run', async () => {
    const app = await buildApp();
    const created = await app.request('/api/kanban/tasks', post({
      title: 'Running card',
      createdBy: 'operator',
    }));
    const task = await created.json() as KanbanTask;
    const exec = await app.request(`/api/kanban/tasks/${task.id}/execute`, post({}));
    expect(exec.status).toBe(202);
    const deleted = await app.request(`/api/kanban/tasks/${task.id}`, { method: 'DELETE' });
    expect(deleted.status).toBe(409);
    const body = await deleted.json() as { error: string };
    expect(body.error).toBe('active_run');
  });
});
