'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { sfx } from '../../lib/sfx';
import {
  computeThreadProgress,
  isSwarmTaskDone,
  normalizeSwarmMentions,
} from '../../lib/aletheia/swarm-plan';

export interface SwarmMember {
  name: string;
  role: string;
  model: string;
  status: 'working' | 'waiting' | 'done' | 'blocked' | 'killed';
  workspace: 'inherit' | 'share' | 'branch';
  brief: string;
  lastPostSeq?: number;
  lastPostSummary?: string;
  updatedAt?: number | string;
  sessionKey?: string;
}

export interface SwarmPost {
  seq: number;
  from: string;
  mentions?: string[];
  text: string;
  timestamp: number | string;
  kind?: 'brief' | 'update' | 'done' | 'blocked' | 'note';
}

export interface SwarmThreadPlan {
  id: string;
  title: string;
  goal?: string;
  tasks?: string[];
  members?: string[];
  done?: number;
  total?: number;
}

export interface SwarmPlan {
  goal?: { title?: string; line?: string };
  tasks?: Record<string, string>;
  threads?: SwarmThreadPlan[];
}

export interface SwarmRecord {
  id: string;
  title: string;
  status: 'live' | 'done' | 'stopped';
  createdAt?: number | string;
  updatedAt?: number | string;
  sourceSessionKey?: string;
  plan?: SwarmPlan;
  members: SwarmMember[];
  board: SwarmPost[];
}

type SwarmTab = 'overview' | 'board' | 'members' | 'graph';
type GraphMode = 'hive' | 'mentions';

function formatStamp(ts: number | string | undefined): string {
  if (!ts) return '';
  const d = typeof ts === 'number' ? new Date(ts) : new Date(String(ts));
  if (Number.isNaN(d.getTime())) return String(ts);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function isTaskDone(status: string | undefined | null): boolean {
  return isSwarmTaskDone(status);
}

function taskTone(status: string | undefined | null): { color: string; symbol: string } {
  const s = String(status ?? '').trim().toLowerCase();
  if (isTaskDone(s)) return { color: 'var(--jv-ok)', symbol: '✓' };
  if (s === 'working' || s === 'in_progress' || s === 'running') {
    return { color: 'rgb(var(--accent-rgb))', symbol: '◈' };
  }
  if (s === 'blocked' || s === 'failed' || s === 'error') {
    return { color: 'var(--jv-bad)', symbol: '✕' };
  }
  return { color: 'var(--jv-faint)', symbol: '○' };
}

function memberStatusColor(status: SwarmMember['status']): string {
  switch (status) {
    case 'working':
      return 'rgb(var(--accent-rgb))';
    case 'done':
      return 'var(--jv-ok)';
    case 'blocked':
    case 'killed':
      return 'var(--jv-bad)';
    default:
      return 'var(--jv-warn)';
  }
}

function hexPoints(cx: number, cy: number, r: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    const angle = (Math.PI / 3) * i - Math.PI / 6;
    pts.push(`${(cx + r * Math.cos(angle)).toFixed(1)},${(cy + r * Math.sin(angle)).toFixed(1)}`);
  }
  return pts.join(' ');
}

export function AntigravitySwarmPanel() {
  const [swarms, setSwarms] = useState<SwarmRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [activeSwarm, setActiveSwarm] = useState<SwarmRecord | null>(null);
  const [tab, setTab] = useState<SwarmTab>('overview');
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Header + New Swarm creator
  const [showNewSwarm, setShowNewSwarm] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newGoalTitle, setNewGoalTitle] = useState('');
  const [newGoalLine, setNewGoalLine] = useState('');
  const [creating, setCreating] = useState(false);

  // Overview state
  const [checklistOpen, setChecklistOpen] = useState(true);

  // Board state
  const [boardSearch, setBoardSearch] = useState('');
  const [postText, setPostText] = useState('');
  const [posting, setPosting] = useState(false);
  const boardEndRef = useRef<HTMLDivElement | null>(null);

  // Members state
  const [showAddWorker, setShowAddWorker] = useState(false);
  const [workerName, setWorkerName] = useState('');
  const [workerRole, setWorkerRole] = useState('worker');
  const [workerModel, setWorkerModel] = useState('qwen/qwen4-max');
  const [workerBrief, setWorkerBrief] = useState('');
  const [addingWorker, setAddingWorker] = useState(false);

  // Graph state
  const [graphMode, setGraphMode] = useState<GraphMode>('hive');
  const [scrubSeq, setScrubSeq] = useState<number>(0);

  const fetchSwarmList = useCallback(async () => {
    try {
      const res = await fetch('/api/aletheia/swarms', { cache: 'no-store' });
      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; swarms?: SwarmRecord[]; error?: string }
        | SwarmRecord[]
        | null;
      const list = Array.isArray(data)
        ? data
        : Array.isArray(data?.swarms)
          ? data.swarms
          : [];
      setSwarms(list);
      if (list.length > 0) {
        setSelectedId((prev) => (prev && list.some((s) => s.id === prev) ? prev : list[0]!.id));
      }
      if (data && !Array.isArray(data) && data.ok === false && data.error) {
        setError(data.error);
      } else {
        setError(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach Swarm API');
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchSwarmDetail = useCallback(async (id: string) => {
    if (!id) {
      setActiveSwarm(null);
      return;
    }
    try {
      const res = await fetch(`/api/aletheia/swarms?id=${encodeURIComponent(id)}`, { cache: 'no-store' });
      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; swarm?: SwarmRecord; error?: string }
        | SwarmRecord
        | null;
      const detail =
        data && 'swarm' in data && data.swarm
          ? data.swarm
          : data && 'id' in data && typeof data.id === 'string'
            ? (data as SwarmRecord)
            : null;
      if (detail) {
        setActiveSwarm(detail);
        setError(null);
      }
    } catch {
      // Keep last known detail if transient network issue
    }
  }, []);

  useEffect(() => {
    void fetchSwarmList();
    const onUpdated = () => {
      void fetchSwarmList();
      if (selectedId) void fetchSwarmDetail(selectedId);
    };
    window.addEventListener('aletheia:thread-updated', onUpdated);
    const timer = window.setInterval(() => {
      void fetchSwarmList();
      if (selectedId) void fetchSwarmDetail(selectedId);
    }, 5000);
    return () => {
      window.removeEventListener('aletheia:thread-updated', onUpdated);
      window.clearInterval(timer);
    };
  }, [fetchSwarmDetail, fetchSwarmList, selectedId]);

  useEffect(() => {
    if (selectedId) void fetchSwarmDetail(selectedId);
  }, [fetchSwarmDetail, selectedId]);

  const swarm = useMemo(
    () => activeSwarm ?? swarms.find((s) => s.id === selectedId) ?? null,
    [activeSwarm, selectedId, swarms],
  );

  const board = useMemo(() => (Array.isArray(swarm?.board) ? swarm.board : []), [swarm]);
  const members = useMemo(() => (Array.isArray(swarm?.members) ? swarm.members : []), [swarm]);
  const plan = swarm?.plan;

  useEffect(() => {
    if (board.length > 0) {
      setScrubSeq((prev) => (prev > 0 && prev <= board[board.length - 1]!.seq ? prev : board[board.length - 1]!.seq));
    } else {
      setScrubSeq(0);
    }
  }, [board]);

  const handleCreateSwarm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim() || creating) return;
    sfx('click', 0.4);
    setCreating(true);
    setError(null);
    try {
      const res = await fetch('/api/aletheia/swarms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create',
          title: newTitle.trim(),
          goal: {
            title: newGoalTitle.trim() || newTitle.trim(),
            line: newGoalLine.trim() || 'Coordinated multi-agent execution',
          },
        }),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; swarm?: SwarmRecord; error?: string } | null;
      if (!res.ok || data?.ok === false) {
        setError(data?.error || `Create failed (${res.status})`);
        return;
      }
      setNewTitle('');
      setNewGoalTitle('');
      setNewGoalLine('');
      setShowNewSwarm(false);
      await fetchSwarmList();
      if (data?.swarm?.id) {
        setSelectedId(data.swarm.id);
        setActiveSwarm(data.swarm);
      }
    } finally {
      setCreating(false);
    }
  };

  const handlePostMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!swarm || !postText.trim() || posting) return;
    sfx('click', 0.4);
    setPosting(true);
    setError(null);
    try {
      const res = await fetch('/api/aletheia/swarms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'post',
          swarmId: swarm.id,
          from: 'coordinator',
          text: postText.trim(),
        }),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!res.ok || data?.ok === false) {
        setError(data?.error || `Post failed (${res.status})`);
        return;
      }
      setPostText('');
      await fetchSwarmDetail(swarm.id);
    } finally {
      setPosting(false);
    }
  };

  const handleAddWorker = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!swarm || !workerName.trim() || !workerBrief.trim() || addingWorker) return;
    sfx('click', 0.4);
    setAddingWorker(true);
    setError(null);
    try {
      const res = await fetch('/api/aletheia/swarms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'add',
          swarmId: swarm.id,
          name: workerName.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-'),
          role: workerRole.trim() || 'worker',
          model: workerModel.trim() || 'qwen/qwen4-max',
          brief: workerBrief.trim(),
        }),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!res.ok || data?.ok === false) {
        setError(data?.error || `Add worker failed (${res.status})`);
        return;
      }
      setWorkerName('');
      setWorkerBrief('');
      setShowAddWorker(false);
      await fetchSwarmDetail(swarm.id);
    } finally {
      setAddingWorker(false);
    }
  };

  const handleKillMember = async (name: string) => {
    if (!swarm) return;
    sfx('denied', 0.4);
    try {
      await fetch('/api/aletheia/swarms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'kill', swarmId: swarm.id, name }),
      });
      await fetchSwarmDetail(swarm.id);
    } catch {
      // Ignore transient error
    }
  };

  // Derived Overview data
  const taskEntries = useMemo(
    () => (plan?.tasks && typeof plan.tasks === 'object' ? Object.entries(plan.tasks) : []),
    [plan],
  );
  const doneTaskCount = useMemo(
    () => taskEntries.filter(([, status]) => isTaskDone(status)).length,
    [taskEntries],
  );
  const threads = useMemo(() => (Array.isArray(plan?.threads) ? plan.threads : []), [plan]);

  // Derived Board data
  const filteredBoard = useMemo(() => {
    const q = boardSearch.trim().toLowerCase();
    if (!q) return board;
    return board.filter((p) => {
      const mentions = normalizeSwarmMentions(p.mentions);
      return (
        `#${p.seq}`.includes(q) ||
        String(p.from ?? '').toLowerCase().includes(q) ||
        String(p.text ?? '').toLowerCase().includes(q) ||
        mentions.some((m) => m.toLowerCase().includes(q))
      );
    });
  }, [board, boardSearch]);

  // Derived Members data
  const coordinatorMember = useMemo(
    () => members.find((m) => m.name === 'coordinator'),
    [members],
  );
  const workerMembers = useMemo(
    () => members.filter((m) => m.name !== 'coordinator'),
    [members],
  );
  const workingMembers = useMemo(
    () => workerMembers.filter((m) => m.status === 'working'),
    [workerMembers],
  );
  const standingByMembers = useMemo(
    () => workerMembers.filter((m) => m.status === 'waiting'),
    [workerMembers],
  );
  const doneMembers = useMemo(
    () => workerMembers.filter((m) => m.status === 'done' || m.status === 'blocked' || m.status === 'killed'),
    [workerMembers],
  );

  // Derived Mentions Graph data
  const mentionGraph = useMemo(() => {
    const edgeCounts = new Map<string, { from: string; to: string; count: number }>();
    const nodeNames = new Set<string>(['coordinator']);
    for (const m of members) {
      if (m?.name) nodeNames.add(m.name);
    }
    for (const post of board) {
      const fromName = String(post.from ?? 'unknown');
      nodeNames.add(fromName);
      for (const target of normalizeSwarmMentions(post.mentions)) {
        if (target === 'all') continue;
        nodeNames.add(target);
        const key = `${fromName}->${target}`;
        const existing = edgeCounts.get(key);
        if (existing) existing.count += 1;
        else edgeCounts.set(key, { from: fromName, to: target, count: 1 });
      }
    }
    const nodes = Array.from(nodeNames);
    const edges = Array.from(edgeCounts.values());
    return { nodes, edges };
  }, [board, members]);

  const scrubbedPost = useMemo(
    () => board.find((p) => p.seq === scrubSeq) ?? board[board.length - 1] ?? null,
    [board, scrubSeq],
  );

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-white/10 bg-black/35 p-3 text-[12px] text-[var(--jv-ink)]">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="jv-readout">ANTIGRAVITY SWARM</span>
          <select
            value={selectedId}
            onChange={(e) => {
              sfx('select', 0.35);
              setSelectedId(e.target.value);
            }}
            aria-label="Select active swarm"
            className="cursor-pointer rounded-md border border-white/15 bg-black/60 px-2 py-1 font-mono text-[11px] text-[var(--jv-ink)] outline-none"
          >
            {swarms.length === 0 ? (
              <option value="">No swarms yet</option>
            ) : (
              swarms.map((s) => (
                <option key={s.id} value={s.id} style={{ background: '#071018', color: '#e2e8f0' }}>
                  {s.title} ({s.status})
                </option>
              ))
            )}
          </select>

          {swarm && (
            <>
              <span className="font-mono text-[11px] font-semibold text-[var(--jv-ink)]">{swarm.title}</span>
              <span
                className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px]"
                style={
                  swarm.status === 'live'
                    ? {
                        borderColor: 'rgba(52, 211, 153, 0.45)',
                        background: 'rgba(52, 211, 153, 0.12)',
                        color: '#34d399',
                      }
                    : swarm.status === 'done'
                      ? {
                          borderColor: 'rgba(var(--accent-rgb), 0.4)',
                          background: 'rgba(var(--accent-rgb), 0.12)',
                          color: 'rgb(var(--accent-rgb))',
                        }
                      : {
                          borderColor: 'rgba(255, 255, 255, 0.18)',
                          background: 'rgba(255, 255, 255, 0.05)',
                          color: 'var(--jv-faint)',
                        }
                }
              >
                {swarm.status === 'live' ? '• Live' : swarm.status === 'done' ? 'Done' : 'Stopped'}
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            className="jv-btn sm"
            onClick={() => {
              sfx('select', 0.35);
              setShowNewSwarm((v) => !v);
            }}
          >
            {showNewSwarm ? 'Cancel' : '+ New Swarm'}
          </button>
          <button
            type="button"
            className="jv-btn sm"
            onClick={() => {
              sfx('click_sfx', 0.35);
              void fetchSwarmList();
              if (selectedId) void fetchSwarmDetail(selectedId);
            }}
          >
            Sync
          </button>
        </div>
      </div>

      {/* Inline + New Swarm Creator */}
      {showNewSwarm && (
        <form
          onSubmit={(e) => void handleCreateSwarm(e)}
          className="grid gap-2 rounded-lg border border-white/15 bg-white/[0.03] p-2.5 md:grid-cols-4"
        >
          <input
            type="text"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            placeholder="Swarm title..."
            className="rounded border border-white/15 bg-black/50 px-2.5 py-1 font-mono text-[11px] text-[var(--jv-ink)] outline-none"
            required
          />
          <input
            type="text"
            value={newGoalTitle}
            onChange={(e) => setNewGoalTitle(e.target.value)}
            placeholder="Goal title (optional)"
            className="rounded border border-white/15 bg-black/50 px-2.5 py-1 font-mono text-[11px] text-[var(--jv-ink)] outline-none"
          />
          <input
            type="text"
            value={newGoalLine}
            onChange={(e) => setNewGoalLine(e.target.value)}
            placeholder="Goal summary line..."
            className="rounded border border-white/15 bg-black/50 px-2.5 py-1 font-mono text-[11px] text-[var(--jv-ink)] outline-none"
          />
          <button type="submit" disabled={creating || !newTitle.trim()} className="jv-btn primary sm">
            {creating ? 'Creating...' : 'Launch Swarm'}
          </button>
        </form>
      )}

      {error && (
        <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-1.5 font-mono text-[11px] text-rose-300">
          {error}
        </div>
      )}

      {/* 4-Tab Bar */}
      <div className="flex flex-wrap items-center gap-1 border-b border-white/10 pb-2">
        {(
          [
            { id: 'overview', label: 'Overview' },
            { id: 'board', label: `Board (${board.length})` },
            { id: 'members', label: `Members (${members.length})` },
            { id: 'graph', label: 'Graph' },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              sfx('select', 0.35);
              setTab(item.id);
            }}
            className="cursor-pointer rounded-md border px-3 py-1 font-mono text-[11px] transition-colors"
            style={
              tab === item.id
                ? {
                    borderColor: 'rgba(var(--accent-rgb), 0.55)',
                    background: 'rgba(var(--accent-rgb), 0.2)',
                    color: 'var(--jv-ink)',
                  }
                : {
                    borderColor: 'rgba(255,255,255,0.1)',
                    background: 'rgba(255,255,255,0.02)',
                    color: 'var(--jv-faint)',
                  }
            }
          >
            {item.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="py-8 text-center font-mono text-[11px] text-[var(--jv-faint)]">Loading swarms...</div>
      ) : !swarm ? (
        <div className="py-8 text-center font-mono text-[11px] text-[var(--jv-faint)]">
          No active swarm selected. Click <span className="text-[var(--jv-ink)]">+ New Swarm</span> to start one.
        </div>
      ) : (
        <>
          {/* TAB 1: OVERVIEW */}
          {tab === 'overview' && (
            <div className="flex flex-col gap-3">
              {/* GOAL Card */}
              <div
                className="rounded-xl border px-3.5 py-2.5"
                style={{
                  borderColor: 'rgba(var(--accent-rgb), 0.3)',
                  background: 'rgba(var(--accent-rgb), 0.06)',
                }}
              >
                <div className="font-mono text-[10px] uppercase tracking-[0.16em]" style={{ color: 'rgb(var(--accent-rgb))' }}>
                  GOAL
                </div>
                <div className="mt-1 text-[13.5px] font-semibold text-[var(--jv-ink)]">
                  {plan?.goal?.title || swarm.title}
                </div>
                {plan?.goal?.line && (
                  <p className="mt-0.5 text-[11.5px] text-[var(--jv-mist)]">{plan.goal.line}</p>
                )}
              </div>

              {/* X of Y tasks done collapsible checklist */}
              <div className="rounded-xl border border-white/10 bg-white/[0.02] px-3.5 py-2.5">
                <button
                  type="button"
                  onClick={() => setChecklistOpen((v) => !v)}
                  className="flex w-full cursor-pointer items-center justify-between text-left font-mono text-[11px]"
                >
                  <span className="font-semibold text-[var(--jv-ink)]">
                    {doneTaskCount} of {taskEntries.length} tasks done
                  </span>
                  <span className="text-[var(--jv-faint)]">{checklistOpen ? '▼' : '▲'}</span>
                </button>
                {checklistOpen && (
                  <div className="mt-2 space-y-1.5 border-t border-white/10 pt-2">
                    {taskEntries.length === 0 ? (
                      <p className="font-mono text-[10.5px] text-[var(--jv-faint)]">No tasks registered in plan yet.</p>
                    ) : (
                      taskEntries.map(([taskKey, status]) => {
                        const tone = taskTone(status);
                        const matchingWorkers = workerMembers.filter(
                          (m) =>
                            m.name.toLowerCase().includes(taskKey.toLowerCase()) ||
                            taskKey.toLowerCase().includes(m.name.toLowerCase()) ||
                            m.brief.toLowerCase().includes(taskKey.toLowerCase()),
                        );
                        return (
                          <div
                            key={taskKey}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-black/30 px-2.5 py-1.5"
                          >
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-[11px]" style={{ color: tone.color }}>
                                {tone.symbol}
                              </span>
                              <span className="text-[11.5px] text-[var(--jv-ink)]">{taskKey}</span>
                            </div>
                            <div className="flex flex-wrap items-center gap-1">
                              {matchingWorkers.map((w) => (
                                <span
                                  key={w.name}
                                  className="rounded-full border border-white/15 bg-white/[0.05] px-2 py-0.5 font-mono text-[9.5px] text-[var(--jv-mist)]"
                                >
                                  @{w.name}
                                </span>
                              ))}
                              <span className="font-mono text-[9.5px] uppercase" style={{ color: tone.color }}>
                                {status}
                              </span>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>

              {/* Grouped Threads Cards */}
              <div className="space-y-2">
                <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--jv-faint)]">
                  Threads ({threads.length})
                </div>
                {threads.length === 0 ? (
                  <p className="font-mono text-[10.5px] text-[var(--jv-faint)]">No grouped threads defined yet.</p>
                ) : (
                  <div className="grid gap-2 md:grid-cols-2">
                    {threads.map((th) => {
                      const { done, total, memberNames } = computeThreadProgress(th, plan, members);
                      const pct = total > 0 ? Math.round((done / total) * 100) : 0;
                      return (
                        <div key={th.id} className="rounded-xl border border-white/10 bg-white/[0.025] p-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-[var(--jv-ink)]">{th.title || th.id}</span>
                            <span className="font-mono text-[10.5px] text-emerald-400">
                              {done}/{total}
                            </span>
                          </div>
                          {th.goal && <p className="mt-0.5 text-[11px] text-[var(--jv-faint)]">{th.goal}</p>}
                          {memberNames.length > 0 && (
                            <div className="mt-1.5 flex flex-wrap gap-1">
                              {memberNames.map((name) => (
                                <span
                                  key={name}
                                  className="rounded-full border border-white/15 bg-white/[0.05] px-2 py-0.5 font-mono text-[9.5px] text-[var(--jv-mist)]"
                                >
                                  @{name}
                                </span>
                              ))}
                            </div>
                          )}
                          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                            <div
                              className="h-full rounded-full bg-emerald-400 transition-all duration-300"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 2: BOARD */}
          {tab === 'board' && (
            <div className="flex flex-col gap-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <input
                  type="text"
                  value={boardSearch}
                  onChange={(e) => setBoardSearch(e.target.value)}
                  placeholder="Search #seq, @agent, or message..."
                  className="min-w-[200px] flex-1 rounded-md border border-white/15 bg-black/50 px-2.5 py-1 font-mono text-[11px] text-[var(--jv-ink)] outline-none"
                />
                <button
                  type="button"
                  className="jv-btn sm"
                  onClick={() => boardEndRef.current?.scrollIntoView({ behavior: 'smooth' })}
                >
                  ↓ Latest
                </button>
              </div>

              <div className="jv-scroll max-h-[340px] space-y-2 overflow-y-auto pr-1">
                {filteredBoard.length === 0 ? (
                  <p className="py-6 text-center font-mono text-[11px] text-[var(--jv-faint)]">No board posts match.</p>
                ) : (
                  filteredBoard.map((post) => {
                    const mentions = normalizeSwarmMentions(post.mentions);
                    return (
                      <div
                        key={post.seq}
                        className="rounded-lg border border-white/10 bg-white/[0.025] px-3 py-2 font-mono text-[11px]"
                      >
                        <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-[var(--jv-faint)]">
                              #{post.seq}
                            </span>
                            <span className="font-semibold" style={{ color: 'rgb(var(--accent-rgb))' }}>
                              @{post.from ?? 'unknown'}
                            </span>
                            {mentions.length > 0 && (
                              <>
                                <span className="text-[var(--jv-faint)]">→</span>
                                <span className="text-emerald-300">
                                  {mentions.map((m) => `@${m}`).join(' ')}
                                </span>
                              </>
                            )}
                          </div>
                          <span className="text-[10px] text-[var(--jv-faint)]">{formatStamp(post.timestamp)}</span>
                        </div>
                        <p className="whitespace-pre-wrap break-words font-sans text-[12px] leading-relaxed text-[var(--jv-ink)]">
                          {post.text ?? ''}
                        </p>
                      </div>
                    );
                  })
                )}
                <div ref={boardEndRef} />
              </div>

              {/* Inline @mention Composer */}
              <form onSubmit={(e) => void handlePostMessage(e)} className="flex flex-col gap-1.5 border-t border-white/10 pt-2">
                <div className="flex flex-wrap items-center gap-1">
                  {['all', 'coordinator', ...workerMembers.map((m) => m.name)].map((target) => (
                    <button
                      key={target}
                      type="button"
                      onClick={() => setPostText((prev) => `${prev ? `${prev} ` : ''}@${target} `)}
                      className="cursor-pointer rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10px] text-[var(--jv-mist)] hover:border-white/25"
                    >
                      @{target}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={postText}
                    onChange={(e) => setPostText(e.target.value)}
                    placeholder="Post to board with @mention..."
                    className="flex-1 rounded-md border border-white/15 bg-black/50 px-2.5 py-1.5 font-mono text-[11px] text-[var(--jv-ink)] outline-none"
                  />
                  <button type="submit" disabled={posting || !postText.trim()} className="jv-btn primary sm">
                    {posting ? 'Posting...' : 'Post'}
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* TAB 3: MEMBERS */}
          {tab === 'members' && (
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <span className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--jv-faint)]">
                  Swarm Roster
                </span>
                <button
                  type="button"
                  className="jv-btn sm"
                  onClick={() => setShowAddWorker((v) => !v)}
                >
                  {showAddWorker ? 'Cancel' : '+ Add Worker'}
                </button>
              </div>

              {showAddWorker && (
                <form
                  onSubmit={(e) => void handleAddWorker(e)}
                  className="grid gap-2 rounded-lg border border-white/15 bg-white/[0.03] p-2.5 md:grid-cols-4"
                >
                  <input
                    type="text"
                    value={workerName}
                    onChange={(e) => setWorkerName(e.target.value)}
                    placeholder="worker-name"
                    className="rounded border border-white/15 bg-black/50 px-2 py-1 font-mono text-[11px] text-[var(--jv-ink)] outline-none"
                    required
                  />
                  <input
                    type="text"
                    value={workerRole}
                    onChange={(e) => setWorkerRole(e.target.value)}
                    placeholder="role (e.g. researcher)"
                    className="rounded border border-white/15 bg-black/50 px-2 py-1 font-mono text-[11px] text-[var(--jv-ink)] outline-none"
                  />
                  <input
                    type="text"
                    value={workerModel}
                    onChange={(e) => setWorkerModel(e.target.value)}
                    placeholder="qwen/qwen4-max"
                    className="rounded border border-white/15 bg-black/50 px-2 py-1 font-mono text-[11px] text-[var(--jv-ink)] outline-none"
                  />
                  <input
                    type="text"
                    value={workerBrief}
                    onChange={(e) => setWorkerBrief(e.target.value)}
                    placeholder="Assignment brief..."
                    className="rounded border border-white/15 bg-black/50 px-2 py-1 font-mono text-[11px] text-[var(--jv-ink)] outline-none md:col-span-3"
                    required
                  />
                  <button type="submit" disabled={addingWorker} className="jv-btn primary sm">
                    {addingWorker ? 'Adding...' : 'Spawn Worker'}
                  </button>
                </form>
              )}

              {/* Coordinator Card */}
              <div
                className="rounded-xl border px-3 py-2.5"
                style={{
                  borderColor: 'rgba(var(--accent-rgb), 0.35)',
                  background: 'rgba(var(--accent-rgb), 0.08)',
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[11.5px] font-semibold" style={{ color: 'rgb(var(--accent-rgb))' }}>
                      @coordinator
                    </span>
                    <span className="rounded border border-white/15 px-1.5 py-0.5 font-mono text-[9.5px] text-[var(--jv-mist)]">
                      {coordinatorMember?.role || 'orchestrator'}
                    </span>
                  </div>
                  <span className="font-mono text-[10px] text-[var(--jv-faint)]">
                    {coordinatorMember?.model || 'spine-coordinator'}
                    {coordinatorMember?.lastPostSeq ? ` · #${coordinatorMember.lastPostSeq}` : ''}
                  </span>
                </div>
                {coordinatorMember?.lastPostSummary && (
                  <p className="mt-1 truncate text-[11px] text-[var(--jv-mist)]">{coordinatorMember.lastPostSummary}</p>
                )}
              </div>

              {(
                [
                  { label: 'WORKING', rows: workingMembers },
                  { label: 'STANDING BY', rows: standingByMembers },
                  { label: 'DONE', rows: doneMembers },
                ] as const
              ).map((group) => (
                <div key={group.label} className="space-y-1.5">
                  <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--jv-faint)]">
                    {group.label} ({group.rows.length})
                  </div>
                  {group.rows.length === 0 ? (
                    <p className="font-mono text-[10.5px] text-[var(--jv-faint)]">None</p>
                  ) : (
                    group.rows.map((m) => (
                      <div
                        key={m.name}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/10 bg-white/[0.02] px-3 py-2"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-[11px] font-semibold text-[var(--jv-ink)]">@{m.name}</span>
                            <span className="rounded border border-white/10 px-1.5 py-0.5 font-mono text-[9.5px] text-[var(--jv-mist)]">
                              {m.role}
                            </span>
                            <span className="font-mono text-[9.5px]" style={{ color: memberStatusColor(m.status) }}>
                              {m.status}
                            </span>
                          </div>
                          <div className="mt-0.5 truncate font-mono text-[10px] text-[var(--jv-faint)]">
                            {m.model} {m.lastPostSeq ? `· #${m.lastPostSeq}` : ''}{' '}
                            {m.lastPostSummary ? `· ${m.lastPostSummary}` : m.brief ? `· ${m.brief}` : ''}
                          </div>
                        </div>
                        {m.status !== 'killed' && m.status !== 'done' && (
                          <button
                            type="button"
                            className="jv-btn sm"
                            onClick={() => void handleKillMember(m.name)}
                          >
                            Kill
                          </button>
                        )}
                      </div>
                    ))
                  )}
                </div>
              ))}
            </div>
          )}

          {/* TAB 4: GRAPH */}
          {tab === 'graph' && (
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <div className="inline-flex rounded-md border border-white/15 bg-black/50 p-0.5">
                  {(['hive', 'mentions'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => {
                        sfx('select', 0.35);
                        setGraphMode(mode);
                      }}
                      className="cursor-pointer rounded px-2.5 py-0.5 font-mono text-[10.5px] capitalize"
                      style={
                        graphMode === mode
                          ? { background: 'rgba(var(--accent-rgb), 0.25)', color: 'var(--jv-ink)' }
                          : { color: 'var(--jv-faint)' }
                      }
                    >
                      {mode}
                    </button>
                  ))}
                </div>
                <span className="font-mono text-[10px] text-[var(--jv-faint)]">
                  {graphMode === 'hive' ? `${threads.length} thread clusters` : `${mentionGraph.edges.length} mention edges`}
                </span>
              </div>

              {graphMode === 'hive' ? (
                <div className="overflow-x-auto rounded-xl border border-white/10 bg-black/40 p-2">
                  <svg viewBox="0 0 640 300" className="h-[260px] w-full">
                    {/* Central Coordinator Hex */}
                    <g>
                      <polygon
                        points={hexPoints(320, 150, 38)}
                        fill="rgba(56, 189, 248, 0.16)"
                        stroke="rgb(var(--accent-rgb))"
                        strokeWidth="2"
                      />
                      <text x="320" y="154" textAnchor="middle" fill="#e2e8f0" fontSize="11" fontFamily="monospace">
                        @coordinator
                      </text>
                    </g>

                    {/* Thread / Worker Hex Clusters */}
                    {(threads.length > 0
                      ? threads.map((t) => {
                          const prog = computeThreadProgress(t, plan, members);
                          return {
                            id: t.id,
                            label: String(t.title || t.id || 'Thread'),
                            sub: `${prog.done}/${prog.total} ${prog.unit}`,
                          };
                        })
                      : workerMembers.map((w) => ({
                          id: w.name,
                          label: `@${w.name ?? 'worker'}`,
                          sub: String(w.status ?? 'waiting'),
                        }))
                    ).map((node, idx, arr) => {
                      const angle = (2 * Math.PI * idx) / Math.max(arr.length, 1) - Math.PI / 2;
                      const cx = 320 + 175 * Math.cos(angle);
                      const cy = 150 + 95 * Math.sin(angle);
                      return (
                        <g key={node.id}>
                          <line
                            x1="320"
                            y1="150"
                            x2={cx}
                            y2={cy}
                            stroke="rgba(148, 163, 184, 0.35)"
                            strokeDasharray="4 4"
                            strokeWidth="1.5"
                          />
                          <polygon
                            points={hexPoints(cx, cy, 32)}
                            fill="rgba(16, 185, 129, 0.12)"
                            stroke="#34d399"
                            strokeWidth="1.5"
                          />
                          <text x={cx} y={cy - 2} textAnchor="middle" fill="#e2e8f0" fontSize="10" fontFamily="monospace">
                            {String(node.label ?? '').slice(0, 14)}
                          </text>
                          <text x={cx} y={cy + 11} textAnchor="middle" fill="#94a3b8" fontSize="8.5" fontFamily="monospace">
                            {node.sub}
                          </text>
                        </g>
                      );
                    })}
                  </svg>
                </div>
              ) : (
                <div className="flex flex-col gap-2.5">
                  <div className="overflow-x-auto rounded-xl border border-white/10 bg-black/40 p-2">
                    <svg viewBox="0 0 640 280" className="h-[240px] w-full">
                      <defs>
                        <marker id="mention-arrow" markerWidth="8" markerHeight="8" refX="7" refY="3" orient="auto">
                          <path d="M0,0 L0,6 L7,3 z" fill="#34d399" />
                        </marker>
                      </defs>
                      {(() => {
                        const pos = new Map<string, { x: number; y: number }>();
                        mentionGraph.nodes.forEach((n, i) => {
                          const angle = (2 * Math.PI * i) / Math.max(mentionGraph.nodes.length, 1) - Math.PI / 2;
                          pos.set(n, { x: 320 + 185 * Math.cos(angle), y: 140 + 95 * Math.sin(angle) });
                        });
                        return (
                          <>
                            {mentionGraph.edges.map((edge) => {
                              const a = pos.get(edge.from);
                              const b = pos.get(edge.to);
                              if (!a || !b) return null;
                              const mx = (a.x + b.x) / 2;
                              const my = (a.y + b.y) / 2;
                              return (
                                <g key={`${edge.from}->${edge.to}`}>
                                  <line
                                    x1={a.x}
                                    y1={a.y}
                                    x2={b.x}
                                    y2={b.y}
                                    stroke="rgba(52, 211, 153, 0.55)"
                                    strokeWidth="1.5"
                                    markerEnd="url(#mention-arrow)"
                                  />
                                  <circle cx={mx} cy={my} r="9" fill="#071018" stroke="rgba(52,211,153,0.6)" />
                                  <text x={mx} y={my + 3} textAnchor="middle" fill="#34d399" fontSize="9" fontFamily="monospace">
                                    {edge.count}
                                  </text>
                                </g>
                              );
                            })}
                            {mentionGraph.nodes.map((n) => {
                              const p = pos.get(n)!;
                              return (
                                <g key={n}>
                                  <circle
                                    cx={p.x}
                                    cy={p.y}
                                    r="22"
                                    fill={n === 'coordinator' ? 'rgba(56,189,248,0.22)' : 'rgba(15,23,42,0.9)'}
                                    stroke={n === 'coordinator' ? 'rgb(var(--accent-rgb))' : 'rgba(255,255,255,0.35)'}
                                    strokeWidth="1.5"
                                  />
                                  <text x={p.x} y={p.y + 3} textAnchor="middle" fill="#e2e8f0" fontSize="9.5" fontFamily="monospace">
                                    @{String(n ?? '').slice(0, 10)}
                                  </text>
                                </g>
                              );
                            })}
                          </>
                        );
                      })()}
                    </svg>
                  </div>

                  {/* Timeline Scrubber #1..#N */}
                  {board.length > 0 && (
                    <div className="rounded-xl border border-white/10 bg-white/[0.025] p-2.5">
                      <div className="mb-1.5 flex items-center justify-between font-mono text-[10.5px]">
                        <span className="text-[var(--jv-faint)]">Timeline Scrubber</span>
                        <span style={{ color: 'rgb(var(--accent-rgb))' }}>
                          #{scrubbedPost?.seq ?? 1} / #{board[board.length - 1]!.seq}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={board[0]!.seq}
                        max={board[board.length - 1]!.seq}
                        value={scrubbedPost?.seq ?? board[0]!.seq}
                        onChange={(e) => setScrubSeq(Number(e.target.value))}
                        className="w-full cursor-pointer accent-emerald-400"
                      />
                      {scrubbedPost && (() => {
                        const scrubbedMentions = normalizeSwarmMentions(scrubbedPost.mentions);
                        return (
                          <div className="mt-2 rounded-lg border border-white/10 bg-black/40 px-2.5 py-2 font-mono text-[11px]">
                            <div className="mb-1 flex items-center justify-between text-[10px]">
                              <span style={{ color: 'rgb(var(--accent-rgb))' }}>
                                #{scrubbedPost.seq} @{scrubbedPost.from ?? 'unknown'}
                                {scrubbedMentions.length > 0
                                  ? ` → ${scrubbedMentions.map((m) => `@${m}`).join(' ')}`
                                  : ''}
                              </span>
                              <span className="text-[var(--jv-faint)]">{formatStamp(scrubbedPost.timestamp)}</span>
                            </div>
                            <p className="whitespace-pre-wrap font-sans text-[11.5px] text-[var(--jv-ink)]">
                              {scrubbedPost.text ?? ''}
                            </p>
                          </div>
                        );
                      })()}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
