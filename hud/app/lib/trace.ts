/**
 * Jarvis's flight recorder: what he heard, which tools he chose and with what
 * arguments, what each one returned, what he said back, what the voice
 * service did, and what the Agent Engine is doing. The terminal widget reads
 * this to explain a turn end to end.
 *
 * Kept in memory only (it holds what the user said and tool results), capped,
 * and cleared on reload.
 */

import { onError, type ErrorEntry } from './errorBus';

export type TraceKind = 'heard' | 'said' | 'tool' | 'voice' | 'agent' | 'shell' | 'error' | 'screen' | 'note';
export type TraceStatus = 'running' | 'ok' | 'fail' | 'warn' | 'info';

export interface TraceEvent {
  id: string;
  at: number;
  kind: TraceKind;
  status: TraceStatus;
  /** One line: the utterance, the tool name, the event. */
  title: string;
  /** A short secondary line: an argument summary, an error. */
  subtitle?: string;
  /** Full detail for the expanded view. */
  args?: unknown;
  result?: unknown;
  durationMs?: number;
  /** Which voice service the turn went through. */
  via?: string;
  /** Problems spotted automatically, e.g. "Called 3 times in 10s". */
  flags?: string[];
  /** Conversation turn: increments each time the user is heard. */
  turn: number;
}

const MAX_EVENTS = 800;
const events: TraceEvent[] = [];
const listeners = new Set<() => void>();
let turn = 0;
let seq = 0;
let notifyQueued = false;
/** A stable copy for readers: replaced only when something changed. */
let snapshot: TraceEvent[] = [];

function changed() {
  // Many events can land in one tick (a burst of tool calls); redraw once.
  if (notifyQueued) return;
  notifyQueued = true;
  queueMicrotask(() => {
    notifyQueued = false;
    snapshot = events.slice();
    listeners.forEach((fn) => fn());
  });
}

function push(event: Omit<TraceEvent, 'id' | 'at' | 'turn'> & { at?: number }): TraceEvent {
  const full: TraceEvent = { id: `t${Date.now().toString(36)}-${(seq++).toString(36)}`, at: Date.now(), turn, ...event };
  events.push(full);
  if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS);
  changed();
  return full;
}

function update(id: string, patch: Partial<TraceEvent>) {
  const i = events.findIndex((e) => e.id === id);
  if (i < 0) return;
  events[i] = { ...events[i], ...patch };
  changed();
}

export function getTrace(): TraceEvent[] {
  return snapshot;
}

export function onTrace(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function clearTrace() {
  events.length = 0;
  changed();
}

// ── What was said ───────────────────────────────────────────────────────────

let currentVia = '';
export function setTraceVia(via: string) {
  currentVia = via;
}

export function traceHeard(text: string) {
  const t = text.trim();
  if (!t) return;
  turn += 1;
  push({ kind: 'heard', status: 'info', title: t, via: currentVia || undefined });
}

export function traceSaid(text: string) {
  const t = text.trim();
  if (!t) return;
  push({ kind: 'said', status: 'info', title: t, via: currentVia || undefined });
}

/** Records a turn pulled from the shared spine (e.g. Mobile/Cockpit) without duplicating local turns. */
export function traceRemoteTurn(role: 'user' | 'jarvis', text: string, at?: number, via = 'mobile') {
  const t = text.trim();
  if (!t) return;
  const kind: TraceKind = role === 'user' ? 'heard' : 'said';
  const norm = t.replace(/\s+/g, ' ');
  const alreadyPresent = events.some(
    (e) => e.kind === kind && e.title.replace(/\s+/g, ' ') === norm,
  );
  if (alreadyPresent) return;
  if (kind === 'heard') turn += 1;
  push({
    kind,
    status: 'info',
    title: t,
    via,
    at: typeof at === 'number' && Number.isFinite(at) && at > 0 ? at : Date.now(),
  });
}

/** Where a message Jarvis received (but the user did not say) came from, judged by its wording. */
function noteSource(text: string): string {
  if (text.startsWith('[[jarvis-status]]')) return /approval/i.test(text) ? 'approval prompt' : 'background task result';
  if (/^This is an automated briefing/i.test(text)) return 'automation';
  if (/automation|trigger phrase/i.test(text.slice(0, 200))) return 'automation list';
  if (/^Saved custom widgets|widget is (updated|built)|Building the widget failed/i.test(text)) return 'widget builder';
  if (/connected apps|Settings → Connect/i.test(text.slice(0, 300))) return 'connected apps';
  if (/pasted the following text/i.test(text)) return 'HUD paste';
  if (/image.* on screen/i.test(text)) return 'photos';
  return 'app';
}

/**
 * A message the app sent to Jarvis that the user did not say: a background
 * task finishing, an automation, a widget button, an updated list. "prompt"
 * makes him reply; "context" is meant to be silent, but models sometimes act
 * on it anyway, so both are logged. Anything Jarvis does with no "YOU" line
 * before it should have one of these.
 */
export function traceNote(text: string, mode: 'prompt' | 'context') {
  const t = text.trim();
  if (!t) return;
  push({
    kind: 'note',
    status: mode === 'prompt' ? 'warn' : 'info',
    title: `${mode === 'prompt' ? 'Asked Jarvis to reply' : 'Background context'} · ${noteSource(t)}`,
    subtitle: t.replace(/^\[\[jarvis-status\]\]\s*/, '').replace(/\s+/g, ' ').slice(0, 140),
    result: t,
    via: currentVia || undefined,
  });
}

// ── Tools ───────────────────────────────────────────────────────────────────

/** Short readable form of a tool's arguments, for the one-line view. */
export function summariseArgs(args: unknown): string {
  if (!args || typeof args !== 'object') return '';
  const parts: string[] = [];
  for (const [key, value] of Object.entries(args as Record<string, unknown>)) {
    if (value === undefined || value === null || value === '') continue;
    let shown = typeof value === 'string' ? value : JSON.stringify(value);
    if (shown.length > 60) shown = `${shown.slice(0, 57)}…`;
    parts.push(`${key}=${typeof value === 'string' ? `"${shown}"` : shown}`);
  }
  return parts.join('  ');
}

/** Pulls the one thing worth seeing from a tool's result: its error, or its message. */
function resultLine(result: unknown): string | undefined {
  if (!result || typeof result !== 'object') return undefined;
  const r = result as Record<string, unknown>;
  for (const key of ['error', 'message', 'note', 'summary', 'reason', 'instruction', 'status']) {
    if (typeof r[key] === 'string' && (r[key] as string).trim()) return (r[key] as string).trim().slice(0, 160);
  }
  return undefined;
}

/** Things worth flagging about a call before it even runs. */
function flagsFor(name: string, args: Record<string, unknown>): string[] {
  const flags: string[] = [];
  const key = `${name}:${JSON.stringify(args)}`;
  const recent = events.filter((e) => e.kind === 'tool' && e.at > Date.now() - 10_000 && `${e.title}:${JSON.stringify(e.args)}` === key);
  if (recent.length) flags.push(`Same call ${recent.length + 1}× in 10s`);
  const sameTurn = events.filter((e) => e.kind === 'tool' && e.turn === turn && e.status === 'running');
  if (sameTurn.length >= 2) flags.push(`${sameTurn.length + 1} tools running at once`);
  if (name === 'navigate_to_page' && args.page === 'round-display') flags.push('Switched to round-display mode');
  if (name === 'computer_use') flags.push('Computer use (slow, last resort)');
  if (name === 'desktop_mode' && args.action === 'enable') flags.push('Hid the full app (desktop mode)');
  // A call with nothing from the user in the last 20 seconds: something else prompted it.
  const lastHeard = [...events].reverse().find((e) => e.kind === 'heard');
  const lastNote = [...events].reverse().find((e) => e.kind === 'note');
  // A follow-up call straight after another tool's result is part of the same turn.
  const midTurn = events.some((e) => e.kind === 'tool' && (e.status === 'running' || (e.at + (e.durationMs ?? 0) > Date.now() - 8_000)));
  // Only meaningful when this voice service reports what the user said at all;
  // the backup voice may not, and then every call would look unprompted.
  if (lastHeard && lastHeard.via === (currentVia || undefined) && lastHeard.at < Date.now() - 20_000 && !midTurn) {
    flags.push(lastNote && lastNote.at > Date.now() - 20_000 ? `Prompted by: ${lastNote.title.split(' · ')[1]}` : 'Nothing heard from you just before this');
  }
  return flags;
}

/** Records a tool call. Call the returned function with the result when it finishes. */
export function traceToolStart(name: string, args: Record<string, unknown>): (result: unknown, ok: boolean) => void {
  const started = Date.now();
  const event = push({
    kind: 'tool',
    status: 'running',
    title: name,
    subtitle: summariseArgs(args),
    args,
    via: currentVia || undefined,
    flags: flagsFor(name, args),
  });
  return (result, ok) => {
    const line = resultLine(result);
    update(event.id, {
      status: ok ? (line && /did not|could not|not found|failed|refused/i.test(line) ? 'warn' : 'ok') : 'fail',
      result,
      durationMs: Date.now() - started,
      subtitle: [event.subtitle, line ? `→ ${line}` : ''].filter(Boolean).join('   '),
    });
  };
}

// ── Voice service ───────────────────────────────────────────────────────────

export function traceVoice(title: string, status: TraceStatus = 'info', detail?: unknown) {
  push({ kind: 'voice', status, title, result: detail, via: currentVia || undefined });
}

// ── Agent Engine ────────────────────────────────────────────────────────────

export interface AgentTaskView {
  id: string;
  objective: string;
  status: string;
  activity: string;
  summary?: string;
  verified?: boolean;
  steps?: Array<{
    id: number;
    tool: string;
    args: Record<string, unknown>;
    label: string;
    status: string;
    thought?: string;
    result?: { success?: boolean; error_code?: string; error?: string; preview?: string };
  }>;
  usage?: { model?: string; modelCalls?: number; toolCalls?: number; escalated?: boolean };
  approval?: { reason: string; detail: string };
  startedAt: string;
  durationMs?: number;
}

const agentEvents = new Map<string, string>();

/** Adds or refreshes the trace entry for one Agent Engine task. */
export function traceAgentTask(task: AgentTaskView) {
  const status: TraceStatus = task.status === 'running'
    ? 'running'
    : task.status === 'completed' ? 'ok' : task.status === 'blocked' ? 'warn' : 'fail';
  const patch = {
    status,
    title: task.objective,
    subtitle: task.status === 'running' ? task.activity : task.summary,
    result: task,
    durationMs: task.durationMs,
    flags: [
      ...(task.usage?.escalated ? ['Escalated to the stronger model'] : []),
      ...(task.approval ? [`Waiting for approval: ${task.approval.reason}`] : []),
      ...(task.status === 'completed' && task.verified === false ? ['Not verified'] : []),
    ],
  };
  const existing = agentEvents.get(task.id);
  if (existing && events.some((e) => e.id === existing)) {
    update(existing, patch);
  } else {
    const event = push({ kind: 'agent', at: Date.parse(task.startedAt) || Date.now(), ...patch });
    agentEvents.set(task.id, event.id);
  }
}

// ── Screen changes ──────────────────────────────────────────────────────────

/**
 * Every page switch, with what caused it: the tool that was running at the
 * time, or nothing (a button, an automation, or page code). This is what
 * answers "why did it just go to that page?".
 */
function traceNavigation(page: string) {
  const now = Date.now();
  const running = [...events].reverse().find((e) => e.kind === 'tool' && (e.status === 'running' || (e.durationMs !== undefined && e.at + e.durationMs > now - 1500)));
  push({
    kind: 'screen',
    status: running ? 'info' : 'warn',
    title: `Page → ${page}`,
    subtitle: running ? `by ${running.title}` : 'not from a tool: a button, an automation, or page code',
  });
}

// ── Errors and shell output from the existing error bus ─────────────────────

if (typeof window !== 'undefined') {
  window.addEventListener('jarvis:navigate', (e) => {
    const page = (e as CustomEvent<{ page?: string }>).detail?.page;
    if (page) traceNavigation(page);
  });

  onError((entry: ErrorEntry) => {
    // Tool errors already show on the tool's own row.
    if (entry.source === 'function') return;
    const [first, ...rest] = entry.message.split('\n');
    push({
      kind: entry.source === 'shell' ? 'shell' : 'error',
      status: entry.level === 'error' ? 'fail' : entry.level === 'warn' ? 'warn' : 'info',
      title: first.slice(0, 300),
      subtitle: entry.source === 'shell' ? undefined : entry.source,
      result: rest.length ? rest.join('\n') : undefined,
      at: entry.timestamp.getTime(),
    });
  });
}

/** One line of output from the voice engine (setup, downloads, errors). */
export function traceEngine(text: string, level: 'info' | 'warn' | 'error', at?: number) {
  push({
    kind: 'shell',
    status: level === 'error' ? 'fail' : level === 'warn' ? 'warn' : 'info',
    title: text.slice(0, 300),
    subtitle: 'voice engine',
    result: text.length > 300 ? text : undefined,
    ...(at ? { at } : {}),
  });
}
