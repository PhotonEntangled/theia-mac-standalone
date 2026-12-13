'use client';

/**
 * The yes-or-no the Agent Engine stops for before it deletes, force-quits,
 * installs or overwrites something. The engine pauses the task and waits; this
 * shows exactly what would run and sends back the user's answer. Only a click
 * (or Enter / Escape) here can approve: nothing the voice model says counts.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { AGENT_TASK_EVENT } from '../lib/agent-tools';
import { announceComputerUse, COMPUTER_USE_NOTE_PREFIX } from '../lib/functions';
import { loadApprovals } from '../lib/approvals';
import { sfx } from '../lib/sfx';

interface Approval {
  id: string;
  tool: string;
  reason: string;
  detail: string;
  requestedAt: string;
  expiresAt: string;
}

interface TaskView {
  id: string;
  objective: string;
  status: string;
  activity: string;
  approval?: Approval;
}

const POLL_MS = 1200;
/** Keep looking this long after a task is announced, in case it has not registered yet. */
const WATCH_AFTER_START_MS = 30_000;

const TOOL_LABEL: Record<string, string> = {
  run_shell_command: 'Run a command',
  run_applescript: 'Control an app',
  write_file: 'Replace a file',
};

export function AgentApprovalPrompt() {
  const [pending, setPending] = useState<{ task: TaskView; approval: Approval } | null>(null);
  const [sending, setSending] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const watchUntilRef = useRef(0);
  const announcedRef = useRef<Set<string>>(new Set());
  const answeredRef = useRef<Set<string>>(new Set());

  // Watch running tasks, but only while there may be one: after a task is
  // announced, and for as long as any is still running.
  useEffect(() => {
    let disposed = false;
    let timer: number | undefined;

    const check = async () => {
      let running = false;
      try {
        const res = await fetch('/api/agent/tasks', { cache: 'no-store' });
        if (res.ok) {
          const data = (await res.json()) as { tasks?: TaskView[] };
          const live = (data.tasks ?? []).filter((t) => t.status === 'running');
          running = live.length > 0;
          const waiting = live.find((t) => t.approval && !answeredRef.current.has(t.approval.id));
          if (!disposed) {
            setPending((prev) => {
              if (!waiting?.approval) return null;
              return prev?.approval.id === waiting.approval.id ? prev : { task: waiting, approval: waiting.approval };
            });
          }
        }
      } catch {
        /* the server is restarting; try again on the next tick */
      }
      if (disposed) return;
      if (running) watchUntilRef.current = Math.max(watchUntilRef.current, Date.now() + POLL_MS * 3);
      if (Date.now() < watchUntilRef.current) timer = window.setTimeout(check, POLL_MS);
      else timer = undefined;
    };

    const wake = () => {
      watchUntilRef.current = Date.now() + WATCH_AFTER_START_MS;
      if (timer === undefined) timer = window.setTimeout(check, 300);
    };

    window.addEventListener(AGENT_TASK_EVENT, wake);
    // A task may already be running if the window was reloaded mid-task.
    wake();
    return () => {
      disposed = true;
      window.removeEventListener(AGENT_TASK_EVENT, wake);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, []);

  // Say it once, so someone who is not looking at the screen knows why Jarvis stopped.
  useEffect(() => {
    if (!pending || announcedRef.current.has(pending.approval.id)) return;
    announcedRef.current.add(pending.approval.id);
    sfx('notification', 0.7);
    announceComputerUse(
      `${COMPUTER_USE_NOTE_PREFIX} The task "${pending.task.objective}" is paused: it needs the user's approval because ${pending.approval.reason}. ` +
      'This is a system note, not the user speaking. Tell the user in one short sentence that you need them to approve or deny it on screen. ' +
      'You cannot approve it yourself, and do not call any tool.',
    );
  }, [pending]);

  useEffect(() => {
    if (!pending) return;
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, [pending]);

  const answer = useCallback(async (approved: boolean, always = false) => {
    if (!pending || sending) return;
    setSending(true);
    sfx(approved ? 'select_confirm' : 'denied', 0.6);
    try {
      await fetch(`/api/agent/tasks/${encodeURIComponent(pending.task.id)}/approval`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ approvalId: pending.approval.id, approved, always }),
      });
      if (always) void loadApprovals();
    } catch {
      /* if it did not arrive the prompt comes back on the next check */
    } finally {
      answeredRef.current.add(pending.approval.id);
      setPending(null);
      setSending(false);
    }
  }, [pending, sending]);

  useEffect(() => {
    if (!pending) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (e.key === 'Escape') { e.preventDefault(); void answer(false); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pending, answer]);

  const secondsLeft = pending ? Math.max(0, Math.round((Date.parse(pending.approval.expiresAt) - now) / 1000)) : 0;

  return (
    <AnimatePresence>
      {pending && (
        <motion.div
          key={pending.approval.id}
          role="alertdialog"
          aria-modal="false"
          aria-labelledby="agent-approval-title"
          aria-describedby="agent-approval-detail"
          className="fixed left-1/2 top-20 z-[120] w-[min(560px,calc(100vw-32px))] -translate-x-1/2"
          initial={{ opacity: 0, y: -16, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -10, scale: 0.98 }}
          transition={{ duration: 0.22 }}
        >
          <div
            className="rounded-2xl p-5"
            style={{
              background: 'linear-gradient(160deg, rgba(255,255,255,0.10), rgba(255,255,255,0.03)), var(--hud-glass)',
              border: '1px solid rgba(255, 181, 71, 0.45)',
              boxShadow: '0 18px 60px rgba(0,0,0,0.55), 0 0 0 1px rgba(255,255,255,0.05) inset, 0 0 34px rgba(255,181,71,0.14)',
              backdropFilter: 'blur(22px) saturate(140%)',
              WebkitBackdropFilter: 'blur(22px) saturate(140%)',
            }}
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <div className="hud-font text-[10px] uppercase tracking-[0.22em]" style={{ color: 'var(--hud-amber)' }}>
                  Approval needed · {TOOL_LABEL[pending.approval.tool] ?? 'Action'}
                </div>
                <h2 id="agent-approval-title" className="hud-font mt-1 text-[17px] font-semibold leading-snug" style={{ color: 'var(--hud-ink)' }}>
                  Jarvis wants to do this because {pending.approval.reason}.
                </h2>
              </div>
              <div className="hud-font shrink-0 text-right text-[11px] tabular-nums" style={{ color: 'var(--hud-ink-dim)' }}>
                {secondsLeft}s
              </div>
            </div>

            <p className="mt-2 text-[12px]" style={{ color: 'var(--hud-ink-dim)' }}>
              For: {pending.task.objective.slice(0, 160)}
            </p>

            <pre
              id="agent-approval-detail"
              className="mt-3 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg p-3 font-mono text-[12px] leading-relaxed"
              style={{ background: 'rgba(0,0,0,0.35)', border: '1px solid rgba(255,255,255,0.08)', color: 'var(--hud-ink)' }}
            >
              {pending.approval.detail}
            </pre>

            <div className="mt-4 flex items-center justify-between gap-3">
              <span className="text-[11px]" style={{ color: 'var(--hud-ink-faint)' }}>
                No answer counts as deny. Esc to deny.
              </span>
              <div className="flex gap-2">
                <button type="button" className="hud-btn danger" disabled={sending} onClick={() => void answer(false)}>
                  Deny
                </button>
                <button
                  type="button"
                  className="hud-btn"
                  disabled={sending}
                  onClick={() => void answer(true, true)}
                  title="Approve this, and stop asking for this kind of step. You can undo it in Settings."
                >
                  Always allow
                </button>
                <button type="button" className="hud-btn primary" disabled={sending} onClick={() => void answer(true)}>
                  Approve
                </button>
              </div>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
