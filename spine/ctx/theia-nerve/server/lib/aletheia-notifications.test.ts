import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  _resetNotificationsForTest,
  clearNotifications,
  listNotifications,
  recordNotification,
} from './aletheia-notifications.js';
import { KanbanStore, setKanbanStore } from './kanban-store.js';
import kanbanApp from '../routes/kanban.js';

describe('Aletheia notifications clear & Kanban clear-stale', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'theia-clear-test-'));
  const storePath = path.join(tmpDir, 'kanban.json');

  beforeEach(async () => {
    _resetNotificationsForTest();
    const store = new KanbanStore(storePath);
    await store.reset();
    setKanbanStore(store);
  });

  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('clears buffered agent comms notifications cleanly', () => {
    recordNotification({ kind: 'task_done', title: 'Done 1', body: 'ok' });
    recordNotification({ kind: 'task_failed', title: 'Fail 2', body: 'err' });
    expect(listNotifications().items.length).toBe(2);

    const res = clearNotifications();
    expect(res.cleared).toBe(2);
    expect(listNotifications().items.length).toBe(0);
  });

  it('clear-stale removes done/cancelled tasks, preserves todo/in-progress/review, and rejects non-terminal filter', async () => {
    const create = async (title: string) => {
      const r = await kanbanApp.request('/api/kanban/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, priority: 'normal' }),
      });
      expect(r.status).toBe(201);
      return (await r.json()) as { id: string; version: number };
    };

    const todoTask = await create('Keep queued task');
    const doneTask = await create('Clear done task');
    const cancelledTask = await create('Clear cancelled task');
    const activeTask = await create('Keep active task');

    const patchStatus = async (t: { id: string; version: number }, status: string) => {
      const r = await kanbanApp.request(`/api/kanban/tasks/${t.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status, version: t.version }),
      });
      expect(r.status).toBe(200);
    };

    await patchStatus(doneTask, 'done');
    await patchStatus(cancelledTask, 'cancelled');
    await patchStatus(activeTask, 'in-progress');

    // Non-terminal status must be rejected with 400
    const bad = await kanbanApp.request('/api/kanban/tasks/clear-stale', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ statuses: ['todo'] }),
    });
    expect(bad.status).toBe(400);

    const ok = await kanbanApp.request('/api/kanban/tasks/clear-stale', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { ok: boolean; clearedCount: number; clearedIds: string[] };
    expect(body.ok).toBe(true);
    expect(body.clearedCount).toBe(2);
    expect(body.clearedIds.sort()).toEqual([cancelledTask.id, doneTask.id].sort());

    const remainingRes = await kanbanApp.request('/api/kanban/tasks?limit=50');
    const remaining = (await remainingRes.json()) as { items: Array<{ id: string }> };
    const remainingIds = remaining.items.map((x) => x.id).sort();
    expect(remainingIds).toEqual([activeTask.id, todoTask.id].sort());
  });
});
