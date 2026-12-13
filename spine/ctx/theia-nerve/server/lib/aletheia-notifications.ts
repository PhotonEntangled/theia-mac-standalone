import { randomUUID } from 'node:crypto';
import { broadcast } from '../routes/events.js';

export type NotificationKind =
  | 'task_dispatched'
  | 'task_done'
  | 'task_failed'
  | 'briefing'
  | 'supervisor_action'
  | 'thread_updated'
  | 'todo_changed'
  | 'memory_distilled'
  | 'agent_ping';

export type NotificationSeverity = 'info' | 'warn' | 'critical';

export interface NotificationItem {
  id: string;
  seq: number;
  kind: NotificationKind;
  severity: NotificationSeverity;
  title: string;
  body: string;
  taskId?: string;
  agent?: string;
  createdAt: string;
}

export interface RecordNotificationInput {
  kind: NotificationKind;
  severity?: NotificationSeverity;
  title: string;
  body?: string;
  taskId?: string;
  agent?: string;
  id?: string;
}

const MAX_ITEMS = 500;
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

let nextSeq = 1;
const items: NotificationItem[] = [];

function pruneExpired(nowMs: number): void {
  const cutoff = nowMs - RETENTION_MS;
  while (items.length > 0) {
    const ts = Date.parse(items[0].createdAt);
    if (Number.isFinite(ts) && ts < cutoff) {
      items.shift();
    } else {
      break;
    }
  }
  if (items.length > MAX_ITEMS) {
    items.splice(0, items.length - MAX_ITEMS);
  }
}

export function recordNotification(input: RecordNotificationInput): NotificationItem {
  const nowMs = Date.now();
  pruneExpired(nowMs);

  const item: NotificationItem = {
    id: input.id?.trim() || `notif-${randomUUID().slice(0, 12)}`,
    seq: nextSeq++,
    kind: input.kind,
    severity: input.severity ?? 'info',
    title: String(input.title || input.kind).slice(0, 240),
    body: String(input.body ?? '').slice(0, 1200),
    ...(input.taskId ? { taskId: input.taskId } : {}),
    ...(input.agent ? { agent: input.agent } : {}),
    createdAt: new Date(nowMs).toISOString(),
  };

  items.push(item);
  if (items.length > MAX_ITEMS) {
    items.shift();
  }

  broadcast('aletheia.notification', item);
  return item;
}

export function listNotifications(options: { since?: string; limit?: number } = {}): {
  cursor: string;
  items: NotificationItem[];
} {
  pruneExpired(Date.now());
  const limit = Math.max(1, Math.min(200, Number(options.limit) || 50));
  const sinceNum = options.since ? Number.parseInt(String(options.since), 10) : 0;
  const cursorFloor = Number.isFinite(sinceNum) && sinceNum > 0 ? sinceNum : 0;

  const matched = items.filter((item) => item.seq > cursorFloor);
  const sliced = matched.slice(-limit);
  const latestSeq = sliced.length > 0 ? sliced[sliced.length - 1].seq : (items.length > 0 ? items[items.length - 1].seq : cursorFloor);

  return {
    cursor: String(latestSeq),
    items: sliced,
  };
}

export function clearNotifications(): { cleared: number } {
  const cleared = items.length;
  items.length = 0;
  broadcast('aletheia.notifications_cleared', { cleared, ts: Date.now() });
  return { cleared };
}

export function _resetNotificationsForTest(): void {
  items.length = 0;
  nextSeq = 1;
}
