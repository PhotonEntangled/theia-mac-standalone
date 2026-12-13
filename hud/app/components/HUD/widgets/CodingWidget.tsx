'use client';

/**
 * Jarvis coding, live.
 *
 * Opens by itself when the coding agent starts. The left side is what he is
 * doing, step by step, as it happens; the right side is every file he has
 * touched, with how much changed. Tapping a file shows the change itself.
 * When he needs something he is not allowed to do alone (a command outside
 * the project, the internet, files elsewhere) the question rises from the
 * bottom edge and he waits. Only a tap here answers it. Stop ends the session.
 */

import { AnimatePresence, motion } from 'framer-motion';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CODING_SESSION_EVENT, isLive, type ApprovalDecision, type CodeApproval, type CodeFile, type CodeSession, type FeedItem } from '../../../lib/coder';
import { observeCodeSession } from '../../../lib/agentActivity';
import { sfx } from '../../../lib/sfx';
import { plainError } from '../../../lib/plainError';

const ACCENT = 'rgb(var(--accent-rgb))';
const MINT = 'var(--hud-mint)';
const RED = 'var(--hud-red)';
const AMBER = 'var(--hud-amber)';
const DIM = 'var(--hud-ink-dim)';
const FAINT = 'var(--hud-ink-faint)';
const MONO = 'ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace';
const CUT = 'polygon(10px 0, 100% 0, 100% calc(100% - 10px), calc(100% - 10px) 100%, 0 100%, 0 10px)';

function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// ── Following a session ─────────────────────────────────────────────────────

function useCodingSession(pinned?: string): { session: CodeSession | null; loaded: boolean } {
  const [id, setId] = useState<string | null>(pinned ?? null);
  const [session, setSession] = useState<CodeSession | null>(null);
  const [loaded, setLoaded] = useState(false);

  // Which session to show: the one Jarvis just started, else the latest.
  useEffect(() => {
    // Shown inside a typed conversation: it is that session and stays that session.
    if (pinned) return;
    let alive = true;
    const latest = async () => {
      try {
        const res = await fetch('/api/coder', { cache: 'no-store' });
        const data = (await res.json()) as { sessions?: CodeSession[] };
        const pick = data.sessions?.find((s) => isLive(s.status)) ?? data.sessions?.[0];
        if (alive && pick) setId((current) => current ?? pick.id);
      } catch { /* the empty state says what to do */ }
      if (alive) setLoaded(true);
    };
    void latest();
    const onSession = (e: Event) => {
      const next = (e as CustomEvent<{ id?: string }>).detail?.id;
      if (next) setId(next);
    };
    window.addEventListener(CODING_SESSION_EVENT, onSession);
    return () => {
      alive = false;
      window.removeEventListener(CODING_SESSION_EVENT, onSession);
    };
  }, [pinned]);

  // Waits on the server for each change, so steps appear as they happen.
  useEffect(() => {
    if (!id) return;
    let alive = true;
    let rev = 0;
    const run = async () => {
      while (alive) {
        try {
          const res = await fetch(`/api/coder/${encodeURIComponent(id)}?since=${rev}&waitMs=20000`, { cache: 'no-store' });
          if (!res.ok) { await new Promise((r) => setTimeout(r, 4000)); continue; }
          const data = (await res.json()) as { session: CodeSession };
          if (!alive) return;
          rev = data.session.rev;
          observeCodeSession(data.session);
          setSession(data.session);
          setLoaded(true);
          if (!isLive(data.session.status)) return;
        } catch {
          await new Promise((r) => setTimeout(r, 3000));
        }
      }
    };
    void run();
    return () => { alive = false; };
  }, [id]);

  return { session: session && session.id === id ? session : null, loaded };
}

// ── Small parts ─────────────────────────────────────────────────────────────

const ICON: Record<FeedItem['kind'], React.ReactNode> = {
  say: <path d="M4 6h16v10H9l-5 4V6Z" />,
  think: <><circle cx="12" cy="12" r="3" /><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1" /></>,
  command: <path d="m5 7 5 5-5 5M12 17h7" />,
  edit: <path d="M4 20h4L19 9l-4-4L4 16v4ZM13.5 6.5l4 4" />,
  search: <><circle cx="11" cy="11" r="6" /><path d="m20 20-4.5-4.5" /></>,
  tool: <path d="M13 3 5 14h6l-1 7 8-11h-6l1-7Z" />,
  note: <path d="M5 12h14" />,
};

function Glyph({ kind, color, spin }: { kind: FeedItem['kind']; color: string; spin?: boolean }) {
  if (spin) {
    return (
      <svg viewBox="0 0 24 24" width={15} height={15} className="animate-spin" style={{ animationDuration: '0.9s' }} aria-hidden>
        <circle cx="12" cy="12" r="8" fill="none" stroke="rgba(var(--accent-rgb),0.2)" strokeWidth="2.4" />
        <path d="M12 4a8 8 0 0 1 8 8" fill="none" stroke={ACCENT} strokeWidth="2.4" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" width={15} height={15} fill="none" stroke={color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {ICON[kind]}
    </svg>
  );
}

function Step({ item, last }: { item: FeedItem; last: boolean }) {
  const [open, setOpen] = useState(false);
  const running = item.status === 'running';
  const bad = item.status === 'failed';
  const refused = item.status === 'declined';
  const color = bad ? RED : refused ? AMBER : item.kind === 'edit' ? MINT : item.kind === 'say' ? 'var(--hud-ink)' : item.kind === 'command' ? ACCENT : DIM;
  const canOpen = item.kind === 'command' && !!item.detail;

  return (
    <motion.div
      initial={{ opacity: 0, x: -8 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ duration: 0.22, ease: 'easeOut' }}
      className="relative flex gap-2.5 pb-2.5"
    >
      {!last && <span className="absolute bottom-0 left-[7px] top-[19px] w-px" style={{ background: 'rgba(var(--accent-rgb),0.16)' }} />}
      <span className="relative mt-[2px] shrink-0"><Glyph kind={item.kind} color={color} spin={running} /></span>
      <div className="min-w-0 flex-1">
        {item.kind === 'command' ? (
          <button
            type="button"
            disabled={!canOpen}
            onClick={() => setOpen((v) => !v)}
            className="block w-full text-left"
            style={{ cursor: canOpen ? 'pointer' : 'default' }}
          >
            <span className="block truncate text-[11.5px]" style={{ fontFamily: MONO, color: bad ? RED : 'var(--hud-ink)' }}>
              <span style={{ color: FAINT }}>$ </span>{item.text}
            </span>
            {(bad || refused) && <span className="text-[10.5px]" style={{ color }}>{bad ? 'failed' : 'not allowed'}{canOpen ? ' · tap for output' : ''}</span>}
          </button>
        ) : item.kind === 'say' ? (
          <p className="whitespace-pre-wrap text-[12.5px] leading-snug" style={{ color: 'var(--hud-ink)' }}>{item.text}</p>
        ) : item.kind === 'edit' ? (
          <p className="truncate text-[12px]" style={{ color: refused ? AMBER : MINT }}>
            <span style={{ color: DIM }}>{running ? 'Editing ' : refused ? 'Edit not allowed: ' : 'Edited '}</span>{item.text}
          </p>
        ) : (
          <p className="truncate text-[12px]" style={{ color: DIM, fontStyle: item.kind === 'think' ? 'italic' : 'normal' }}>
            {item.kind === 'search' ? 'Searched: ' : ''}{item.text}
          </p>
        )}
        {open && item.detail && (
          <pre
            className="mt-1 max-h-32 overflow-auto rounded-md px-2 py-1.5 text-[10.5px] leading-snug"
            style={{ fontFamily: MONO, color: DIM, background: 'rgba(0,0,0,0.32)', boxShadow: 'inset 0 0 0 1px rgba(var(--accent-rgb),0.12)' }}
          >
            {item.detail}
          </pre>
        )}
      </div>
    </motion.div>
  );
}

const KIND_MARK: Record<CodeFile['kind'], { letter: string; color: string }> = {
  add: { letter: 'A', color: MINT },
  update: { letter: 'M', color: ACCENT },
  delete: { letter: 'D', color: RED },
};

function FileRow({ file, onOpen }: { file: CodeFile; onOpen: () => void }) {
  const mark = KIND_MARK[file.kind];
  const slash = Math.max(file.path.lastIndexOf('/'), file.path.lastIndexOf('\\'));
  const name = file.path.slice(slash + 1);
  const dir = slash > 0 ? file.path.slice(0, slash) : '';
  const total = Math.max(1, file.added + file.removed);
  return (
    <motion.button
      type="button"
      layout
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      whileTap={{ scale: 0.98 }}
      onClick={() => { sfx('select', 0.4); onOpen(); }}
      className="group block w-full rounded-lg px-2 py-1.5 text-left"
      style={{ background: 'rgba(var(--accent-rgb),0.05)' }}
    >
      <div className="flex items-center gap-2">
        <span className="hud-font w-3 shrink-0 text-center text-[10px] font-bold" style={{ color: mark.color }}>{mark.letter}</span>
        <span className="min-w-0 flex-1 truncate text-[12px]" style={{ color: 'var(--hud-ink)' }}>{name}</span>
        <span className="hud-num shrink-0 text-[10.5px]">
          {file.added > 0 && <span style={{ color: MINT }}>+{file.added}</span>}
          {file.removed > 0 && <span style={{ color: RED }}> −{file.removed}</span>}
        </span>
      </div>
      {dir && <div className="truncate pl-5 text-[10px]" style={{ color: FAINT }}>{dir}</div>}
      <div className="ml-5 mt-1 flex h-[2px] overflow-hidden rounded-full" style={{ background: 'rgba(255,255,255,0.06)' }}>
        <span style={{ width: `${(file.added / total) * 100}%`, background: MINT }} />
        <span style={{ width: `${(file.removed / total) * 100}%`, background: RED }} />
      </div>
    </motion.button>
  );
}

function DiffView({ sessionId, file, onBack }: { sessionId: string; file: string; onBack: () => void }) {
  const [diff, setDiff] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    fetch(`/api/coder/${encodeURIComponent(sessionId)}?file=${encodeURIComponent(file)}`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((d: { diff?: string }) => { if (alive) setDiff(d.diff ?? ''); })
      .catch(() => { if (alive) setDiff(''); });
    return () => { alive = false; };
  }, [sessionId, file]);

  const lines = (diff ?? '').split('\n').filter((l) => !/^(diff --git|index |--- |\+\+\+ |new file mode|deleted file mode)/.test(l));
  return (
    <motion.div
      initial={{ opacity: 0, x: 24 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: 24 }}
      transition={{ duration: 0.2 }}
      className="absolute inset-0 z-10 flex flex-col"
      style={{ background: 'rgba(3,10,18,0.94)', backdropFilter: 'blur(14px)', WebkitBackdropFilter: 'blur(14px)' }}
    >
      <button type="button" onClick={() => { sfx('select', 0.4); onBack(); }} className="flex min-h-[38px] items-center gap-2 px-3 text-left">
        <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke={ACCENT} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m14 6-6 6 6 6" /></svg>
        <span className="truncate text-[12px]" style={{ fontFamily: MONO, color: 'var(--hud-ink)' }}>{file}</span>
      </button>
      <div className="min-h-0 flex-1 overflow-auto pb-2 text-[11px] leading-[1.5]" style={{ fontFamily: MONO }}>
        {diff === null ? (
          <p className="px-3 py-2" style={{ color: FAINT }}>Reading the change…</p>
        ) : lines.every((l) => !l.trim()) ? (
          <p className="px-3 py-2" style={{ color: FAINT }}>Nothing to show for this file.</p>
        ) : (
          <div className="min-w-max">
            {lines.map((line, i) => {
              const add = line.startsWith('+');
              const del = line.startsWith('-');
              const hunk = line.startsWith('@@');
              return (
                <div
                  key={i}
                  className="whitespace-pre px-3"
                  style={{
                    color: add ? MINT : del ? RED : hunk ? 'var(--hud-violet)' : DIM,
                    background: add ? 'rgba(124,245,196,0.08)' : del ? 'rgba(255,90,110,0.09)' : 'transparent',
                    opacity: hunk ? 0.75 : 1,
                  }}
                >
                  {line || ' '}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </motion.div>
  );
}

const APPROVAL_LABEL: Record<CodeApproval['kind'], string> = { command: 'Command', files: 'Files', network: 'Internet', access: 'Access' };

function ApprovalDock({ approval, more, onAnswer, busy }: { approval: CodeApproval; more: number; onAnswer: (d: ApprovalDecision) => void; busy: boolean }) {
  return (
    <motion.div
      key={approval.id}
      initial={{ opacity: 0, y: 40 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 40 }}
      transition={{ type: 'spring', stiffness: 380, damping: 30 }}
      className="absolute inset-x-2.5 bottom-2.5 z-20"
      style={{ filter: 'drop-shadow(0 0 18px rgba(255,181,71,0.22)) drop-shadow(0 10px 26px rgba(0,0,0,0.55))' }}
      role="alertdialog"
      aria-label={approval.title}
    >
      <div
        className="px-3.5 pb-3 pt-2.5"
        style={{ clipPath: CUT, background: 'linear-gradient(180deg, rgba(20,14,4,0.96), rgba(6,10,16,0.96))', border: '1px solid rgba(255,181,71,0.5)' }}
      >
        <div className="flex items-center gap-2">
          <span className="relative flex h-2 w-2">
            <span className="absolute inset-0 animate-ping rounded-full" style={{ background: AMBER, opacity: 0.6 }} />
            <span className="relative h-2 w-2 rounded-full" style={{ background: AMBER }} />
          </span>
          <span className="hud-font text-[9.5px] uppercase tracking-[0.24em]" style={{ color: AMBER }}>
            Needs your OK · {APPROVAL_LABEL[approval.kind]}{more > 0 ? ` · ${more} more waiting` : ''}
          </span>
        </div>
        <h3 className="hud-font mt-1 text-[14px] font-semibold leading-snug" style={{ color: 'var(--hud-ink)' }}>{approval.title}</h3>
        <pre
          className="mt-1.5 max-h-20 overflow-auto whitespace-pre-wrap break-words rounded-md px-2 py-1.5 text-[11px] leading-snug"
          style={{ fontFamily: MONO, color: 'var(--hud-ink)', background: 'rgba(0,0,0,0.4)', boxShadow: 'inset 0 0 0 1px rgba(255,181,71,0.18)' }}
        >
          {approval.detail}
        </pre>
        {approval.reason && <p className="mt-1 text-[11.5px] leading-snug" style={{ color: DIM }}>{approval.reason}</p>}
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          <motion.button
            type="button" disabled={busy} whileTap={{ scale: 0.96 }} onClick={() => onAnswer('approve')}
            className="hud-font min-h-[38px] flex-1 px-3 text-[12px] font-semibold uppercase tracking-[0.14em]"
            style={{ clipPath: CUT, background: 'linear-gradient(180deg, rgba(var(--accent-rgb),0.95), rgba(var(--accent-rgb),0.7))', color: '#02121a' }}
          >
            Allow once
          </motion.button>
          {approval.canRemember && (
            <motion.button
              type="button" disabled={busy} whileTap={{ scale: 0.96 }} onClick={() => onAnswer('always')}
              className="hud-font min-h-[38px] flex-1 px-3 text-[11.5px] font-semibold uppercase tracking-[0.12em]"
              style={{ clipPath: CUT, background: 'rgba(var(--accent-rgb),0.12)', boxShadow: 'inset 0 0 0 1px rgba(var(--accent-rgb),0.55)', color: ACCENT }}
            >
              Allow this session
            </motion.button>
          )}
          <motion.button
            type="button" disabled={busy} whileTap={{ scale: 0.96 }} onClick={() => onAnswer('deny')}
            className="hud-font min-h-[38px] px-4 text-[11.5px] font-semibold uppercase tracking-[0.12em]"
            style={{ clipPath: CUT, background: 'rgba(255,90,110,0.1)', boxShadow: 'inset 0 0 0 1px rgba(255,90,110,0.5)', color: RED }}
          >
            Deny
          </motion.button>
        </div>
      </div>
    </motion.div>
  );
}

// ── The widget ──────────────────────────────────────────────────────────────

const STATUS: Record<CodeSession['status'], { label: string; color: string }> = {
  starting: { label: 'Starting', color: ACCENT },
  running: { label: 'Coding', color: ACCENT },
  waiting: { label: 'Needs you', color: AMBER },
  completed: { label: 'Done', color: MINT },
  failed: { label: 'Did not finish', color: RED },
  stopped: { label: 'Stopped', color: AMBER },
};

export function CodingWidget({ sessionId }: { sessionId?: string } = {}) {
  const { session, loaded } = useCodingSession(sessionId);
  const [now, setNow] = useState(() => Date.now());
  const [openFile, setOpenFile] = useState<string | null>(null);
  const [showFiles, setShowFiles] = useState(false);
  const [answering, setAnswering] = useState(false);
  const feedRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const lastApproval = useRef<string | null>(null);

  const live = !!session && isLive(session.status);
  const approval = session?.approvals[0] ?? null;

  useEffect(() => {
    if (!live) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [live]);

  // Keeps the newest step in view unless the user has scrolled back to read.
  useEffect(() => {
    const el = feedRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [session?.feed.length, session?.saying, session?.status]);

  useEffect(() => {
    if (approval && approval.id !== lastApproval.current) sfx('notification', 0.7);
    lastApproval.current = approval?.id ?? null;
  }, [approval]);

  const answer = useCallback(async (decision: ApprovalDecision) => {
    if (!session || !approval) return;
    setAnswering(true);
    sfx(decision === 'deny' ? 'denied' : 'select_confirm', 0.6);
    try {
      await fetch(`/api/coder/${encodeURIComponent(session.id)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ approval: approval.id, decision }),
      });
    } catch { /* the question stays up; they can tap again */ }
    setAnswering(false);
  }, [session, approval]);

  const stop = useCallback(async () => {
    if (!session) return;
    sfx('denied', 0.6);
    try { await fetch(`/api/coder/${encodeURIComponent(session.id)}`, { method: 'DELETE' }); } catch { /* still running; the button is still there */ }
  }, [session]);

  if (!session) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
        <svg viewBox="0 0 24 24" width={26} height={26} fill="none" stroke={ACCENT} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" opacity={0.7} aria-hidden>
          <path d="m8 7-5 5 5 5M16 7l5 5-5 5M13.5 4l-3 16" />
        </svg>
        <p className="text-[12.5px] leading-snug" style={{ color: DIM }}>
          {loaded ? 'Nothing is being coded right now. Ask Jarvis to fix or build something and it will show up here.' : 'Looking for a coding session…'}
        </p>
      </div>
    );
  }

  const modeling = session.kind === 'cad';
  const status = modeling && session.status === 'running' ? { ...STATUS.running, label: 'Modeling' } : STATUS[session.status];
  const elapsed = clock((session.endedAt ?? now) - session.startedAt);
  const added = session.files.reduce((n, f) => n + f.added, 0);
  const removed = session.files.reduce((n, f) => n + f.removed, 0);
  const title = session.title ?? session.project ?? session.folder.split(/[\\/]/).filter(Boolean).pop() ?? 'Code';
  const planLeft = session.plan.filter((p) => p.status !== 'completed').length;

  const files = (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="hud-font flex items-center justify-between pb-1.5 text-[9.5px] uppercase tracking-[0.22em]" style={{ color: FAINT }}>
        <span>{session.files.length ? `${session.files.length} ${session.files.length === 1 ? 'file' : 'files'} changed` : 'No changes yet'}</span>
      </div>
      <div className="min-h-0 flex-1 space-y-1 overflow-y-auto pr-0.5">
        {session.files.map((f) => <FileRow key={f.path} file={f} onOpen={() => setOpenFile(f.path)} />)}
        {!session.files.length && (
          <p className="px-1 text-[11px] leading-snug" style={{ color: FAINT }}>{live ? 'Files appear here the moment he edits them.' : 'This session did not change any files.'}</p>
        )}
        {session.plan.length > 0 && (
          <div className="mt-2 border-t pt-2" style={{ borderColor: 'rgba(var(--accent-rgb),0.12)' }}>
            {session.plan.map((p, i) => (
              <div key={i} className="flex items-start gap-1.5 py-[2px] text-[11px] leading-snug" style={{ color: p.status === 'completed' ? FAINT : p.status === 'inProgress' ? 'var(--hud-ink)' : DIM }}>
                <span className="mt-[3px] h-[7px] w-[7px] shrink-0 rounded-full" style={{
                  background: p.status === 'completed' ? MINT : p.status === 'inProgress' ? ACCENT : 'transparent',
                  boxShadow: p.status === 'pending' ? `inset 0 0 0 1px ${FAINT}` : p.status === 'inProgress' ? `0 0 6px ${ACCENT}` : 'none',
                }} />
                <span style={{ textDecoration: p.status === 'completed' ? 'line-through' : 'none' }}>{p.step}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className="@container relative flex h-full w-full flex-col overflow-hidden" style={{ color: 'var(--hud-ink)' }}>
      {/* What, where, how long */}
      <div className="flex items-center gap-3 px-3.5 pb-2 pt-3">
        <span className="relative flex h-2.5 w-2.5 shrink-0">
          {live && <span className="absolute inset-0 animate-ping rounded-full" style={{ background: status.color, opacity: 0.55 }} />}
          <span className="relative h-2.5 w-2.5 rounded-full" style={{ background: status.color, boxShadow: `0 0 8px ${status.color}` }} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <span className="hud-font truncate text-[14px] font-semibold">{title}</span>
            <span className="hud-font shrink-0 text-[9.5px] uppercase tracking-[0.22em]" style={{ color: status.color }}>{status.label}</span>
          </div>
          <div className="truncate text-[11.5px]" style={{ color: DIM }}>{live ? session.activity || 'Working' : session.task}</div>
        </div>
        {(added > 0 || removed > 0) && (
          <span className="hud-num shrink-0 text-[12px]">
            <span style={{ color: MINT }}>+{added}</span> <span style={{ color: RED }}>−{removed}</span>
          </span>
        )}
        <span className="hud-num shrink-0 text-[11.5px]" style={{ color: FAINT }}>{elapsed}</span>
        {live && (
          <motion.button
            type="button" whileTap={{ scale: 0.95 }} onClick={() => void stop()}
            className="hud-font min-h-[32px] shrink-0 px-3 text-[10.5px] font-semibold uppercase tracking-[0.16em]"
            style={{ clipPath: CUT, background: 'rgba(255,90,110,0.1)', boxShadow: 'inset 0 0 0 1px rgba(255,90,110,0.5)', color: RED }}
          >
            Stop
          </motion.button>
        )}
      </div>

      {/* A line of light that runs while he works */}
      <div className="relative mx-3.5 h-px overflow-hidden" style={{ background: 'rgba(var(--accent-rgb),0.14)' }}>
        {live && (
          <motion.span
            className="absolute inset-y-0 w-1/3"
            style={{ background: `linear-gradient(90deg, transparent, ${session.status === 'waiting' ? AMBER : ACCENT}, transparent)` }}
            animate={{ left: ['-35%', '100%'] }}
            transition={{ duration: session.status === 'waiting' ? 2.6 : 1.5, repeat: Infinity, ease: 'linear' }}
          />
        )}
      </div>

      {/* Narrow panels switch between the two sides instead of squeezing both in */}
      <div className="flex gap-1.5 px-3.5 pt-2 @[470px]:hidden">
        {(['Steps', 'Files'] as const).map((tab) => {
          const on = (tab === 'Files') === showFiles;
          return (
            <button
              key={tab} type="button" onClick={() => setShowFiles(tab === 'Files')}
              className="hud-font min-h-[28px] rounded-full px-3 text-[10px] uppercase tracking-[0.18em]"
              style={{ color: on ? ACCENT : FAINT, background: on ? 'rgba(var(--accent-rgb),0.12)' : 'transparent' }}
            >
              {tab}{tab === 'Files' && session.files.length ? ` ${session.files.length}` : ''}
            </button>
          );
        })}
      </div>

      <div className="relative flex min-h-0 flex-1 gap-3 px-3.5 pb-3 pt-2.5">
        {/* Step by step */}
        <div
          ref={feedRef}
          onScroll={(e) => {
            const el = e.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          }}
          className={`min-h-0 min-w-0 flex-1 overflow-y-auto pr-1 ${showFiles ? 'hidden @[470px]:block' : ''}`}
          style={{ paddingBottom: approval ? 150 : 0 }}
        >
          <p className="mb-2.5 text-[11.5px] leading-snug" style={{ color: FAINT }}>
            <span className="hud-font mr-1.5 text-[9.5px] uppercase tracking-[0.22em]">Task</span>{session.task}
          </p>
          {session.feed.map((item, i) => <Step key={item.id} item={item} last={i === session.feed.length - 1 && !session.saying} />)}
          {session.saying && (
            <div className="flex gap-2.5 pb-2.5">
              <span className="mt-[2px] shrink-0"><Glyph kind="say" color="var(--hud-ink)" /></span>
              <p className="min-w-0 flex-1 whitespace-pre-wrap text-[12.5px] leading-snug">
                {session.saying}
                <span className="ml-0.5 inline-block h-[13px] w-[6px] translate-y-[2px] animate-pulse" style={{ background: ACCENT }} />
              </p>
            </div>
          )}
          {live && !session.feed.length && !session.saying && (
            <p className="text-[12px]" style={{ color: DIM }}>{session.activity || 'Starting up'}…</p>
          )}
          {!live && session.status !== 'completed' && session.error && (
            <p className="mt-1 rounded-md px-2.5 py-2 text-[12px] leading-snug" style={{ color: session.status === 'failed' ? RED : AMBER, background: session.status === 'failed' ? 'rgba(255,90,110,0.08)' : 'rgba(255,181,71,0.08)' }}>
              {plainError(session.error).message}
              {plainError(session.error).details && (
                <details className="mt-1 text-[11px] opacity-70">
                  <summary className="cursor-pointer underline underline-offset-4">Details</summary>
                  <span className="break-all font-mono">{plainError(session.error).details}</span>
                </details>
              )}
            </p>
          )}
          {live && planLeft > 0 && (
            <p className="hud-font pt-1 text-[9.5px] uppercase tracking-[0.2em]" style={{ color: FAINT }}>{planLeft} {planLeft === 1 ? 'step' : 'steps'} left in his plan</p>
          )}
        </div>

        {/* What he has touched */}
        <div
          className={`min-h-0 flex-col @[470px]:flex @[470px]:w-[36%] @[470px]:max-w-[240px] @[470px]:flex-none @[470px]:border-l @[470px]:pl-3 ${showFiles ? 'flex flex-1' : 'hidden'}`}
          style={{ borderColor: 'rgba(var(--accent-rgb),0.12)', paddingBottom: approval ? 150 : 0 }}
        >
          {files}
        </div>

        <AnimatePresence>
          {openFile && <DiffView key={openFile} sessionId={session.id} file={openFile} onBack={() => setOpenFile(null)} />}
        </AnimatePresence>
      </div>

      <AnimatePresence>
        {approval && <ApprovalDock approval={approval} more={session.approvals.length - 1} onAnswer={(d) => void answer(d)} busy={answering} />}
      </AnimatePresence>
    </div>
  );
}
