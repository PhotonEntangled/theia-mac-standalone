'use client';

/**
 * The agent tracker.
 *
 * It comes up by itself when the coding agent or the 3D model agent starts a
 * task, and stays where it is put. Each task is one strip: what it is, what
 * the agent is doing this moment, and a bar. The bar is cut into the agent's
 * own plan steps and fills as they finish; before there is a plan it only
 * shows that work is going on, because no percentage is known. A strip turns
 * amber when the agent is waiting for the user's OK. Tapping a strip opens
 * the full coding widget on that task.
 *
 * Nothing is asked of the server while no task is live.
 */

import { useCallback, useEffect, useState } from 'react';
import { AGENT_TASK_EVENT, taskPhase, taskProgress, taskTitle, type TaskPhase } from '../../../lib/agentTasks';
import { CODING_SESSION_EVENT, isLive, type CodeSession } from '../../../lib/coder';
import { sfx } from '../../../lib/sfx';
import { observeCodeSession } from '../../../lib/agentActivity';

const CUT = 'polygon(0 0, calc(100% - 12px) 0, 100% 12px, 100% 100%, 0 100%)';

const PHASE: Record<TaskPhase, { label: string; color: string }> = {
  working: { label: 'Working', color: 'rgb(var(--accent-rgb))' },
  waiting: { label: 'Needs your OK', color: 'var(--hud-amber)' },
  done: { label: 'Done', color: 'var(--hud-mint)' },
  failed: { label: 'Did not finish', color: 'var(--hud-red)' },
  stopped: { label: 'Stopped', color: 'var(--hud-ink-dim)' },
};

function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${m}:${String(s % 60).padStart(2, '0')}`;
}

/** Follows one task: waits on the server for each change while it is live, then stops asking. */
function useTask(id: string): CodeSession | null {
  const [session, setSession] = useState<CodeSession | null>(null);
  useEffect(() => {
    let alive = true;
    let rev = 0;
    const run = async () => {
      while (alive) {
        try {
          const res = await fetch(`/api/coder/${encodeURIComponent(id)}?since=${rev}&waitMs=20000`, { cache: 'no-store' });
          if (res.status === 404) return;
          if (!res.ok) { await new Promise((r) => setTimeout(r, 4000)); continue; }
          const data = (await res.json()) as { session: CodeSession };
          if (!alive) return;
          rev = data.session.rev;
          observeCodeSession(data.session);
          setSession(data.session);
          if (!isLive(data.session.status)) return;
        } catch {
          await new Promise((r) => setTimeout(r, 3000));
        }
      }
    };
    void run();
    return () => { alive = false; };
  }, [id]);
  return session;
}

/** Seconds tick only while something is running. */
function useNow(running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  return now;
}

function KindIcon({ cad, color }: { cad: boolean; color: string }) {
  return (
    <svg viewBox="0 0 24 24" width={17} height={17} fill="none" stroke={color} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {cad
        ? <path d="M12 3 20 7.5v9L12 21 4 16.5v-9ZM4 7.5 12 12l8-4.5M12 12v9" />
        : <path d="m8 7-5 5 5 5M16 7l5 5-5 5M13.5 5l-3 14" />}
    </svg>
  );
}

function openFull(id: string) {
  sfx('select', 0.5);
  window.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { page: 'home' } }));
  window.dispatchEvent(new CustomEvent('jarvis:hud', { detail: { command: 'open', widget: 'coding' } }));
  window.setTimeout(() => window.dispatchEvent(new CustomEvent(CODING_SESSION_EVENT, { detail: { id } })), 0);
}

function TaskStrip({ id, onSettled }: { id: string; onSettled: (id: string, live: boolean) => void }) {
  const session = useTask(id);
  const live = session ? isLive(session.status) : true;
  const now = useNow(live);
  useEffect(() => { onSettled(id, live); }, [id, live, onSettled]);

  if (!session) {
    return <div className="hud-font px-3 py-2 text-[11px] tracking-[0.12em]" style={{ color: 'var(--hud-ink-faint)' }}>CONNECTING</div>;
  }

  const cad = session.kind === 'cad';
  const phase = taskPhase(session.status, session.approvals.length);
  const { label, color } = PHASE[phase];
  const progress = taskProgress(session);
  const doing = phase === 'waiting'
    ? (session.approvals[0]?.title ?? 'Waiting for you')
    : live
      ? (progress.current || session.activity || 'Starting')
      : phase === 'done'
        ? (session.files.length ? `${session.files.length} file${session.files.length === 1 ? '' : 's'} ${cad ? 'made' : 'changed'}` : 'Finished')
        : (session.error || label);
  const added = session.files.reduce((n, f) => n + f.added, 0);
  const removed = session.files.reduce((n, f) => n + f.removed, 0);
  // One cell per plan step, up to as many as fit; a longer plan is scaled onto them.
  const cells = Math.min(progress.total, 14);
  const doneCells = cells ? Math.floor((progress.done / progress.total) * cells) : 0;

  return (
    <button
      type="button"
      onClick={() => openFull(session.id)}
      title="Open the full view"
      className="group relative block w-full text-left"
      style={{
        clipPath: CUT,
        background: `linear-gradient(90deg, color-mix(in srgb, ${color} 20%, transparent) 0, transparent 70px), var(--hud-glass)`,
        backdropFilter: 'blur(var(--hud-blur, 18px))',
        WebkitBackdropFilter: 'blur(var(--hud-blur, 18px))',
        padding: '9px 14px 10px 13px',
      }}
    >
      {/* The spine carries the state: accent while working, amber when waiting, mint when done. */}
      <span aria-hidden className="absolute inset-y-0 left-0 w-[3px]" style={{ background: color, boxShadow: `0 0 10px ${color}` }} />

      <span className="flex items-center gap-2">
        <KindIcon cad={cad} color={color} />
        <span className="hud-font min-w-0 flex-1 truncate text-[12.5px] font-semibold tracking-[0.04em]" style={{ color: 'var(--hud-ink)' }}>
          {taskTitle(session)}
        </span>
        <span className="hud-num shrink-0 text-[11px]" style={{ color: 'var(--hud-ink-dim)' }}>
          {clock((session.endedAt ?? now) - session.startedAt)}
        </span>
      </span>

      <span className="mt-1 block truncate text-[11.5px]" style={{ color: phase === 'waiting' || phase === 'failed' ? color : 'var(--hud-ink-dim)' }}>
        {doing}
      </span>

      {/* Progress: one cell per plan step, or a travelling light when there is no plan to count. */}
      <span className="mt-2 flex h-[5px] items-stretch gap-[3px]" aria-hidden>
        {cells > 0 ? (
          Array.from({ length: cells }, (_, i) => {
            const filled = i < doneCells || phase === 'done';
            const inHand = !filled && live && i === doneCells;
            return (
              <span
                key={i}
                className={inHand ? 'animate-pulse flex-1' : 'flex-1'}
                style={{ background: filled ? color : inHand ? `color-mix(in srgb, ${color} 55%, transparent)` : 'rgba(255,255,255,0.1)', transform: 'skewX(-24deg)' }}
              />
            );
          })
        ) : (
          <span className="relative flex-1 overflow-hidden" style={{ background: phase === 'done' ? color : 'rgba(255,255,255,0.1)' }}>
            {live && phase === 'working' && <span className="jv-task-run absolute inset-y-0 w-1/3" style={{ background: `linear-gradient(90deg, transparent, ${color}, transparent)` }} />}
          </span>
        )}
      </span>

      <span className="hud-font mt-1.5 flex items-center gap-3 text-[10px] tracking-[0.12em]" style={{ color: 'var(--hud-ink-faint)' }}>
        <span style={{ color }}>{label.toUpperCase()}</span>
        {progress.total > 0 && <span className="hud-num">STEP {Math.min(progress.total, progress.done + (live ? 1 : 0))}/{progress.total}</span>}
        {session.files.length > 0 && (
          <span className="hud-num">
            {session.files.length} {cad ? 'PART' : 'FILE'}{session.files.length === 1 ? '' : 'S'}
            {!cad && (added > 0 || removed > 0) && <> <span style={{ color: 'var(--hud-mint)' }}>+{added}</span> <span style={{ color: 'var(--hud-red)' }}>-{removed}</span></>}
          </span>
        )}
      </span>
    </button>
  );
}

export function AgentTasksWidget() {
  const [ids, setIds] = useState<string[]>([]);
  const [finished, setFinished] = useState<Record<string, boolean>>({});
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    let alive = true;
    // Once, on arrival: whatever is running now, plus the latest result so the widget is never blank after a restart.
    void (async () => {
      try {
        const res = await fetch('/api/coder', { cache: 'no-store' });
        const data = (await res.json()) as { sessions?: CodeSession[] };
        const sessions = data.sessions ?? [];
        const running = sessions.filter((s) => isLive(s.status)).map((s) => s.id);
        const shown = running.length ? running : sessions.slice(0, 1).map((s) => s.id);
        if (alive && shown.length) setIds((prev) => [...new Set([...prev, ...shown])]);
      } catch { /* the empty state covers it */ }
      if (alive) setChecked(true);
    })();
    const onTask = (e: Event) => {
      const id = (e as CustomEvent<{ id?: string }>).detail?.id;
      if (id) setIds((prev) => (prev.includes(id) ? prev : [id, ...prev]));
    };
    window.addEventListener(AGENT_TASK_EVENT, onTask);
    // A task started from anywhere tells the coding widget which session to show; follow those too.
    window.addEventListener(CODING_SESSION_EVENT, onTask);
    return () => {
      alive = false;
      window.removeEventListener(AGENT_TASK_EVENT, onTask);
      window.removeEventListener(CODING_SESSION_EVENT, onTask);
    };
  }, []);

  const onSettled = useCallback((id: string, live: boolean) => {
    setFinished((prev) => (prev[id] === !live ? prev : { ...prev, [id]: !live }));
  }, []);

  const done = ids.filter((id) => finished[id]);

  if (!ids.length) {
    return (
      <div className="hud-font px-2 py-3 text-[11.5px]" style={{ color: 'var(--hud-ink-dim)' }}>
        {checked ? 'No agent tasks yet. Ask for some code or a 3D model and it shows here.' : ''}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2 pt-5">
      {ids.map((id) => <TaskStrip key={id} id={id} onSettled={onSettled} />)}
      {done.length > 0 && ids.length > 1 && (
        <button
          type="button"
          className="hud-font self-end px-1 text-[10px] tracking-[0.14em] underline-offset-4 hover:underline"
          style={{ color: 'var(--hud-ink-faint)' }}
          onClick={() => { sfx('click', 0.35); setIds((prev) => prev.filter((id) => !finished[id])); }}
        >
          CLEAR FINISHED
        </button>
      )}
    </div>
  );
}
