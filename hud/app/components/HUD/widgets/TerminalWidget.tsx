'use client';

/**
 * Jarvis's debug console. Reads the flight recorder (app/lib/trace.ts) and
 * lays each conversation turn out in order: what he heard, every tool he
 * chose with its arguments and result, what the Agent Engine did step by step
 * (with its reasoning where the model gives it), what he said back, and
 * anything the voice service complained about. Problems are flagged inline.
 */

import { Fragment, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AGENT_TASK_EVENT } from '../../../lib/agent-tools';
import {
  clearTrace,
  getTrace,
  onTrace,
  summariseArgs,
  traceAgentTask,
  traceRemoteTurn,
  type AgentTaskView,
  type TraceEvent,
  type TraceKind,
  type TraceStatus,
} from '../../../lib/trace';

type Filter = 'all' | 'conversation' | 'tools' | 'agent' | 'problems';

const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'conversation', label: 'Said' },
  { id: 'tools', label: 'Tools' },
  { id: 'agent', label: 'Agent' },
  { id: 'problems', label: 'Problems' },
];

const KIND_LABEL: Record<TraceKind, string> = {
  heard: 'YOU',
  said: 'JARVIS',
  tool: 'TOOL',
  voice: 'VOICE',
  agent: 'AGENT',
  shell: 'SHELL',
  error: 'ERROR',
  screen: 'SCREEN',
  note: 'NOTE',
};

const KIND_COLOR: Record<TraceKind, string> = {
  heard: 'var(--hud-ink)',
  said: 'rgb(var(--accent-rgb))',
  tool: 'var(--hud-amber)',
  voice: 'var(--hud-violet)',
  agent: 'var(--hud-mint)',
  shell: 'rgba(124,245,196,0.8)',
  error: 'var(--hud-red)',
  screen: 'var(--hud-ink-dim)',
  note: 'var(--hud-violet)',
};

const STATUS_COLOR: Record<TraceStatus, string> = {
  running: 'rgb(var(--accent-rgb))',
  ok: 'var(--hud-mint)',
  fail: 'var(--hud-red)',
  warn: 'var(--hud-amber)',
  info: 'var(--hud-ink-faint)',
};

const EMPTY: TraceEvent[] = [];

function useTrace(): TraceEvent[] {
  return useSyncExternalStore(onTrace, getTrace, () => EMPTY);
}

/** While an Agent Engine task runs, poll it so its steps show up live. */
function useAgentWatch() {
  useEffect(() => {
    let disposed = false;
    let timer: number | undefined;
    let until = Date.now() + 20_000;
    const tick = async () => {
      timer = undefined;
      let running = false;
      try {
        const res = await fetch('/api/agent/tasks', { cache: 'no-store' });
        if (res.ok) {
          const data = (await res.json()) as { tasks?: AgentTaskView[] };
          const recent = (data.tasks ?? []).filter((t) => Date.now() - Date.parse(t.startedAt) < 60 * 60_000);
          for (const task of recent) traceAgentTask(task);
          running = recent.some((t) => t.status === 'running');
        }
      } catch { /* the server is restarting */ }
      if (disposed) return;
      if (running) until = Date.now() + 4_000;
      if (Date.now() < until) timer = window.setTimeout(tick, 1200);
    };
    const wake = () => {
      until = Date.now() + 30_000;
      if (timer === undefined) timer = window.setTimeout(tick, 300);
    };
    window.addEventListener(AGENT_TASK_EVENT, wake);
    void tick();
    return () => {
      disposed = true;
      window.removeEventListener(AGENT_TASK_EVENT, wake);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, []);
}

const clock = (at: number) => {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
};

const duration = (ms?: number) => (ms === undefined ? '' : ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`);

function pretty(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  try {
    const text = JSON.stringify(value, (_k, v) => (typeof v === 'string' && v.length > 1200 ? `${v.slice(0, 1200)}… [${v.length} chars]` : v), 2);
    return text.length > 8000 ? `${text.slice(0, 8000)}\n… [cut]` : text;
  } catch {
    return String(value);
  }
}

function matches(e: TraceEvent, filter: Filter, query: string): boolean {
  if (filter === 'conversation' && e.kind !== 'heard' && e.kind !== 'said' && e.kind !== 'note') return false;
  if (filter === 'tools' && e.kind !== 'tool' && e.kind !== 'shell' && e.kind !== 'screen' && e.kind !== 'heard') return false;
  if (filter === 'agent' && e.kind !== 'agent' && e.kind !== 'heard') return false;
  if (filter === 'problems' && !(e.status === 'fail' || e.status === 'warn' || (e.flags?.length ?? 0) > 0)) return false;
  if (!query) return true;
  const hay = `${e.title} ${e.subtitle ?? ''} ${e.flags?.join(' ') ?? ''} ${e.kind === 'tool' || e.kind === 'agent' ? pretty(e.args) + pretty(e.result) : ''}`.toLowerCase();
  return hay.includes(query.toLowerCase());
}

function asText(list: TraceEvent[]): string {
  return list.map((e) => {
    const head = `${clock(e.at)} [${KIND_LABEL[e.kind]}${e.status !== 'info' ? ` ${e.status}` : ''}] ${e.title}${e.subtitle ? `  ${e.subtitle}` : ''}${e.durationMs !== undefined ? `  (${duration(e.durationMs)})` : ''}`;
    const extra = [
      ...(e.flags?.length ? [`  ! ${e.flags.join(' · ')}`] : []),
      ...(e.kind === 'tool' && e.args ? [`  args: ${JSON.stringify(e.args)}`] : []),
      ...(e.kind === 'tool' && e.result !== undefined ? [`  result: ${JSON.stringify(e.result).slice(0, 2000)}`] : []),
      ...(e.kind === 'agent' ? agentText(e.result as AgentTaskView | undefined) : []),
      ...((e.kind === 'error' || e.kind === 'shell' || e.kind === 'voice' || e.kind === 'note') && e.result ? [`  ${pretty(e.result).replace(/\n/g, '\n  ')}`] : []),
    ];
    return [head, ...extra].join('\n');
  }).join('\n');
}

function agentText(task?: AgentTaskView): string[] {
  if (!task?.steps) return [];
  return task.steps.flatMap((s) => [
    ...(s.thought ? [`    thinking: ${s.thought}`] : []),
    `    ${s.id}. ${s.tool} ${summariseArgs(s.args)} → ${s.status}${s.result?.error ? `: ${s.result.error}` : ''}`,
  ]).concat(task.summary ? [`    outcome: ${task.summary}`] : []);
}

// ── Rows ────────────────────────────────────────────────────────────────────

function Flags({ flags }: { flags?: string[] }) {
  if (!flags?.length) return null;
  return (
    <span className="ml-1 inline-flex flex-wrap gap-1 align-middle">
      {flags.map((f) => (
        <span key={f} className="rounded-sm px-1.5 py-px text-[9.5px] tracking-wide" style={{ background: 'rgba(255,181,71,0.14)', color: 'var(--hud-amber)', border: '1px solid rgba(255,181,71,0.3)' }}>
          {f}
        </span>
      ))}
    </span>
  );
}

function Detail({ label, value }: { label: string; value: unknown }) {
  const text = pretty(value);
  if (!text) return null;
  return (
    <div className="mt-1">
      <div className="text-[9.5px] uppercase tracking-[0.16em]" style={{ color: 'var(--hud-ink-faint)' }}>{label}</div>
      <pre className="mt-0.5 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-sm p-2 text-[11px] leading-[1.5]" style={{ background: 'rgba(0,0,0,0.35)', color: 'var(--hud-ink-dim)' }}>
        {text}
      </pre>
    </div>
  );
}

function AgentSteps({ task }: { task: AgentTaskView }) {
  return (
    <div className="mt-1.5 space-y-1 border-l pl-3" style={{ borderColor: 'rgba(124,245,196,0.25)' }}>
      {(task.steps ?? []).map((s) => (
        <div key={s.id} className="text-[11px] leading-[1.5]">
          {s.thought && (
            <div className="italic" style={{ color: 'var(--hud-ink-faint)' }}>“{s.thought}”</div>
          )}
          <div className="flex gap-2">
            <span style={{ color: s.status === 'succeeded' ? 'var(--hud-mint)' : s.status === 'running' ? 'rgb(var(--accent-rgb))' : s.status === 'refused' ? 'var(--hud-amber)' : 'var(--hud-red)' }}>
              {s.status === 'succeeded' ? '✓' : s.status === 'running' ? '…' : s.status === 'refused' ? '⊘' : '✗'}
            </span>
            <span className="min-w-0 break-words">
              <span style={{ color: 'var(--hud-amber)' }}>{s.tool}</span>{' '}
              <span style={{ color: 'var(--hud-ink-dim)' }}>{summariseArgs(s.args)}</span>
              {s.result?.error && <span style={{ color: 'var(--hud-red)' }}>{`  → ${s.result.error_code ?? ''} ${s.result.error}`}</span>}
              {!s.result?.error && s.result?.preview && <span style={{ color: 'var(--hud-ink-faint)' }}>{`  → ${s.result.preview}`}</span>}
            </span>
          </div>
        </div>
      ))}
      {task.approval && (
        <div className="text-[11px]" style={{ color: 'var(--hud-amber)' }}>Waiting for approval: {task.approval.reason} — {task.approval.detail}</div>
      )}
      {task.summary && task.status !== 'running' && (
        <div className="text-[11px]" style={{ color: 'var(--hud-ink)' }}>Outcome: {task.summary}</div>
      )}
      {task.usage && (
        <div className="text-[10px]" style={{ color: 'var(--hud-ink-faint)' }}>
          {task.usage.model} · {task.usage.modelCalls ?? 0} model calls · {task.usage.toolCalls ?? 0} tool calls{task.durationMs ? ` · ${duration(task.durationMs)}` : ''}
        </div>
      )}
    </div>
  );
}

function Row({ e, open, onToggle }: { e: TraceEvent; open: boolean; onToggle: () => void }) {
  const expandable = e.kind === 'tool' || e.kind === 'agent' || ((e.kind === 'error' || e.kind === 'shell' || e.kind === 'voice' || e.kind === 'note') && e.result !== undefined);
  const speech = e.kind === 'heard' || e.kind === 'said';
  const task = e.kind === 'agent' ? (e.result as AgentTaskView | undefined) : undefined;
  return (
    <div className="py-[3px]">
      <div
        role={expandable ? 'button' : undefined}
        tabIndex={expandable ? 0 : undefined}
        aria-expanded={expandable ? open : undefined}
        onClick={expandable ? onToggle : undefined}
        onKeyDown={expandable ? (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); onToggle(); } } : undefined}
        className={`flex gap-2 text-[11.5px] leading-[1.55] ${expandable ? 'cursor-pointer rounded-sm hover:bg-white/[0.03]' : ''}`}
      >
        <span className="shrink-0 tabular-nums" style={{ color: 'var(--hud-ink-faint)' }}>{clock(e.at)}</span>
        <span className="w-[52px] shrink-0 text-[10px] font-semibold tracking-[0.12em]" style={{ color: KIND_COLOR[e.kind], paddingTop: 1 }}>
          {KIND_LABEL[e.kind]}
        </span>
        <span className="min-w-0 flex-1 break-words">
          {!speech && <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full align-middle" style={{ background: STATUS_COLOR[e.status], boxShadow: e.status === 'running' ? `0 0 6px ${STATUS_COLOR.running}` : undefined }} />}
          <span style={{ color: speech ? (e.kind === 'heard' ? 'var(--hud-ink)' : 'rgba(var(--accent-rgb),0.95)') : e.status === 'fail' ? 'var(--hud-red)' : 'var(--hud-ink)', fontStyle: e.kind === 'said' ? 'italic' : undefined }}>
            {speech ? `“${e.title}”` : e.title}
          </span>
          {e.subtitle && <span className="ml-2" style={{ color: 'var(--hud-ink-dim)' }}>{e.subtitle}</span>}
          {e.durationMs !== undefined && <span className="ml-2 tabular-nums" style={{ color: 'var(--hud-ink-faint)' }}>{duration(e.durationMs)}</span>}
          {e.via && (e.kind === 'heard' || e.kind === 'said') && <span className="ml-2 text-[9.5px] uppercase tracking-wider" style={{ color: 'var(--hud-ink-faint)' }}>{e.via}</span>}
          {e.kind === 'said' && e.title.length >= 1200 && (
            <button
              type="button"
              onClick={(ev) => {
                ev.stopPropagation();
                window.dispatchEvent(new CustomEvent('jarvis:open-triage', { detail: { text: e.title, contextLabel: 'Comms Log Reply' } }));
              }}
              className="ml-2 rounded-sm px-1.5 py-px text-[9.5px] tracking-wide hover:brightness-125"
              style={{ background: 'rgba(var(--accent-rgb),0.16)', color: 'rgb(var(--accent-rgb))', border: '1px solid rgba(var(--accent-rgb),0.4)' }}
              title="Distill this long reply into Must-Knows & Checkable Actions"
            >
              Triage
            </button>
          )}
          <Flags flags={e.flags} />
        </span>
        {expandable && <span className="shrink-0" style={{ color: 'var(--hud-ink-faint)' }}>{open ? '▾' : '▸'}</span>}
      </div>
      {task && <AgentSteps task={task} />}
      {open && expandable && !task && (
        <div className="ml-[118px]">
          {e.kind === 'tool' && <Detail label="Arguments" value={e.args} />}
          <Detail label={e.kind === 'tool' ? 'Result' : 'Detail'} value={e.result} />
        </div>
      )}
    </div>
  );
}

// ── Widget ──────────────────────────────────────────────────────────────────

/** Pulls any turns sent from Mobile/Cockpit in `Desktop HUD - Live` into the visible Comms Log. */
function useMobileHudSync() {
  useEffect(() => {
    let disposed = false;
    const sync = async () => {
      try {
        const res = await fetch('/api/aletheia/hud-thread', { cache: 'no-store' });
        if (!res.ok || disposed) return;
        const data = (await res.json()) as {
          messages?: Array<{ role?: string; text?: string; ts?: number }>;
        };
        for (const m of data.messages ?? []) {
          if (typeof m.text !== 'string' || !m.text.trim()) continue;
          const role = m.role === 'assistant' ? 'jarvis' : 'user';
          traceRemoteTurn(role, m.text, m.ts, 'spine');
        }
      } catch {
        /* server unreachable */
      }
    };
    void sync();
    const timer = window.setInterval(() => void sync(), 15_000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, []);
}

export function TerminalWidget() {
  const all = useTrace();
  useAgentWatch();
  useMobileHudSync();
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [follow, setFollow] = useState(true);
  const [copied, setCopied] = useState(false);
  const [openIds, setOpenIds] = useState<Set<string>>(() => new Set());
  const scrollRef = useRef<HTMLDivElement>(null);

  const shown = useMemo(() => all.filter((e) => matches(e, filter, query.trim())).sort((a, b) => a.at - b.at), [all, filter, query]);
  const problems = useMemo(() => all.filter((e) => e.status === 'fail' || e.status === 'warn' || (e.flags?.length ?? 0) > 0).length, [all]);

  useEffect(() => {
    if (!follow) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [shown, follow]);

  const toggle = (id: string) => setOpenIds((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const copy = () => {
    void navigator.clipboard.writeText(asText(shown)).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  const chip = (active: boolean) => ({
    background: active ? 'rgba(var(--accent-rgb),0.18)' : 'transparent',
    border: `1px solid ${active ? 'rgba(var(--accent-rgb),0.6)' : 'rgba(255,255,255,0.1)'}`,
    color: active ? 'var(--hud-ink)' : 'var(--hud-ink-dim)',
  });

  return (
    <div className="flex h-full select-text flex-col font-mono" onPointerDown={(e) => e.stopPropagation()}>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-3 py-2" style={{ borderBottom: '1px solid rgba(var(--accent-rgb),0.14)' }}>
        {FILTERS.map((f) => (
          <button key={f.id} type="button" onClick={() => setFilter(f.id)} className="rounded-sm px-2 py-0.5 text-[10px] tracking-[0.1em]" style={chip(filter === f.id)} aria-pressed={filter === f.id}>
            {f.label}{f.id === 'problems' && problems ? ` ${problems}` : ''}
          </button>
        ))}
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search…"
          aria-label="Search the trace"
          className="ml-1 h-6 min-w-[90px] flex-1 rounded-sm px-2 text-[11px] outline-none"
          style={{ background: 'rgba(0,0,0,0.35)', border: '1px solid rgba(255,255,255,0.1)', color: 'var(--hud-ink)' }}
        />
        <button type="button" onClick={() => setFollow((v) => !v)} className="rounded-sm px-2 py-0.5 text-[10px]" style={chip(follow)} aria-pressed={follow} title="Keep scrolled to the newest">
          {follow ? 'Following' : 'Paused'}
        </button>
        <button type="button" onClick={copy} className="rounded-sm px-2 py-0.5 text-[10px]" style={chip(false)} title="Copy what is shown, with arguments and results">
          {copied ? 'Copied' : 'Copy'}
        </button>
        <button type="button" onClick={clearTrace} className="rounded-sm px-2 py-0.5 text-[10px]" style={chip(false)}>Clear</button>
      </div>

      <div
        ref={scrollRef}
        className="hud-scroll min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-3 py-2"
        onWheel={(e) => { if (e.deltaY < 0) setFollow(false); }}
      >
        {shown.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-1 text-center text-[11px]" style={{ color: 'var(--hud-ink-faint)' }}>
            <span>{all.length ? 'Nothing matches.' : 'Talk to Jarvis and every step shows up here:'}</span>
            {!all.length && <span>what he heard, each tool and its result, the agent’s steps, and what he said.</span>}
          </div>
        ) : (
          shown.map((e, i) => (
            <Fragment key={e.id}>
              {e.kind === 'heard' && i > 0 && <div className="my-1.5 h-px" style={{ background: 'linear-gradient(90deg, rgba(var(--accent-rgb),0.3), transparent)' }} />}
              <Row e={e} open={openIds.has(e.id)} onToggle={() => toggle(e.id)} />
            </Fragment>
          ))
        )}
      </div>
    </div>
  );
}
