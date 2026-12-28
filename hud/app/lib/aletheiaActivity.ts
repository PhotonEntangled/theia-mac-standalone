/**
 * Watches aletheia-server for the ambient agent feedback loop.
 *
 * The Stage 1 notification card did not ship: /api/aletheia/notifications is
 * still 404. This polls the same read-only MCP-backed data as the Dark Factory
 * widget and diffs it. When the push endpoint exists later, replace poll() with
 * its SSE/WebSocket subscription and feed the same emitAgentActivity() calls.
 */

import { emitAgentActivity } from './agentActivity';
import { notify } from './notify';

const ANNOUNCED_TTL_MS = 90_000;
const announcedAt = new Map<string, number>();

/**
 * Verbally announces high-signal factory events (task finished, failed, or
 * Stop-Briefing raised) via `jarvis:announce`, deduplicated so SSE + 20s
 * polling never speak the same event twice.
 */
function announceFactoryEvent(
  dedupeKey: string,
  title: string,
  spokenPrompt: string,
  level: 'success' | 'warn' | 'info' = 'info',
  spokenLine?: string,
): void {
  if (typeof window === 'undefined') return;
  const now = Date.now();
  const prev = announcedAt.get(dedupeKey);
  if (prev && now - prev < ANNOUNCED_TTL_MS) return;
  announcedAt.set(dedupeKey, now);
  // Prune stale dedupe keys
  if (announcedAt.size > 120) {
    for (const [k, ts] of announcedAt) {
      if (now - ts > ANNOUNCED_TTL_MS) announcedAt.delete(k);
    }
  }
  notify('THEIA Factory', title, level, 9000);
  window.dispatchEvent(
    new CustomEvent('jarvis:announce', {
      detail: { text: spokenPrompt, spokenLine: spokenLine || title },
    }),
  );
}

const POLL_MS = 20_000;
const MCP_SERVER = 'aletheia-mcp-bridge';
type JsonMap = Record<string, unknown>;

function parseJson(value: unknown): JsonMap {
  if (typeof value === 'string') {
    try { return JSON.parse(value) as JsonMap; } catch { return {}; }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonMap : {};
}

async function callAletheia(tool: string, args: JsonMap = {}): Promise<JsonMap> {
  const res = await fetch('/api/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ server: MCP_SERVER, tool, arguments: args }),
    cache: 'no-store',
  });
  const data = await res.json().catch(() => null) as JsonMap | null;
  if (!res.ok) throw new Error(typeof data?.error === 'string' ? data.error : `aletheia activity poll failed (HTTP ${res.status})`);
  const content = Array.isArray(data?.content) ? data.content as JsonMap[] : [];
  const text = content.map((item) => typeof item.text === 'string' ? item.text : '').join('\n');
  return parseJson(text || data);
}

interface FactorySnapshot { status: string; runStatus: string; resultKey: string }
const factory = new Map<string, FactorySnapshot>();
const briefings = new Set<string>();
let factoryReady = false;
let briefingsReady = false;
let leaseReady = false;
let leaseKey = '';
let eventSeq = 0;

function taskSnapshot(task: JsonMap): FactorySnapshot {
  const run = parseJson(task.run);
  const result = typeof task.result === 'string' ? task.result : JSON.stringify(task.result ?? '');
  return { status: String(task.status ?? ''), runStatus: String(run.status ?? ''), resultKey: result.slice(0, 600) };
}

function sameSnapshot(a: FactorySnapshot, b: FactorySnapshot): boolean {
  return a.status === b.status && a.runStatus === b.runStatus && a.resultKey === b.resultKey;
}

function factoryFailure(snapshot: FactorySnapshot): boolean {
  return /failed|error|dead|blocked/i.test(`${snapshot.status} ${snapshot.runStatus}`)
    || /\bbail_out\b|"status"\s*:\s*"(?:failed|blocked)"/i.test(snapshot.resultKey);
}

function factoryTerminal(snapshot: FactorySnapshot): boolean {
  return /done|complete|review|failed|error|dead|blocked/i.test(`${snapshot.status} ${snapshot.runStatus}`);
}

function emitFactoryTask(task: JsonMap, phase: 'dispatched' | 'step' | 'finished' | 'failed'): void {
  const id = String(task.id ?? `task-${++eventSeq}`);
  const title = String(task.title ?? id);
  emitAgentActivity({
    kind: 'factory-task', phase, id: `factory:${id}:${phase}:${++eventSeq}`, taskId: id,
    title, detail: String(task.status ?? ''),
  });
  if (phase === 'finished') {
    announceFactoryEvent(
      `factory:${id}:finished`,
      `Completed: ${title}`,
      `Factory update: "${title}" just finished and is ready for review. Give Ezra a crisp one-sentence spoken heads-up.`,
      'success',
    );
  } else if (phase === 'failed') {
    announceFactoryEvent(
      `factory:${id}:failed`,
      `Alert: ${title}`,
      `Factory alert: "${title}" failed or stalled. Give Ezra a crisp one-sentence spoken heads-up.`,
      'warn',
    );
  }
}

async function pollFactory(): Promise<void> {
  const data = await callAletheia('aletheia_dispatch_factory', { action: 'list', limit: 100 });
  const tasks = Array.isArray(data.items) ? data.items as JsonMap[] : [];
  const next = new Map(tasks.map((task) => [String(task.id ?? ''), taskSnapshot(task)]));
  if (!factoryReady) {
    factoryReady = true;
    factory.clear();
    for (const [id, snapshot] of next) factory.set(id, snapshot);
    return;
  }
  for (const task of tasks) {
    const id = String(task.id ?? '');
    const before = factory.get(id);
    const after = next.get(id)!;
    if (!before) { emitFactoryTask(task, 'dispatched'); continue; }
    if (sameSnapshot(before, after)) continue;
    if (factoryTerminal(after)) emitFactoryTask(task, factoryFailure(after) ? 'failed' : 'finished');
    else emitFactoryTask(task, 'step');
  }
  factory.clear();
  for (const [id, snapshot] of next) factory.set(id, snapshot);
}

async function pollBriefings(): Promise<void> {
  const data = await callAletheia('aletheia_briefings_list', { status: 'all' });
  const rows = Array.isArray(data.briefings) ? data.briefings as JsonMap[] : [];
  const next = new Set(rows.map((row) => String(row.id ?? '')));
  if (!briefingsReady) {
    briefingsReady = true;
    briefings.clear();
    for (const id of next) briefings.add(id);
    return;
  }
  for (const row of rows) {
    const id = String(row.id ?? '');
    if (!id || briefings.has(id)) continue;
    const briefingTitle = String(parseJson(row.envelope).taskTitle ?? 'Stop-Briefing raised');
    emitAgentActivity({
      kind: 'stop-briefing', phase: 'raised', id: `briefing:${id}`, taskId: id,
      title: briefingTitle,
    });
    announceFactoryEvent(
      `briefing:${id}`,
      `Gate A Briefing: ${briefingTitle}`,
      `Stop-Briefing raised for "${briefingTitle}". Give Ezra a crisp one-sentence spoken heads-up that a Gate A decision is waiting.`,
      'warn',
    );
    briefings.add(id);
  }
}

async function pollLeases(): Promise<void> {
  const data = await callAletheia('aletheia_status');
  const leases = parseJson(data.leases);
  const next = JSON.stringify({
    activeCount: leases.activeCount ?? data.activeWriterLeases ?? 0,
    leases: Array.isArray(leases.leases) ? leases.leases : [],
  });
  if (!leaseReady) { leaseReady = true; leaseKey = next; return; }
  if (next === leaseKey) return;
  leaseKey = next;
  emitAgentActivity({ kind: 'factory-lease', phase: 'changed', id: `lease:${++eventSeq}`, title: 'Worker leases changed' });
}

async function poll(): Promise<void> {
  await Promise.allSettled([pollFactory(), pollBriefings(), pollLeases()]);
}

let timer: number | null = null;
let sse: EventSource | null = null;

function handleServerNotification(raw: unknown): void {
  const payload = parseJson(raw);
  const item = payload.data ? parseJson(payload.data) : payload;
  const kind = String(item.kind ?? '');
  const title = String(item.title ?? 'Aletheia update');
  const id = String(item.id ?? `srv-${++eventSeq}`);
  const taskId = typeof item.taskId === 'string' ? item.taskId : undefined;
  const label = typeof item.agent === 'string' ? item.agent : undefined;

  if (kind === 'task_dispatched') {
    emitAgentActivity({ kind: 'factory-task', phase: 'dispatched', id, taskId, label, title });
  } else if (kind === 'task_done') {
    emitAgentActivity({ kind: 'factory-task', phase: 'finished', id, taskId, label, title, ok: true });
    announceFactoryEvent(
      `factory:${taskId || id}:finished`,
      title,
      `Factory update: "${title}" just finished. Give Ezra a crisp one-sentence spoken heads-up.`,
      'success',
    );
  } else if (kind === 'task_failed') {
    emitAgentActivity({ kind: 'factory-task', phase: 'failed', id, taskId, label, title, ok: false });
    announceFactoryEvent(
      `factory:${taskId || id}:failed`,
      title,
      `Factory alert: "${title}" failed or stalled. Give Ezra a crisp one-sentence spoken heads-up.`,
      'warn',
    );
  } else if (kind === 'briefing') {
    emitAgentActivity({ kind: 'stop-briefing', phase: 'raised', id, taskId, label, title });
    announceFactoryEvent(
      `briefing:${taskId || id}`,
      title,
      `Stop-Briefing raised: "${title}". Give Ezra a crisp one-sentence spoken heads-up that a Gate A decision is waiting.`,
      'warn',
    );
  } else if (kind === 'todo_changed') {
    emitAgentActivity({ kind: 'todo-sync', phase: 'changed', id, label, title });
  } else if (kind === 'memory_distilled') {
    emitAgentActivity({ kind: 'memory-sync', phase: 'changed', id, label, title });
  } else if (kind === 'thread_updated' || kind === 'pod_completed' || kind === 'swarm_completed') {
    const detailText = typeof item.body === 'string' ? item.body : undefined;
    emitAgentActivity({
      kind: 'thread-update',
      phase: 'changed',
      id,
      taskId,
      label,
      title,
      detail: detailText,
      ok: kind === 'pod_completed' || kind === 'swarm_completed' ? true : undefined,
    });
    if (kind === 'pod_completed' || kind === 'swarm_completed') {
      announceFactoryEvent(
        `swarm:${taskId || id}:completed`,
        title,
        `${kind === 'swarm_completed' ? 'Swarm' : 'Pod'} completed: "${title}". Give Ezra a crisp one-sentence spoken heads-up.`,
        'success',
      );
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('aletheia:thread-updated', { detail: item }));
    }
  } else {
    emitAgentActivity({ kind: 'server-agent', phase: 'step', id, taskId, label, title });
  }
}

export function startAletheiaActivityWatch(): () => void {
  if (typeof window === 'undefined' || timer) return () => {};
  void poll();
  timer = window.setInterval(() => { void poll(); }, POLL_MS);

  if (typeof EventSource !== 'undefined') {
    try {
      sse = new EventSource('/api/aletheia/events');
      sse.addEventListener('aletheia.notification', (ev) => {
        handleServerNotification((ev as MessageEvent).data);
      });
      const forwardStream = (kind: 'chat' | 'agent' | 'proactive', rawData: unknown) => {
        const raw = parseJson(rawData);
        const data = raw.data ? parseJson(raw.data) : raw;
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('aletheia:stream', { detail: { kind, payload: data } }));
        }
        if (kind === 'agent' && data.stream === 'tool') {
          const toolData = parseJson(data.data);
          const phase = toolData.phase === 'end' ? (toolData.ok === false ? 'failed' : 'finished') : 'started';
          const rawTool = String(toolData.name ?? 'Server Tool').replaceAll('_', ' ');
          emitAgentActivity({
            kind: 'server-agent',
            phase,
            id: String(toolData.callId ?? `srvtool:${++eventSeq}`),
            taskId: 'spine-live',
            label: 'THEIA Spine',
            title: rawTool,
            ok: phase === 'finished' ? true : phase === 'failed' ? false : undefined,
          });
        }
      };
      sse.addEventListener('aletheia.stream.chat', (ev) => forwardStream('chat', (ev as MessageEvent).data));
      sse.addEventListener('aletheia.stream.agent', (ev) => forwardStream('agent', (ev as MessageEvent).data));
      sse.addEventListener('aletheia.stream.proactive', (ev) => forwardStream('proactive', (ev as MessageEvent).data));
      sse.addEventListener('aletheia.tool_activity', (ev) => {
        const raw = parseJson((ev as MessageEvent).data);
        const data = raw.data ? parseJson(raw.data) : raw;
        const rawPhase = String(data.phase ?? 'started');
        const phase: 'started' | 'finished' | 'failed' =
          rawPhase === 'finished' ? 'finished' : rawPhase === 'failed' ? 'failed' : 'started';
        const rawTool = String(data.tool ?? 'Server Tool').replaceAll('_', ' ');
        const rawDetail = typeof data.detail === 'string' && data.detail.trim() ? data.detail.trim() : '';
        const liveTitle = rawDetail && rawDetail !== rawTool ? `${rawTool}: ${rawDetail}` : rawTool;
        emitAgentActivity({
          kind: 'server-agent',
          phase,
          id: String(data.id ?? `srvtool:${++eventSeq}`),
          taskId: 'spine-live',
          label: typeof data.agent === 'string' ? data.agent : 'THEIA Spine',
          title: liveTitle,
          detail: rawDetail || undefined,
          ok: phase === 'finished' ? true : phase === 'failed' ? false : undefined,
        });
      });
      sse.addEventListener('team_comm', (ev) => {
        const raw = parseJson((ev as MessageEvent).data);
        const data = raw.data ? parseJson(raw.data) : raw;
        emitAgentActivity({
          kind: 'server-agent',
          phase: 'step',
          id: String(data.id ?? `comm:${++eventSeq}`),
          taskId: typeof data.taskId === 'string' ? data.taskId : undefined,
          label: typeof data.fromAgent === 'string' ? data.fromAgent : 'Coordinator',
          title: String(data.summary ?? 'Team handoff'),
        });
      });
      sse.addEventListener('memory.changed', (ev) => {
        const data = parseJson((ev as MessageEvent).data);
        emitAgentActivity({
          kind: 'memory-sync',
          phase: 'changed',
          id: `mem:${++eventSeq}`,
          title: String(parseJson(data.data).action ?? 'Vault updated'),
        });
      });
    } catch {
      // Fall back silently to polling when SSE is unavailable.
    }
  }

  return () => {
    if (timer) window.clearInterval(timer);
    timer = null;
    if (sse) {
      sse.close();
      sse = null;
    }
  };
}
