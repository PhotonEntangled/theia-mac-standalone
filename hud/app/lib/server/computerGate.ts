import { spawn, type ChildProcess } from 'child_process';

/**
 * The one gate every take-over of the mouse and keyboard passes through.
 *
 * Two things take over the computer: computer use (the mouse and keyboard,
 * from the voice tool or the Agent Engine) and Agent Engine tasks (commands,
 * scripts, apps). Both ask here before they start and wait. The home screen
 * polls the state, shows an Authorize / Deny prompt, and posts the answer back.
 * No answer within the time limit counts as deny. Only a click on that prompt
 * can authorize; nothing the model says counts.
 *
 * Being authorized and holding the screen are two things. An agent task is
 * authorized once, for its whole life, and several can be authorized at the
 * same time; it holds the screen (the one mouse and keyboard) only for the
 * length of a computer-use step, which runs under the approval the task
 * already has. Computer use by voice and a Claude run hold the screen from
 * their approval until they end.
 *
 * Whoever finds the prompt or the screen taken waits a short while for it
 * (BUSY_WAIT_MS) and is told "busy" only after that.
 *
 * The user can choose not to be asked: Full-Auto in Settings, or Always allow
 * on the prompt for that kind of take-over (see approvals.ts). Then it starts
 * at once, and the Stop bar is still there.
 *
 * While it runs the same prompt becomes a Stop bar, and stopping kills the
 * helper process (and its children) at once.
 *
 * State lives on globalThis so every route sees the same gate, even if the
 * server bundles each route separately.
 */

/**
 * What the user chose not to be asked about (Full-Auto, Always allow). The rules live in
 * approvals.ts, which hands them over when it loads; this file imports nothing of its own
 * so it can be run by itself. Until they are handed over, everything asks.
 */
export interface GateRules {
  /** True when a take-over of this kind may start without the prompt. */
  allowed: (kind: GateKind) => boolean;
  /** The user tapped Always allow on a prompt of this kind. */
  remember: (kind: GateKind) => void;
}
// Kept on globalThis, like the gate itself: the server may bundle each route separately.
const RULES_KEY = Symbol.for('jarvis.computerGate.rules');
const rulesBox = globalThis as unknown as Record<symbol, GateRules | null | undefined>;
export function setGateRules(next: GateRules | null): void {
  rulesBox[RULES_KEY] = next;
}
const gateRules = (): GateRules | null => rulesBox[RULES_KEY] ?? null;

export const APPROVAL_TIMEOUT_MS = 60_000;
/** How long a request waits for the prompt or the screen to come free before it is told "busy". */
export const BUSY_WAIT_MS = 20_000;
const BUSY_POLL_MS = 150;

export type Outcome = 'approved' | 'declined' | 'timeout' | 'aborted' | 'busy';

/** computer: mouse and keyboard. agent: commands, scripts and apps, possibly the mouse too. claude: Claude Code working in one project folder. */
export type GateKind = 'computer' | 'agent' | 'claude';

interface Pending {
  id: string;
  task: string;
  kind: GateKind;
  onStop?: () => void;
  requestedAt: number;
  expiresAt: number;
  decide: (outcome: Outcome) => void;
}

interface Running {
  id: string;
  task: string;
  kind: GateKind;
  onStop?: () => void;
  startedAt: number;
  proc: ChildProcess | null;
  stopped: boolean;
}

/** An agent task the user authorized. It may take the screen for a step, and gives it back after. */
interface Session {
  id: string;
  task: string;
  onStop?: () => void;
  startedAt: number;
}

interface Store {
  pending: Pending | null;
  /** Whoever holds the screen now. */
  running: Running | null;
  /** Authorized agent tasks, oldest first. */
  sessions: Map<string, Session>;
}

const KEY = Symbol.for('jarvis.computerGate');

function store(): Store {
  const g = globalThis as unknown as Record<symbol, Store | undefined>;
  const s = (g[KEY] ??= { pending: null, running: null, sessions: new Map() });
  // A store made by an older copy of this file (a reload in development) has no sessions.
  s.sessions ??= new Map();
  return s;
}

/** The oldest authorized agent task, shown on the Stop bar while nothing holds the screen. */
function oldestSession(s: Store): Session | null {
  for (const session of s.sessions.values()) return session;
  return null;
}

/** Looks again every little while until `free` holds. False when the wait ran out or the caller gave up. */
function waitUntil(free: () => boolean, waitMs: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  if (free()) return Promise.resolve(true);
  if (waitMs <= 0) return Promise.resolve(false);
  const deadline = Date.now() + waitMs;
  return new Promise((resolve) => {
    const look = () => {
      if (signal?.aborted) return resolve(false);
      if (free()) return resolve(true);
      const left = deadline - Date.now();
      if (left <= 0) return resolve(false);
      setTimeout(look, Math.min(BUSY_POLL_MS, left));
    };
    setTimeout(look, Math.min(BUSY_POLL_MS, waitMs));
  });
}

export interface GateView {
  pending: { id: string; task: string; kind: GateKind; requestedAt: number; expiresAt: number } | null;
  running: { id: string; task: string; kind: GateKind; startedAt: number } | null;
}

export function gateState(): GateView {
  const s = store();
  // An agent task that is working without the screen still shows, so it can be stopped.
  const session = oldestSession(s);
  const shown = s.running ?? (session && { ...session, kind: 'agent' as const });
  return {
    pending: s.pending && { id: s.pending.id, task: s.pending.task, kind: s.pending.kind, requestedAt: s.pending.requestedAt, expiresAt: s.pending.expiresAt },
    running: shown && { id: shown.id, task: shown.task, kind: shown.kind, startedAt: shown.startedAt },
  };
}

export function isBusy(): boolean {
  const s = store();
  return !!(s.pending || s.running);
}

/** An agent task needs only the prompt to be free. The others take the screen with their approval, so they need both. */
function canAsk(kind: GateKind): boolean {
  const s = store();
  return !s.pending && (kind === 'agent' || !s.running);
}

/**
 * Waits for the user to authorize or deny. Resolves with the id to run under when approved.
 * If another request is on the prompt (or, for anything but an agent task, the screen is
 * in use) it waits up to `waitMs` for that to clear first, and answers "busy" only then.
 */
export async function requestApproval(
  task: string,
  options: { kind: GateKind; signal?: AbortSignal; onStop?: () => void; waitMs?: number },
): Promise<{ outcome: Outcome; id: string }> {
  const { kind, signal, onStop, waitMs = BUSY_WAIT_MS } = options;
  const id = `cu_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  if (signal?.aborted) return { outcome: 'aborted', id };
  if (!(await waitUntil(() => canAsk(kind), waitMs, signal))) return { outcome: signal?.aborted ? 'aborted' : 'busy', id };

  // The user chose not to be asked for this (Full-Auto, or Always allow for this kind). It still shows as running, with Stop.
  const outcome = gateRules()?.allowed(kind) ? ('approved' as Outcome) : await new Promise<Outcome>((resolve) => {
    let settled = false;
    const finish = (result: Outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (store().pending?.id === id) store().pending = null;
      resolve(result);
    };
    const onAbort = () => finish('aborted');
    const timer = setTimeout(() => finish('timeout'), APPROVAL_TIMEOUT_MS);
    signal?.addEventListener('abort', onAbort);
    const now = Date.now();
    store().pending = { id, task, kind, onStop, requestedAt: now, expiresAt: now + APPROVAL_TIMEOUT_MS, decide: finish };
  });
  if (outcome !== 'approved') return { outcome, id };

  if (kind === 'agent') {
    // Authorized, but the screen stays free until one of its steps needs it.
    store().sessions.set(id, { id, task, onStop, startedAt: Date.now() });
    return { outcome, id };
  }
  // An agent task's step may have taken the screen while the prompt was up.
  if (!(await waitUntil(() => !store().running, waitMs, signal))) return { outcome: signal?.aborted ? 'aborted' : 'busy', id };
  store().running = { id, task, kind, onStop, startedAt: Date.now(), proc: null, stopped: false };
  return { outcome, id };
}

/** The user's answer from the prompt. False if that request is no longer waiting. */
export function decide(id: string, approve: boolean, always = false): boolean {
  const pending = store().pending;
  if (!pending || pending.id !== id) return false;
  // Always allow is remembered for the kind that is on screen, never one the caller names.
  if (approve && always) {
    try { gateRules()?.remember(pending.kind); } catch { /* this one is still approved */ }
  }
  pending.decide(approve ? 'approved' : 'declined');
  return true;
}

/** True while `id` is an agent task the user authorized and that has not ended. */
export function isAuthorized(id: string): boolean {
  return store().sessions.has(id);
}

/**
 * An authorized agent task takes the screen for one computer-use step, waiting
 * up to `waitMs` if something else has it. False if it could not be had, the
 * task is not authorized, or it was cancelled while waiting. Give it back with
 * releaseScreen.
 */
export async function acquireScreen(id: string, options: { signal?: AbortSignal; waitMs?: number } = {}): Promise<boolean> {
  const { signal, waitMs = BUSY_WAIT_MS } = options;
  if (!store().sessions.has(id)) return false;
  if (!(await waitUntil(() => !store().running, waitMs, signal))) return false;
  const session = store().sessions.get(id);
  if (!session) return false;
  store().running = { id, task: session.task, kind: 'agent', onStop: session.onStop, startedAt: session.startedAt, proc: null, stopped: false };
  return true;
}

/** Gives the screen back after a step. The task stays authorized. */
export function releaseScreen(id: string): void {
  if (store().running?.id === id) store().running = null;
}

/** Records the helper process, so Stop can end it. Stops it at once if Stop came first. */
export function attachProcess(id: string, proc: ChildProcess): void {
  const running = store().running;
  if (!running || running.id !== id) return;
  running.proc = proc;
  if (running.stopped) killTree(proc);
}

/** True while `id` holds the screen. */
export function isRunning(id: string): boolean {
  return store().running?.id === id;
}

export function wasStopped(id: string): boolean {
  const running = store().running;
  return !!running && running.id === id && running.stopped;
}

/** The run is over: gives up the screen if it has it, and ends an agent task's authorization. */
export function finishRun(id: string): void {
  const s = store();
  if (s.running?.id === id) s.running = null;
  s.sessions.delete(id);
}

/** Deny a waiting request, or stop what is running: whoever holds the screen, else the oldest agent task. */
export function cancel(): 'declined' | 'stopped' | 'nothing' {
  const s = store();
  if (s.pending) {
    s.pending.decide('declined');
    return 'declined';
  }
  if (s.running) {
    s.running.stopped = true;
    if (s.running.proc) killTree(s.running.proc);
    try { s.running.onStop?.(); } catch { /* the task is already ending */ }
    return 'stopped';
  }
  // Nothing has the screen: stop the agent task the Stop bar is showing.
  const session = oldestSession(s);
  if (session) {
    s.sessions.delete(session.id);
    try { session.onStop?.(); } catch { /* the task is already ending */ }
    return 'stopped';
  }
  return 'nothing';
}

/** Ends the helper and anything it started (a Python interpreter, a screenshot tool). */
function killTree(proc: ChildProcess): void {
  if (proc.exitCode !== null || proc.pid === undefined) return;
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } catch {
      proc.kill();
    }
    return;
  }
  proc.kill('SIGTERM');
  setTimeout(() => {
    if (proc.exitCode === null) proc.kill('SIGKILL');
  }, 1500);
}
