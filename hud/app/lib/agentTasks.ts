/**
 * The agent tracker: a small standing widget on the home screen that shows
 * every coding or 3D model task the agents are running, and how far along
 * each one is. The full coding widget is still where the steps, the changed
 * files and any approval are; this is the glance.
 *
 * Settings → Appearance → "Agents at work" chooses what comes up when a task
 * starts: the tracker, the full window, or both.
 */

import type { CodeSession, CodeStatus } from './coder';

/** Fired with `{ id }` when a task starts, so an open tracker begins following it. */
export const AGENT_TASK_EVENT = 'jarvis:agent-task';

export type AgentTaskView = 'both' | 'tracker' | 'window';

/** What the user chose to see when a task starts. Read from saved settings; both when nothing is saved. */
export function agentTaskView(): AgentTaskView {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem('jarvis_settings') : null;
    const view = raw ? (JSON.parse(raw) as { agentTaskView?: unknown }).agentTaskView : undefined;
    return view === 'tracker' || view === 'window' ? view : 'both';
  } catch {
    return 'both';
  }
}

/** Puts the tracker on the home screen (if it is not there) and has it follow this task. */
export function trackAgentTask(sessionId: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('jarvis:hud', { detail: { command: 'open', widget: 'agent-tasks' } }));
  // The widget may be mounting in answer to the line above; it also asks for live tasks itself when it mounts.
  window.setTimeout(() => window.dispatchEvent(new CustomEvent(AGENT_TASK_EVENT, { detail: { id: sessionId } })), 0);
}

export type TaskPhase = 'working' | 'waiting' | 'done' | 'failed' | 'stopped';

export function taskPhase(status: CodeStatus, approvals: number): TaskPhase {
  if (status === 'completed') return 'done';
  if (status === 'failed') return 'failed';
  if (status === 'stopped') return 'stopped';
  return status === 'waiting' || approvals > 0 ? 'waiting' : 'working';
}

export interface TaskProgress {
  /** Plan steps finished and in all; both 0 when the agent has not written a plan. */
  done: number;
  total: number;
  /** 0..1 when there is a plan to measure against, otherwise null: progress is not guessed. */
  share: number | null;
  /** The step in hand, when the plan names one. */
  current?: string;
}

/** How far along a task is, from the agent's own plan. With no plan there is no figure, only "working". */
export function taskProgress(session: Pick<CodeSession, 'plan' | 'status'>): TaskProgress {
  const plan = session.plan ?? [];
  const total = plan.length;
  const done = plan.filter((s) => s.status === 'completed').length;
  const current = plan.find((s) => s.status === 'inProgress')?.step;
  if (session.status === 'completed') return { done: total, total, share: 1, current: undefined };
  if (!total) return { done: 0, total: 0, share: null, current };
  // A step in hand counts as half done, so the bar moves when work starts on it.
  const share = Math.min(1, (done + (current ? 0.5 : 0)) / total);
  return { done, total, share, current };
}

/** What to call a task on screen: the model or project name, else the folder, else the request itself. */
export function taskTitle(session: Pick<CodeSession, 'title' | 'project' | 'folder' | 'task' | 'kind'>): string {
  const named = (session.title || session.project || '').trim();
  if (named) return named;
  const folder = (session.folder || '').split(/[\\/]/).filter(Boolean).pop();
  if (folder) return folder;
  const task = (session.task || '').replace(/\s+/g, ' ').trim();
  return task ? (task.length > 48 ? `${task.slice(0, 47)}…` : task) : session.kind === 'cad' ? '3D model' : 'Coding task';
}
