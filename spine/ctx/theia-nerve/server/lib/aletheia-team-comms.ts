import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { broadcast } from '../routes/events.js';

export type TeamCommKind =
  | 'dispatch'
  | 'handoff'
  | 'tool_start'
  | 'tool_end'
  | 'compile'
  | 'verdict'
  | 'error';

export interface TeamCommEvent {
  id: string;
  ts: number;
  podId?: string;
  taskId?: string;
  fromAgent: string;
  toAgent: string;
  kind: TeamCommKind;
  toolName?: string;
  summary: string;
  detail?: string;
}

const DATA_PATH = path.join(
  process.env.ALETHEIA_DATA_DIR?.trim() || '/srv/aletheia/data',
  'team-comms.json',
);
const MAX_ITEMS = 180;

let loaded = false;
let items: TeamCommEvent[] = [];

function ensureLoaded(): void {
  if (loaded) return;
  loaded = true;
  try {
    if (fs.existsSync(DATA_PATH)) {
      const raw = JSON.parse(fs.readFileSync(DATA_PATH, 'utf-8'));
      if (Array.isArray(raw)) {
        items = raw.slice(-MAX_ITEMS);
      }
    }
  } catch {
    items = [];
  }
}

function persistSoon(): void {
  try {
    fs.mkdirSync(path.dirname(DATA_PATH), { recursive: true });
    const tmp = `${DATA_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(items.slice(-MAX_ITEMS), null, 2));
    fs.renameSync(tmp, DATA_PATH);
  } catch {
    // non-fatal
  }
}

export function recordTeamComm(input: {
  podId?: string;
  taskId?: string;
  fromAgent: string;
  toAgent: string;
  kind: TeamCommKind;
  toolName?: string;
  summary: string;
  detail?: string;
}): TeamCommEvent {
  ensureLoaded();
  const ev: TeamCommEvent = {
    id: `comm-${randomUUID().slice(0, 12)}`,
    ts: Date.now(),
    ...(input.podId ? { podId: input.podId } : {}),
    ...(input.taskId ? { taskId: input.taskId } : {}),
    fromAgent: String(input.fromAgent || 'THEIA Coordinator').slice(0, 80),
    toAgent: String(input.toAgent || 'Specialist').slice(0, 80),
    kind: input.kind,
    ...(input.toolName ? { toolName: String(input.toolName).slice(0, 64) } : {}),
    summary: String(input.summary || '').replace(/\s+/g, ' ').trim().slice(0, 280),
    ...(input.detail ? { detail: String(input.detail).slice(0, 800) } : {}),
  };
  items.push(ev);
  if (items.length > MAX_ITEMS) {
    items.splice(0, items.length - MAX_ITEMS);
  }
  persistSoon();
  try {
    broadcast('team_comm', ev);
  } catch {
    // ignore SSE broadcast failures during unit tests
  }
  return ev;
}

export function listTeamComms(opts: { limit?: number; podId?: string } = {}): TeamCommEvent[] {
  ensureLoaded();
  const limit = Math.min(120, Math.max(1, Number(opts.limit) || 50));
  const filtered = opts.podId
    ? items.filter((i) => i.podId === opts.podId)
    : items;
  return filtered.slice(-limit).reverse();
}

export function clearTeamComms(): { cleared: number } {
  ensureLoaded();
  const count = items.length;
  items = [];
  persistSoon();
  return { cleared: count };
}
