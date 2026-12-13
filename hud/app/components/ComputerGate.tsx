'use client';

/**
 * The yes-or-no before Jarvis touches the computer, and the Stop button while
 * he does.
 *
 * Every take-over of the computer (the mouse and keyboard, or a background
 * agent task running commands and apps) waits on the server until this prompt
 * is answered. Only a tap here can authorize; nothing the voice model says
 * counts. No answer in time counts as Deny. While it runs, the prompt becomes a
 * bar with a Stop button that ends it at once.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { COMPUTER_GATE_EVENT } from '../lib/functions';
import { AGENT_TASK_EVENT } from '../lib/agent-tools';
import { loadApprovals } from '../lib/approvals';
import { sfx } from '../lib/sfx';
import { deliverHeldNotesOnConnect } from '../lib/heldNotes';
import { endedByOwnStop, escPress, ESC_CONFIRM_MS, matchRunning, progressLine, resultsToShow, type BarTask } from '../lib/taskBar';
import { TaskResultPanel } from './TaskResultPanel';

type Kind = 'computer' | 'agent' | 'claude';
interface Pending { id: string; task: string; kind: Kind; requestedAt: number; expiresAt: number }
interface Running { id: string; task: string; kind: Kind; startedAt: number }
interface GateState { pending: Pending | null; running: Running | null; timeoutMs: number }

const FAST_MS = 700;
const IDLE_MS = 3000;
/** Poll quickly for this long after something announces it is about to ask. */
const WAKE_MS = 20_000;
/** How often the running task's progress is read. */
const TASK_POLL_MS = 1500;
/** Keep reading this long after a task is announced, in case it has not registered yet. */
const TASK_WATCH_MS = 30_000;
/** Where the result panel remembers what was dismissed, so a reload of the window does not bring cards back. */
const RESULTS_KEY = 'jarvis_task_results';

/** Read once per window: the first read sets the moment results start to count. */
function savedResults(): { since: number; dismissed: string[] } {
  const fresh = { since: Date.now(), dismissed: [] as string[] };
  if (typeof window === 'undefined') return fresh;
  try {
    const saved = JSON.parse(sessionStorage.getItem(RESULTS_KEY) ?? 'null') as { since?: unknown; dismissed?: unknown } | null;
    if (saved && typeof saved.since === 'number') {
      return { since: saved.since, dismissed: Array.isArray(saved.dismissed) ? saved.dismissed.filter((d): d is string => typeof d === 'string') : [] };
    }
    sessionStorage.setItem(RESULTS_KEY, JSON.stringify(fresh));
  } catch { /* no storage: the cards last until the window reloads */ }
  return fresh;
}

const RED = '255, 90, 110';

const KIND_COPY: Record<Kind, { title: string; line: string }> = {
  computer: { title: 'Control your mouse and keyboard', line: 'Jarvis will click and type on your screen.' },
  agent: { title: 'Work on your computer', line: 'Jarvis will run commands, open apps and change files to get this done.' },
  claude: { title: 'Hand this to Claude', line: 'Claude Code will read and edit the code in that folder and run commands to build and test it, on your Claude account.' },
};

function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Angled-corner plate, the HUD's shape. */
const CUT = 'polygon(14px 0, 100% 0, 100% calc(100% - 14px), calc(100% - 14px) 100%, 0 100%, 0 14px)';
const CUT_BTN = 'polygon(10px 0, 100% 0, 100% calc(100% - 10px), calc(100% - 10px) 100%, 0 100%, 0 10px)';

export function ComputerGate() {
  const [state, setState] = useState<GateState | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const fastUntil = useRef(0);
  const announced = useRef<string | null>(null);

  // ── Watch the gate ───────────────────────────────────────────────────────
  useEffect(() => {
    let alive = true;
    let timer = 0;
    const check = async () => {
      let active = false;
      try {
        const res = await fetch('/api/computer-use/state', { cache: 'no-store' });
        if (res.ok) {
          const data = (await res.json()) as GateState;
          active = !!(data.pending || data.running);
          if (alive) setState(active ? data : null);
        }
      } catch {
        /* the server is restarting; look again shortly */
      }
      if (!alive) return;
      const fast = active || Date.now() < fastUntil.current;
      timer = window.setTimeout(check, fast ? FAST_MS : IDLE_MS);
    };
    const wake = () => {
      fastUntil.current = Date.now() + WAKE_MS;
      window.clearTimeout(timer);
      timer = window.setTimeout(check, 50);
    };
    void check();
    window.addEventListener(COMPUTER_GATE_EVENT, wake);
    window.addEventListener(AGENT_TASK_EVENT, wake);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      window.removeEventListener(COMPUTER_GATE_EVENT, wake);
      window.removeEventListener(AGENT_TASK_EVENT, wake);
    };
  }, []);

  const pending = state?.pending ?? null;
  const running = state?.running ?? null;

  // ── Follow the agent's tasks: what the running one is doing, and how each ended ──
  const [tasks, setTasks] = useState<BarTask[]>([]);
  // What was dismissed, and from when results count, survive a reload of the window.
  const [since] = useState(() => savedResults().since);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set(savedResults().dismissed));
  const [ownStopAt, setOwnStopAt] = useState(0);
  const ownStopRef = useRef(0);
  const markOwnStop = useCallback(() => {
    ownStopRef.current = Date.now();
    setOwnStopAt(ownStopRef.current);
  }, []);

  const dismiss = useCallback((id: string) => {
    setDismissed((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev).add(id);
      try {
        sessionStorage.setItem(RESULTS_KEY, JSON.stringify({ since: savedResults().since, dismissed: [...next].slice(-50) }));
      } catch { /* kept for this page only */ }
      return next;
    });
  }, []);

  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    let reading = false;
    let watchUntil = 0;
    const check = async () => {
      timer = undefined;
      reading = true;
      let live = false;
      try {
        const res = await fetch('/api/agent/tasks', { cache: 'no-store' });
        if (res.ok) {
          const list = ((await res.json()) as { tasks?: BarTask[] }).tasks ?? [];
          live = list.some((t) => t.status === 'running');
          if (alive) {
            setTasks(list);
            // A task the user has just stopped or denied here needs no card, now or after a reload: they know.
            for (const t of list) if (endedByOwnStop(t, ownStopRef.current)) dismiss(t.id);
          }
        }
      } catch {
        /* the server is restarting; look again on the next tick */
      }
      reading = false;
      if (!alive) return;
      if (live) watchUntil = Math.max(watchUntil, Date.now() + TASK_POLL_MS * 3);
      if (Date.now() < watchUntil) timer = window.setTimeout(check, TASK_POLL_MS);
    };
    const wake = () => {
      watchUntil = Date.now() + TASK_WATCH_MS;
      if (timer === undefined && !reading) timer = window.setTimeout(check, 400);
    };
    window.addEventListener(AGENT_TASK_EVENT, wake);
    // One look at the start: a task may be running, or have just ended, if the window was reloaded.
    timer = window.setTimeout(check, 400);
    return () => {
      alive = false;
      window.removeEventListener(AGENT_TASK_EVENT, wake);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [dismiss]);

  const results = useMemo(
    () => resultsToShow(tasks.filter((t) => !endedByOwnStop(t, ownStopAt)), since, dismissed),
    [tasks, ownStopAt, since, dismissed],
  );

  // A result that could not be spoken because no call was open is said on the next call.
  useEffect(() => deliverHeldNotesOnConnect(), []);

  const shownTask = running?.kind === 'agent' ? matchRunning(tasks, running.task) : null;
  const progress = progressLine(shownTask);
  const awaitingApproval = !!shownTask?.approval;

  useEffect(() => {
    if (!pending && !running) return;
    const t = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(t);
  }, [pending, running]);

  // A chime when a new request appears, for someone not looking at the screen.
  useEffect(() => {
    if (!pending || announced.current === pending.id) return;
    announced.current = pending.id;
    sfx('notification', 0.8);
    // Jarvis may be behind another app; the question has to be seen.
    void window.electron?.focusWindow?.();
  }, [pending]);

  const answer = useCallback(async (approve: boolean, always = false) => {
    if (!pending || busy) return;
    setBusy(true);
    sfx(approve ? 'select_confirm' : 'denied', 0.7);
    try {
      await fetch('/api/computer-use/decision', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: pending.id, approve, always }),
      });
    } catch { /* the prompt comes back on the next check if it did not arrive */ }
    if (!approve) markOwnStop();
    if (always) void loadApprovals();
    setState((s) => (s ? { ...s, pending: null } : s));
    fastUntil.current = Date.now() + WAKE_MS;
    setBusy(false);
  }, [pending, busy, markOwnStop]);

  const stop = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    sfx('denied', 0.7);
    markOwnStop();
    try { await fetch('/api/computer-use', { method: 'DELETE' }); } catch { /* try again on tap */ }
    setState((s) => (s ? { ...s, running: null } : s));
    setBusy(false);
  }, [busy, markOwnStop]);

  // Esc denies a waiting request.
  useEffect(() => {
    if (!pending) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
      if (e.key === 'Escape') { e.preventDefault(); void answer(false); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pending, answer]);

  // Esc twice stops what is running. Once is too easy to press while closing
  // something else, and a stopped task cannot be picked up again.
  const escArmed = useRef(0);
  const [escArmedAt, setEscArmedAt] = useState(0);
  const runningId = running && !pending ? running.id : null;
  useEffect(() => {
    escArmed.current = 0;
    if (!runningId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.repeat || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
      // The task is paused on its own question; Esc answers that one.
      if (awaitingApproval) return;
      const at = Date.now();
      if (escPress(escArmed.current, at) === 'stop') {
        escArmed.current = 0;
        setEscArmedAt(0);
        void stop();
      } else {
        escArmed.current = at;
        setEscArmedAt(at);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [runningId, awaitingApproval, stop]);
  const escWaiting = escArmedAt > 0 && now - escArmedAt <= ESC_CONFIRM_MS;

  const total = pending ? Math.max(1, pending.expiresAt - pending.requestedAt) : 1;
  const left = pending ? Math.max(0, pending.expiresAt - now) : 0;
  const R = 22;
  const C = 2 * Math.PI * R;

  return (
    <>
      {/* ── Authorize / Deny ─────────────────────────────────────────────── */}
      <AnimatePresence>
        {pending && (
          <motion.div
            key={pending.id}
            className="fixed inset-0 z-[130] flex items-center justify-center px-4"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            style={{ background: 'radial-gradient(ellipse at center, rgba(0,0,0,0.35), rgba(0,0,0,0.6))' }}
          >
            <motion.div
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="computer-gate-title"
              className="relative w-[min(560px,100%)]"
              initial={{ y: 24, scale: 0.96, opacity: 0 }}
              animate={{ y: 0, scale: 1, opacity: 1 }}
              exit={{ y: 12, scale: 0.97, opacity: 0 }}
              transition={{ type: 'spring', stiffness: 320, damping: 28 }}
              style={{ filter: 'drop-shadow(0 0 28px rgba(var(--accent-rgb),0.28)) drop-shadow(0 24px 60px rgba(0,0,0,0.6))' }}
            >
              <div
                className="relative overflow-hidden p-6"
                style={{
                  clipPath: CUT,
                  background: 'linear-gradient(160deg, rgba(var(--accent-rgb),0.16), rgba(2,8,16,0.92) 45%), rgba(2,8,16,0.88)',
                  border: '1px solid rgba(var(--accent-rgb),0.5)',
                  backdropFilter: 'blur(18px) saturate(140%)',
                  WebkitBackdropFilter: 'blur(18px) saturate(140%)',
                }}
              >
                {/* scan line */}
                <motion.div
                  aria-hidden
                  className="pointer-events-none absolute inset-x-0 h-16"
                  style={{ background: 'linear-gradient(180deg, transparent, rgba(var(--accent-rgb),0.12), transparent)' }}
                  initial={{ top: '-20%' }}
                  animate={{ top: ['-20%', '110%'] }}
                  transition={{ duration: 2.6, repeat: Infinity, ease: 'linear' }}
                />
                {/* grid */}
                <div
                  aria-hidden
                  className="pointer-events-none absolute inset-0 opacity-60"
                  style={{
                    backgroundImage: 'linear-gradient(rgba(var(--accent-rgb),0.06) 1px, transparent 1px), linear-gradient(90deg, rgba(var(--accent-rgb),0.06) 1px, transparent 1px)',
                    backgroundSize: '28px 28px',
                  }}
                />

                <div className="relative flex items-start gap-4">
                  {/* countdown reticle */}
                  <div className="relative h-[60px] w-[60px] shrink-0">
                    <svg viewBox="0 0 60 60" className="absolute inset-0">
                      <circle cx="30" cy="30" r={R} fill="none" stroke="rgba(var(--accent-rgb),0.15)" strokeWidth="3" />
                      <circle
                        cx="30" cy="30" r={R} fill="none" stroke="rgb(var(--accent-rgb))" strokeWidth="3" strokeLinecap="round"
                        strokeDasharray={C} strokeDashoffset={C * (1 - left / total)}
                        transform="rotate(-90 30 30)"
                        style={{ transition: 'stroke-dashoffset 250ms linear', filter: 'drop-shadow(0 0 4px rgba(var(--accent-rgb),0.8))' }}
                      />
                      {[0, 90, 180, 270].map((a) => (
                        <line key={a} x1="30" y1="2" x2="30" y2="7" stroke="rgba(var(--accent-rgb),0.7)" strokeWidth="2" transform={`rotate(${a} 30 30)`} />
                      ))}
                    </svg>
                    <div className="hud-font absolute inset-0 flex items-center justify-center text-[13px] tabular-nums" style={{ color: 'var(--hud-ink, #e8f6ff)' }}>
                      {Math.ceil(left / 1000)}
                    </div>
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="hud-font text-[10px] uppercase tracking-[0.28em]" style={{ color: 'rgb(var(--accent-rgb))' }}>
                      Authorization required
                    </div>
                    <h2 id="computer-gate-title" className="hud-font mt-1 text-[19px] font-semibold leading-snug" style={{ color: 'var(--hud-ink, #e8f6ff)' }}>
                      Jarvis wants to {KIND_COPY[pending.kind].title.toLowerCase()}
                    </h2>
                    <p className="mt-1 text-[12.5px]" style={{ color: 'rgba(200,230,245,0.6)' }}>{KIND_COPY[pending.kind].line}</p>
                  </div>
                </div>

                <div
                  className="relative mt-4 max-h-32 overflow-auto p-3 font-mono text-[12.5px] leading-relaxed"
                  style={{ background: 'rgba(0,0,0,0.4)', border: '1px solid rgba(var(--accent-rgb),0.18)', color: 'var(--hud-ink, #e8f6ff)', clipPath: CUT_BTN }}
                >
                  <span style={{ color: 'rgb(var(--accent-rgb))' }}>&gt; </span>{pending.task.slice(0, 400)}
                </div>

                <div className="relative mt-5 grid grid-cols-2 gap-3">
                  <motion.button
                    type="button"
                    disabled={busy}
                    onClick={() => void answer(false)}
                    whileTap={{ scale: 0.97 }}
                    className="hud-font relative min-h-[58px] text-[14px] font-semibold uppercase tracking-[0.22em] disabled:opacity-50"
                    style={{
                      clipPath: CUT_BTN,
                      color: `rgb(${RED})`,
                      background: `linear-gradient(180deg, rgba(${RED},0.12), rgba(${RED},0.04))`,
                      border: `1px solid rgba(${RED},0.6)`,
                    }}
                  >
                    Deny
                  </motion.button>
                  <motion.button
                    type="button"
                    disabled={busy}
                    onClick={() => void answer(true)}
                    whileTap={{ scale: 0.97 }}
                    className="hud-font group relative min-h-[58px] overflow-hidden text-[14px] font-semibold uppercase tracking-[0.22em] disabled:opacity-50"
                    style={{
                      clipPath: CUT_BTN,
                      color: '#021018',
                      background: 'linear-gradient(180deg, rgb(var(--accent-rgb)), rgba(var(--accent-rgb),0.78))',
                      boxShadow: '0 0 24px rgba(var(--accent-rgb),0.55), inset 0 1px 0 rgba(255,255,255,0.45)',
                    }}
                  >
                    <motion.span
                      aria-hidden
                      className="pointer-events-none absolute inset-y-0 w-1/3"
                      style={{ background: 'linear-gradient(90deg, transparent, rgba(255,255,255,0.55), transparent)', skewX: -20 }}
                      initial={{ left: '-40%' }}
                      animate={{ left: ['-40%', '140%'] }}
                      transition={{ duration: 1.8, repeat: Infinity, repeatDelay: 0.8, ease: 'easeInOut' }}
                    />
                    <span className="relative">Authorize</span>
                  </motion.button>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void answer(true, true)}
                  className="hud-font relative mt-3 min-h-[40px] w-full text-[12px] font-semibold uppercase tracking-[0.2em] disabled:opacity-50"
                  style={{
                    clipPath: CUT_BTN,
                    color: 'rgb(var(--accent-rgb))',
                    background: 'rgba(var(--accent-rgb),0.07)',
                    border: '1px solid rgba(var(--accent-rgb),0.35)',
                  }}
                  title={`Authorize this, and stop asking when Jarvis wants to ${KIND_COPY[pending.kind].title.toLowerCase()}. You can undo it in Settings.`}
                >
                  Always allow
                </button>
                <p className="relative mt-3 text-center text-[11px]" style={{ color: 'rgba(200,230,245,0.35)' }}>
                  No answer counts as deny · You can stop it at any time · Always allow can be undone in Settings
                </p>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── Running: Stop ────────────────────────────────────────────────── */}
      <AnimatePresence>
        {running && !pending && (
          <motion.div
            key={running.id}
            className="fixed left-1/2 top-4 z-[130] w-[min(620px,calc(100vw-24px))] -translate-x-1/2"
            initial={{ y: -40, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: -30, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 320, damping: 30 }}
            style={{ filter: `drop-shadow(0 0 18px rgba(${RED},0.25)) drop-shadow(0 12px 30px rgba(0,0,0,0.5))` }}
          >
            <div
              className="relative flex items-center gap-3 overflow-hidden py-2.5 pl-4 pr-2.5"
              style={{
                clipPath: CUT_BTN,
                background: 'linear-gradient(90deg, rgba(2,8,16,0.94), rgba(2,8,16,0.86))',
                border: `1px solid rgba(${RED},0.45)`,
                backdropFilter: 'blur(16px)',
                WebkitBackdropFilter: 'blur(16px)',
              }}
            >
              <span className="relative flex h-3 w-3 shrink-0">
                <span className="absolute inset-0 animate-ping rounded-full" style={{ background: `rgba(${RED},0.6)` }} />
                <span className="relative h-3 w-3 rounded-full" style={{ background: `rgb(${RED})`, boxShadow: `0 0 10px rgb(${RED})` }} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="hud-font text-[10px] uppercase tracking-[0.24em]" style={{ color: `rgb(${RED})` }}>
                  {running.kind === 'computer' ? 'Controlling your computer' : running.kind === 'claude' ? 'Claude is working' : 'Working on your computer'} · {clock(now - running.startedAt)}
                </div>
                <div className="truncate text-[12.5px]" style={{ color: 'var(--hud-ink, #e8f6ff)' }}>{running.task}</div>
                <div className="mt-0.5 flex items-center justify-between gap-3 text-[11px]" style={{ color: 'rgba(200,230,245,0.6)' }}>
                  <span className="min-w-0 truncate" aria-live="polite">{progress}</span>
                  <span className="shrink-0" style={escWaiting ? { color: `rgb(${RED})` } : undefined}>
                    {awaitingApproval ? 'Waiting for your answer' : escWaiting ? 'Press Esc again to stop' : 'Esc twice to stop'}
                  </span>
                </div>
              </div>
              <motion.button
                type="button"
                disabled={busy}
                onClick={() => void stop()}
                whileTap={{ scale: 0.96 }}
                className="hud-font min-h-[44px] shrink-0 px-5 text-[13px] font-semibold uppercase tracking-[0.22em] disabled:opacity-50"
                style={{
                  clipPath: CUT_BTN,
                  color: '#fff',
                  background: `linear-gradient(180deg, rgb(${RED}), rgba(${RED},0.75))`,
                  boxShadow: `0 0 18px rgba(${RED},0.55)`,
                }}
              >
                Stop
              </motion.button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── Ended: what it came to, until dismissed ──────────────────────── */}
      <TaskResultPanel cards={results} onDismiss={dismiss} />
    </>
  );
}
