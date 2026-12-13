/** One stream for local tools, coding sessions and aletheia-server agent work. */

import type { CodeSession } from './coder';

export const AGENT_ACTIVITY_EVENT = 'jarvis:agent-activity';

export type AgentActivityKind =
  | 'tool'
  | 'coding-session'
  | 'factory-task'
  | 'factory-lease'
  | 'stop-briefing'
  | 'server-agent'
  | 'thread-update'
  | 'todo-sync'
  | 'memory-sync'
  | 'cron-run';
export type AgentActivityPhase =
  | 'start' | 'end' | 'started' | 'dispatched' | 'step' | 'step-started'
  | 'file-changed' | 'finished' | 'failed' | 'raised' | 'changed';

export interface AgentActivityEvent {
  kind: AgentActivityKind;
  phase: AgentActivityPhase;
  id: string;
  title: string;
  detail?: string;
  taskId?: string;
  name?: string;
  label?: string;
  toolkit?: string;
  ok?: boolean;
  at: number;
}

export function emitAgentActivity(event: Omit<AgentActivityEvent, 'at'> & { at?: number }): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<AgentActivityEvent>(AGENT_ACTIVITY_EVENT, {
    detail: { ...event, at: event.at ?? Date.now() },
  }));
}

export function subscribeAgentActivity(listener: (event: AgentActivityEvent) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const onChange = (event: Event) => {
    const detail = (event as CustomEvent<AgentActivityEvent>).detail;
    if (detail) listener(detail);
  };
  window.addEventListener(AGENT_ACTIVITY_EVENT, onChange);
  return () => window.removeEventListener(AGENT_ACTIVITY_EVENT, onChange);
}

type SessionActivity = Pick<CodeSession, 'id' | 'status' | 'plan' | 'files'>;

/** Pure session diff shared by every poller, so two widgets cannot duplicate events. */
export function diffCodeSessionActivity(previous: SessionActivity, next: SessionActivity): Array<Omit<AgentActivityEvent, 'at'>> {
  const events: Array<Omit<AgentActivityEvent, 'at'>> = [];
  const beforeSteps = new Map(previous.plan.map((step) => [step.step, step.status]));
  for (const step of next.plan) {
    if (step.status === 'inProgress' && beforeSteps.get(step.step) !== 'inProgress') {
      events.push({ kind: 'coding-session', phase: 'step-started', id: `${next.id}:step:${step.step}`, taskId: next.id, title: step.step });
    }
  }
  const beforeFiles = new Map(previous.files.map((file) => [`${file.kind}:${file.path}`, file]));
  for (const file of next.files) {
    const key = `${file.kind}:${file.path}`;
    const before = beforeFiles.get(key);
    if (!before || before.added !== file.added || before.removed !== file.removed) {
      events.push({
        kind: 'coding-session', phase: 'file-changed', id: `${next.id}:file:${key}`, taskId: next.id,
        title: file.path, detail: `${file.kind} (+${file.added} / -${file.removed})`,
      });
    }
  }
  const wasLive = previous.status === 'starting' || previous.status === 'running' || previous.status === 'waiting';
  const isLive = next.status === 'starting' || next.status === 'running' || next.status === 'waiting';
  if (wasLive && !isLive) {
    events.push({
      kind: 'coding-session', phase: next.status === 'failed' ? 'failed' : 'finished',
      id: `${next.id}:finished`, taskId: next.id, title: next.id, detail: next.status,
    });
  }
  return events;
}

const observedSessions = new Map<string, SessionActivity>();

/** Emits only changes since the last observation of this session. */
export function observeCodeSession(session: SessionActivity): void {
  const previous = observedSessions.get(session.id);
  observedSessions.set(session.id, session);
  if (!previous) {
    const live = session.status === 'starting' || session.status === 'running' || session.status === 'waiting';
    if (live) {
      emitAgentActivity({ kind: 'coding-session', phase: 'started', id: `${session.id}:started`, taskId: session.id, title: session.id });
    }
    return;
  }
  for (const event of diffCodeSessionActivity(previous, session)) emitAgentActivity(event);
}
