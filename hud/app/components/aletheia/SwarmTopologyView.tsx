'use client';

/**
 * Connected Multi-Agent Swarm Topology & Comms Visualizer in Jarvis Aletheia HUD style.
 * Visual architecture combines animated dotted SVG energy beams + directional data packets
 * (MagicUI / React Bits style), radial Spend & plan.md Gate rings, Advisor checkpoints,
 * SVG-directed Stage 1 -> Stage 2 -> Stage 3 -> Shared plan.md Ledger flow,
 * active Tools & Hard Gates rail, and a single-line live receipt log.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { sfx } from '../../lib/sfx';
import { PlanMarkdownRenderer } from './PlanMarkdownRenderer';
import { AntigravitySwarmPanel } from './AntigravitySwarmPanel';

export interface TopologySpecialist {
  id: string;
  mode: string;
  role?: string;
  origin?: 'core' | 'dynamic';
  modelTier?: string;
  model_tier?: string;
  resolvedModel?: string;
  skills?: string[];
  system_prompt_ref?: string;
  filesystem_access?: 'read_only' | 'scoped_write';
  allowed_tools?: string[];
  denied_tools?: string[];
  read_roots?: string[];
  write_roots?: string[];
  verification_rubric?: string[];
  policySection?: string | null;
  compiledSystemPrompt?: string;
  enabled?: boolean;
}

export interface TopologyTask {
  id: string;
  title: string;
  status: string;
  podId?: string;
  stageId?: string;
  stageOrder?: number;
  teamId?: string;
  labels?: string[];
  model?: string;
  updatedAt?: number;
  run?: { status?: string; endedAt?: number; startedAt?: number };
}

export interface TeamCommEvent {
  id: string;
  ts: number;
  podId?: string;
  taskId?: string;
  fromAgent: string;
  toAgent: string;
  kind: 'dispatch' | 'handoff' | 'tool_start' | 'tool_end' | 'compile' | 'verdict' | 'error';
  toolName?: string;
  summary: string;
  detail?: string;
}

export interface TopologyNotification {
  id: string;
  ts: number;
  kind: string;
  severity?: string;
  title: string;
  body?: string;
  agent?: string;
}

export interface TopologyTelemetry {
  spendUsd?: number;
  dailySpendUsd?: number;
  tokensIn?: number;
  tokensOut?: number;
  turns?: number;
  errors?: number;
}

export interface TopologyBudget {
  dailySpentUsd?: number;
  dailyCapUsd?: number;
  capReached?: boolean;
  securityLevel?: string;
}

export interface TopologyPodPlanSummary {
  podId: string;
  path: string;
  title: string;
  updatedAt: number;
  gates: { total: number; checked: number };
}

export interface TopologyStatus {
  talkModel?: string;
  deepModel?: string;
  valueModel?: string;
  workerModel?: string;
  grokProhibited?: boolean;
  claudeProhibited?: boolean;
}

interface PlanDetail {
  podId: string;
  path?: string;
  content?: string;
  gates?: { total: number; checked: number; items: Array<{ text: string; checked: boolean }> };
  error?: string;
}

interface PodContextJevVerdict {
  value: string;
  confidence: number;
  band: string;
  reason: string;
  model: string;
}

type PodDecisionEntry = string | { decision: string; why: string };

interface PodContextPacket {
  id: string;
  ts: number;
  podId: string;
  stageOrder: number;
  stageId: string;
  fromSpecialist: string;
  toSpecialist: string;
  kind: 'brief' | 'handoff' | 'jev_gate' | 'verdict' | 'watchdog' | 'permission';
  status: 'ok' | 'warn' | 'blocked';
  summary: string;
  filesChanged: string[];
  ownedPaths: string[];
  decisionsMade: PodDecisionEntry[];
  openRisks: string[];
  nextInstructions: string;
  jevVerdict?: PodContextJevVerdict;
}

interface SwarmTopologyViewProps {
  mode: string;
  tasks: TopologyTask[];
  specialists: TopologySpecialist[];
  notifications: TopologyNotification[];
  commsFeed?: TeamCommEvent[];
  telemetry?: TopologyTelemetry | null;
  budget?: TopologyBudget | null;
  status?: TopologyStatus | null;
  podPlans?: TopologyPodPlanSummary[];
  compact?: boolean;
  busyAction?: string | null;
  onAction?: (actionKey: string, payload: Record<string, unknown>) => void;
  onRefresh?: () => void;
}

function agoShort(ts: number): string {
  const sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.round(sec / 60);
  if (m < 60) return `${m}m`;
  return `${Math.round(m / 60)}h`;
}

function RadialGauge({ pct, label, color }: { pct: number; label: string; color: string }) {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  const r = 13;
  const c = 2 * Math.PI * r;
  const dash = (clamped / 100) * c;
  return (
    <div className="flex items-center gap-1.5">
      <svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true">
        <circle cx="16" cy="16" r={r} fill="none" stroke="rgba(255,255,255,0.1)" strokeWidth="3" />
        <circle
          cx="16"
          cy="16"
          r={r}
          fill="none"
          stroke={color}
          strokeWidth="3"
          strokeDasharray={`${dash.toFixed(1)} ${c.toFixed(1)}`}
          strokeLinecap="round"
          transform="rotate(-90 16 16)"
        />
        <text x="16" y="19" textAnchor="middle" fill="currentColor" fontSize="8" fontFamily="monospace">
          {clamped}%
        </text>
      </svg>
      <span className="font-mono text-[9px] text-[var(--jv-faint)]">{label}</span>
    </div>
  );
}

export function SwarmTopologyView({
  mode,
  tasks,
  specialists,
  notifications,
  commsFeed = [],
  telemetry,
  budget,
  status,
  podPlans = [],
  compact = false,
  busyAction = null,
  onAction,
  onRefresh,
}: SwarmTopologyViewProps) {
  const [viewTab, setViewTab] = useState<'swarm' | 'topology'>('swarm');
  const [selectedPodId, setSelectedPodId] = useState<string | null>(null);
  const [selectedStageId, setSelectedStageId] = useState<string | null>(null);
  const [selectedSpecialistId, setSelectedSpecialistId] = useState<string | null>(null);
  const [planDetail, setPlanDetail] = useState<PlanDetail | null>(null);
  const [planLoading, setPlanLoading] = useState(false);
  const [channelPackets, setChannelPackets] = useState<PodContextPacket[]>([]);
  const [channelLoading, setChannelLoading] = useState(false);
  const [commFilter, setCommFilter] = useState<'context' | 'all' | 'handoffs' | 'tools'>('context');
  const [selectedPodFilter, setSelectedPodFilter] = useState<string>('all');

  const scopedTasks = useMemo(() => {
    const byMode = mode === 'all'
      ? tasks
      : tasks.filter((t) => (t.labels ?? []).includes(mode) || (t.teamId || '').includes(mode));
    return [...byMode].sort((a, b) => {
      const aRun = a.status === 'in-progress' || a.status === 'running' || a.run?.status === 'running' ? 0 : 1;
      const bRun = b.status === 'in-progress' || b.status === 'running' || b.run?.status === 'running' ? 0 : 1;
      if (aRun !== bRun) return aRun - bRun;
      return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
    });
  }, [tasks, mode]);

  const podOptions = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const t of scopedTasks) {
      if (t.podId && !seen.has(t.podId)) {
        seen.add(t.podId);
        list.push(t.podId);
      }
    }
    for (const p of podPlans) {
      if (p.podId && !seen.has(p.podId)) {
        seen.add(p.podId);
        list.push(p.podId);
      }
    }
    return list.slice(0, 5);
  }, [scopedTasks, podPlans]);

  const podFilteredTasks = useMemo(() => {
    if (selectedPodFilter === 'all') return scopedTasks;
    return scopedTasks.filter((t) => t.podId === selectedPodFilter);
  }, [scopedTasks, selectedPodFilter]);

  const standaloneTasks = useMemo(
    () => scopedTasks.filter((t) => !t.podId && !t.stageId),
    [scopedTasks],
  );

  const activePodId = useMemo(() => {
    if (selectedPodFilter !== 'all') return selectedPodFilter;
    const runningPod = scopedTasks.find((t) => t.podId && (t.status === 'in-progress' || t.status === 'running' || t.run?.status === 'running'));
    if (runningPod?.podId) return runningPod.podId;
    const anyTaskPod = scopedTasks.find((t) => t.podId);
    if (anyTaskPod?.podId) return anyTaskPod.podId;
    return podPlans[0]?.podId ?? null;
  }, [scopedTasks, podPlans, selectedPodFilter]);

  const loadPlan = useCallback(async (podId: string) => {
    setSelectedPodId(podId);
    setPlanLoading(true);
    try {
      const res = await fetch(`/api/aletheia/pods/plan?podId=${encodeURIComponent(podId)}`, { cache: 'no-store' });
      const json = (await res.json()) as PlanDetail & { ok?: boolean };
      setPlanDetail({
        podId,
        path: json.path,
        content: json.content,
        gates: json.gates,
        error: json.ok === false ? json.error || 'plan.md not found' : undefined,
      });
    } catch {
      setPlanDetail({ podId, error: 'Unable to fetch plan.md from spine.' });
    } finally {
      setPlanLoading(false);
    }
  }, []);

  const loadChannel = useCallback(async (podId: string) => {
    setChannelLoading(true);
    try {
      const res = await fetch(`/api/aletheia/pods/channel?podId=${encodeURIComponent(podId)}`, { cache: 'no-store' });
      const json = (await res.json()) as { ok?: boolean; packets?: PodContextPacket[] };
      if (json.ok && Array.isArray(json.packets)) {
        setChannelPackets(json.packets);
      } else {
        setChannelPackets([]);
      }
    } catch {
      setChannelPackets([]);
    } finally {
      setChannelLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!compact && activePodId && selectedPodId === null && planDetail === null) {
      void loadPlan(activePodId);
    }
  }, [compact, activePodId, selectedPodId, planDetail, loadPlan]);

  const activePodTasks = useMemo(() => {
    if (!activePodId) return podFilteredTasks;
    const exact = scopedTasks.filter((t) => t.podId === activePodId);
    return exact.length > 0 ? exact : podFilteredTasks;
  }, [activePodId, scopedTasks, podFilteredTasks]);

  const podActivityKey = useMemo(
    () => activePodTasks.map((t) => `${t.id}:${t.status}:${t.updatedAt ?? 0}`).join('|'),
    [activePodTasks],
  );

  const podHasRunningTask = useMemo(
    () => activePodTasks.some((t) => t.status === 'in-progress' || t.status === 'running' || t.run?.status === 'running'),
    [activePodTasks],
  );

  useEffect(() => {
    if (activePodId) {
      void loadChannel(activePodId);
    } else {
      setChannelPackets([]);
    }
  }, [activePodId, podActivityKey, loadChannel]);

  useEffect(() => {
    if (!activePodId || commFilter !== 'context' || !podHasRunningTask) return;
    const timer = window.setInterval(() => {
      void loadChannel(activePodId);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [activePodId, commFilter, podHasRunningTask, loadChannel]);

  const knownSpecialistIds = useMemo(() => new Set(specialists.map((s) => s.id)), [specialists]);

  const specialistIdForTask = useCallback(
    (task?: TopologyTask): string | null => {
      if (!task) return null;
      const labels = task.labels ?? [];
      for (const lbl of labels) {
        if (knownSpecialistIds.has(lbl)) return lbl;
      }
      const hyphenated = labels.find((l) => l.includes('-specialist') || l.includes('reviewer') || l.includes('verifier') || l.includes('researcher') || l.includes('critic') || l.includes('builder') || l.includes('extractor') || l.includes('checker') || l.includes('writer'));
      return hyphenated ?? null;
    },
    [knownSpecialistIds],
  );

  const activePodSpecialistIds = useMemo(() => {
    const set = new Set<string>();
    for (const t of activePodTasks) {
      const sid = specialistIdForTask(t);
      if (sid) set.add(sid);
    }
    return set;
  }, [activePodTasks, specialistIdForTask]);

  const orderedSpecialists = useMemo(() => {
    return [...specialists].sort((a, b) => {
      const aInPod = activePodSpecialistIds.has(a.id) ? 0 : 1;
      const bInPod = activePodSpecialistIds.has(b.id) ? 0 : 1;
      if (aInPod !== bInPod) return aInPod - bInPod;
      return a.id.localeCompare(b.id);
    });
  }, [specialists, activePodSpecialistIds]);

  const selectedSpecialist = useMemo(
    () => (selectedSpecialistId ? specialists.find((s) => s.id === selectedSpecialistId) ?? null : null),
    [selectedSpecialistId, specialists],
  );

  const stageBuckets = useMemo(() => {
    const s1 = activePodTasks.filter((t) => t.stageOrder === 1 || t.stageId === 'stage_1');
    const s2 = activePodTasks.filter((t) => t.stageOrder === 2 || t.stageId === 'stage_2');
    const s3 = activePodTasks.filter((t) => t.stageOrder === 3 || t.stageId === 'stage_3');
    const s4 = activePodTasks.filter((t) => (t.stageOrder ?? 0) >= 4 || t.stageId === 'stage_4');
    return { s1, s2, s3, s4 };
  }, [activePodTasks]);

  const recentCommsByTaskId = useMemo(() => {
    const map = new Map<string, TeamCommEvent>();
    for (const c of commsFeed) {
      if (c.taskId && !map.has(c.taskId)) {
        map.set(c.taskId, c);
      }
    }
    return map;
  }, [commsFeed]);

  const stageState = (list: TopologyTask[]) => {
    if (list.some((t) => t.status === 'in-progress' || t.status === 'running' || t.run?.status === 'running')) return 'running';
    if (list.some((t) => t.status === 'review')) return 'review';
    if (list.some((t) => t.status === 'done')) return 'done';
    if (list.some((t) => t.status === 'todo' || t.status === 'backlog')) return 'queued';
    return 'idle';
  };

  const liveToolForStage = (list: TopologyTask[]): TeamCommEvent | null => {
    const now = Date.now();
    for (const t of list) {
      const ev = recentCommsByTaskId.get(t.id);
      if (ev && (t.status === 'in-progress' || t.status === 'running' || t.run?.status === 'running' || now - ev.ts < 25_000)) {
        return ev;
      }
    }
    return null;
  };

  const s1State = stageState(stageBuckets.s1);
  const s2State = stageState(stageBuckets.s2);
  const s3State = stageState(stageBuckets.s3);
  const s4State = stageState(stageBuckets.s4);

  const tierBars = useMemo(
    () => [
      { label: 'Lead / Deep', model: status?.deepModel || 'qwen/qwen4-max', tier: '$1.43/1M', pct: 86, color: 'rgb(var(--accent-rgb))' },
      { label: 'Talk / Fast', model: status?.talkModel || 'qwen/qwen4-35b-a3b', tier: '$0.02/1M', pct: 48, color: 'var(--jv-ok)' },
      { label: 'Scout / Value', model: status?.valueModel || 'z-ai/glm-5.3-flash', tier: '$0.11/1M', pct: 26, color: '#60a5fa' },
      { label: 'Coder / Spec', model: status?.workerModel || 'qwen/qwen4-max', tier: '$1.43/1M', pct: 68, color: 'var(--jv-warn)' },
    ],
    [status],
  );

  const stageColor = (state: string) => {
    if (state === 'running') return 'var(--jv-warn)';
    if (state === 'review') return 'rgb(var(--accent-rgb))';
    if (state === 'done') return 'var(--jv-ok)';
    if (state === 'queued') return 'var(--jv-mist)';
    return 'var(--jv-faint)';
  };

  const dailySpent = Number(budget?.dailySpentUsd ?? telemetry?.dailySpendUsd ?? 0);
  const dailyCap = Math.max(0.25, Number(budget?.dailyCapUsd ?? 5));
  const spendPct = (dailySpent / dailyCap) * 100;
  const hasErrors = (telemetry?.errors ?? 0) > 0;
  const planCount = podPlans.length;
  const activePlanSummary = podPlans.find((p) => p.podId === (selectedPodId || activePodId)) || podPlans[0];
  const gatePct = activePlanSummary?.gates?.total
    ? (activePlanSummary.gates.checked / activePlanSummary.gates.total) * 100
    : 0;
  const anyLive = s1State === 'running' || s2State === 'running' || s3State === 'running' || s4State === 'running';

  const stageNodes = useMemo(() => {
    const makeNode = (
      id: string,
      order: number,
      fallbackTitle: string,
      fallbackSub: string,
      items: TopologyTask[],
      state: string,
    ) => {
      const leadTask = items[0];
      const specId = specialistIdForTask(leadTask);
      const specObj = specId ? specialists.find((s) => s.id === specId) : null;
      const cleanTaskTitle = leadTask?.title
        ? leadTask.title.replace(/^\[[^\]]+\]\s*/i, '').trim()
        : '';
      return {
        id,
        order,
        title: `STAGE ${order}`,
        specialistId: specId,
        subtitle: cleanTaskTitle || specObj?.role || fallbackSub,
        fallbackTitle,
        state,
        items,
      };
    };

    const list = [
      makeNode('stage_1', 1, 'IMPLEMENT / PLAN', 'Populates plan.md + executes Stage 1', stageBuckets.s1, s1State),
      makeNode('stage_2', 2, 'REVIEW / EXTEND', 'Extends worktree or audits Stage 1 diff', stageBuckets.s2, s2State),
    ];
    if (stageBuckets.s3.length > 0 || stageBuckets.s1.length === 0) {
      list.push(makeNode('stage_3', 3, 'VERIFY / GATE', 'Independent verification & Gate A receipt', stageBuckets.s3, s3State));
    }
    if (stageBuckets.s4.length > 0) {
      list.push(makeNode('stage_4', 4, 'FINAL GATE', 'Regression verification receipt', stageBuckets.s4, s4State));
    }
    return list;
  }, [stageBuckets, s1State, s2State, s3State, s4State, specialistIdForTask, specialists]);

  const inspectedTasks = selectedStageId
    ? stageNodes.find((n) => n.id === selectedStageId)?.items ?? []
    : [];

  return (
    <div className="flex flex-col gap-2.5 text-[11.5px] text-[var(--jv-ink)]">
      {/* Primary View Switcher: SWARM (default) | TOPOLOGY & ROUTING */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-white/10 pb-2">
        <button
          type="button"
          onClick={() => { sfx('select', 0.35); setViewTab('swarm'); }}
          className="cursor-pointer rounded-md border px-3 py-1 font-mono text-[11px] font-semibold uppercase tracking-wider transition-colors"
          style={
            viewTab === 'swarm'
              ? { borderColor: 'rgba(var(--accent-rgb), 0.6)', background: 'rgba(var(--accent-rgb), 0.22)', color: 'var(--jv-ink)' }
              : { borderColor: 'rgba(255,255,255,0.1)', background: 'rgba(255,255,255,0.02)', color: 'var(--jv-faint)' }
          }
        >
          SWARM
        </button>
        <button
          type="button"
          onClick={() => { sfx('select', 0.35); setViewTab('topology'); }}
          className="cursor-pointer rounded-md border px-3 py-1 font-mono text-[11px] uppercase tracking-wider transition-colors"
          style={
            viewTab === 'topology'
              ? { borderColor: 'rgba(var(--accent-rgb), 0.6)', background: 'rgba(var(--accent-rgb), 0.22)', color: 'var(--jv-ink)' }
              : { borderColor: 'rgba(255,255,255,0.1)', background: 'rgba(255,255,255,0.02)', color: 'var(--jv-faint)' }
          }
        >
          TOPOLOGY &amp; ROUTING
        </button>
      </div>

      {viewTab === 'swarm' ? (
        <AntigravitySwarmPanel />
      ) : (
        <>
      <style>{`
        @keyframes jvBeamFlow {
          from { stroke-dashoffset: 24; }
          to { stroke-dashoffset: 0; }
        }
        .jv-swarm-beam {
          animation: jvBeamFlow 1.15s linear infinite;
        }
        @media (prefers-reduced-motion: reduce) {
          .jv-swarm-beam { animation: none !important; }
        }
      `}</style>

      {/* Top Model Tier & Radial Telemetry Strip */}
      <div className="rounded-xl border border-white/10 bg-black/35 px-3 py-2">
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="jv-readout">SWARM TOPOLOGY &amp; ROUTING STACK</span>
            <span className="jv-pill text-[9.5px]">{specialists.length} Specialists</span>
            <RadialGauge pct={spendPct} label="Budget" color={budget?.capReached ? 'var(--jv-warn)' : 'rgb(var(--accent-rgb))'} />
            <RadialGauge
              pct={gatePct}
              label={activePlanSummary ? `plan.md (${activePlanSummary.gates.checked}/${activePlanSummary.gates.total})` : 'plan.md'}
              color="var(--jv-ok)"
            />
            <span className="hidden xl:inline-flex items-center gap-1 rounded border border-white/10 bg-white/[0.03] px-1.5 py-0.5 font-mono text-[9px] text-[var(--jv-faint)]">
              <span style={{ color: !hasErrors ? 'var(--jv-ok)' : 'var(--jv-warn)' }}>●</span>
              {hasErrors ? `${telemetry?.errors} err` : 'Watchdog & DLQ clean'}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 font-mono text-[10px]">
            <span style={{ color: budget?.capReached ? 'var(--jv-warn)' : 'var(--jv-ok)' }}>
              ${dailySpent.toFixed(4)} / ${dailyCap.toFixed(2)}
            </span>
            <span className="text-[var(--jv-faint)]">· {telemetry?.turns ?? 0} turns</span>
            {onAction && (
              <>
                <button
                  type="button"
                  className="jv-btn sm"
                  disabled={busyAction !== null}
                  onClick={() => onAction('run_specialist_hygiene', { action: 'run_specialist_hygiene' })}
                  title="Run 12h Dreaming Specialist Hygiene pass on dynamic specialists"
                >
                  {busyAction === 'run_specialist_hygiene' ? 'Auditing…' : 'Run Hygiene'}
                </button>
                <button
                  type="button"
                  className="jv-btn sm"
                  disabled={busyAction !== null}
                  onClick={() => onAction('clear_stale', { action: 'clear_stale' })}
                >
                  {busyAction === 'clear_stale' ? 'Clearing…' : 'Clear Stale'}
                </button>
              </>
            )}
            {onRefresh && (
              <button
                type="button"
                className="jv-btn sm"
                onClick={() => { sfx('click_sfx', 0.35); onRefresh(); }}
              >
                Sync
              </button>
            )}
          </div>
        </div>
        <div className={`grid gap-1.5 ${compact ? 'grid-cols-2' : 'grid-cols-2 lg:grid-cols-4'}`}>
          {tierBars.map((bar) => (
            <div key={bar.label} className="rounded-lg border border-white/5 bg-white/[0.02] px-2 py-1">
              <div className="flex items-center justify-between gap-1 font-mono text-[9.5px]">
                <span className="truncate text-[var(--jv-mist)]">{bar.label}</span>
                <span className="shrink-0 text-[var(--jv-faint)]">{bar.tier}</span>
              </div>
              <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                <div className="h-full rounded-full transition-all duration-500" style={{ width: `${bar.pct}%`, background: bar.color }} />
              </div>
              <p className="mt-1 truncate font-mono text-[9px] text-[var(--jv-faint)]">{bar.model}</p>
            </div>
          ))}
        </div>
      </div>

      {/* 3-Column Connected Agent Team Topology */}
      <div className={`grid gap-2.5 ${compact ? 'grid-cols-1' : 'grid-cols-1 lg:grid-cols-12'}`}>
        {/* Left: Clickable Team Specialist Roster */}
        <div className={`rounded-xl border border-white/10 bg-black/30 p-2.5 flex flex-col ${compact ? '' : 'lg:col-span-3'}`}>
          <div className="mb-2 flex items-center justify-between gap-1">
            <span className="jv-readout">TEAM SPECIALISTS</span>
            <span className="font-mono text-[9.5px] text-[var(--jv-faint)]">
              {activePodSpecialistIds.size > 0 ? `${activePodSpecialistIds.size} in pod · ` : ''}{orderedSpecialists.length} total
            </span>
          </div>
          {orderedSpecialists.length === 0 ? (
            <p className="font-mono text-[10px] text-[var(--jv-faint)]">
              No specialist templates loaded from spine. Click Sync to refresh.
            </p>
          ) : (
            <div className="jv-scroll max-h-[290px] space-y-1.5 overflow-y-auto pr-0.5">
              {orderedSpecialists.map((spec) => {
                const inPod = activePodSpecialistIds.has(spec.id);
                const isSelected = selectedSpecialistId === spec.id;
                const shortModel = (spec.resolvedModel || spec.modelTier || 'worker').split('/').pop();
                return (
                  <button
                    key={spec.id}
                    type="button"
                    onClick={() => {
                      sfx('click_sfx', 0.35);
                      setSelectedSpecialistId(isSelected ? null : spec.id);
                    }}
                    className="w-full rounded-lg border px-2 py-1.5 text-left transition hover:border-white/30"
                    style={{
                      background: isSelected
                        ? 'rgba(var(--accent-rgb), 0.14)'
                        : inPod
                          ? 'rgba(245, 158, 11, 0.08)'
                          : 'rgba(0, 0, 0, 0.35)',
                      borderColor: isSelected
                        ? 'rgb(var(--accent-rgb))'
                        : inPod
                          ? 'rgba(245, 158, 11, 0.45)'
                          : 'rgba(255, 255, 255, 0.1)',
                    }}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate font-mono text-[10px] font-semibold text-[var(--jv-ink)]" title={spec.id}>
                        {spec.id}
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        {spec.origin === 'dynamic' ? (
                          <span className="rounded border border-cyan-400/40 bg-cyan-500/15 px-1 py-0.5 font-mono text-[8px] font-semibold text-cyan-200">
                            DYNAMIC
                          </span>
                        ) : (
                          <span className="rounded border border-white/10 bg-white/[0.04] px-1 py-0.5 font-mono text-[8px] text-[var(--jv-faint)]">
                            CORE
                          </span>
                        )}
                        {inPod ? (
                          <span className="rounded bg-amber-500/20 px-1 py-0.5 font-mono text-[8.5px] font-semibold text-amber-200">
                            IN POD
                          </span>
                        ) : (
                          <span className="font-mono text-[8.5px] text-[var(--jv-faint)]">{spec.mode}</span>
                        )}
                      </div>
                    </div>
                    {spec.role && (
                      <p className="mt-0.5 line-clamp-2 text-[9.5px] leading-snug text-[var(--jv-mist)]">
                        {spec.role}
                      </p>
                    )}
                    <div className="mt-1 flex items-center justify-between font-mono text-[8.5px] text-[var(--jv-faint)]">
                      <span>{shortModel}</span>
                      <span>{isSelected ? 'inspecting →' : 'click to inspect'}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Center: Clean Non-Overlapping Sequential Stage Pipeline */}
        <div className={`rounded-xl border border-white/10 bg-black/30 p-2.5 flex flex-col justify-between ${compact ? '' : 'lg:col-span-6'}`}>
          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="jv-readout">CONNECTED SWARM PIPELINE ({mode.toUpperCase()})</span>
              {activePodId && (
                <button
                  type="button"
                  className="jv-btn sm"
                  onClick={() => {
                    sfx('click_sfx', 0.4);
                    if (planDetail?.podId === activePodId) {
                      setPlanDetail(null);
                    } else {
                      void loadPlan(activePodId);
                    }
                  }}
                >
                  {planDetail?.podId === activePodId ? 'Hide plan.md' : 'Inspect plan.md'}
                </button>
              )}
            </div>

            {podOptions.length > 1 && (
              <div className="mb-2 flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  onClick={() => setSelectedPodFilter('all')}
                  className="rounded px-1.5 py-0.5 font-mono text-[9px]"
                  style={{
                    background: selectedPodFilter === 'all' ? 'rgba(var(--accent-rgb), 0.22)' : 'rgba(255,255,255,0.04)',
                    color: selectedPodFilter === 'all' ? 'rgb(var(--accent-rgb))' : 'var(--jv-faint)',
                  }}
                >
                  Active Pod
                </button>
                {podOptions.map((pid) => (
                  <button
                    key={pid}
                    type="button"
                    onClick={() => {
                      setSelectedPodFilter(pid);
                      void loadPlan(pid);
                    }}
                    className="max-w-[165px] truncate rounded px-1.5 py-0.5 font-mono text-[9px]"
                    style={{
                      background: selectedPodFilter === pid ? 'rgba(var(--accent-rgb), 0.22)' : 'rgba(255,255,255,0.04)',
                      color: selectedPodFilter === pid ? 'rgb(var(--accent-rgb))' : 'var(--jv-faint)',
                    }}
                    title={pid}
                  >
                    {pid}
                  </button>
                ))}
              </div>
            )}

            {/* Central Coordinator Hub */}
            <div className="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-[#071121]/85 px-2.5 py-1.5">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className={`h-2 w-2 rounded-full shrink-0 ${anyLive ? 'animate-pulse' : ''}`}
                  style={{
                    background: anyLive ? 'var(--jv-warn)' : 'rgba(148, 163, 184, 0.55)',
                    boxShadow: anyLive ? '0 0 8px rgba(245, 158, 11, 0.85)' : 'none',
                  }}
                />
                <span className="font-mono text-[10px] font-semibold tracking-wider text-[var(--jv-ink)] shrink-0">
                  THEIA COORDINATOR
                </span>
                <span className="font-mono text-[9px] text-[var(--jv-faint)] truncate">
                  {anyLive && commsFeed[0]
                    ? `· LIVE: ${commsFeed[0].fromAgent} → ${commsFeed[0].toAgent}`
                    : commsFeed[0]
                      ? `· last: ${commsFeed[0].fromAgent} → ${commsFeed[0].toAgent} (${agoShort(commsFeed[0].ts)})`
                      : '· STANDBY'}
                </span>
              </div>
              <span className="jv-pill shrink-0 text-[9px]">
                {anyLive ? 'ACTIVE' : 'IDLE'} · {commsFeed.length} events
              </span>
            </div>

            {/* Clean single vertical conduit from Coordinator into the sequential pipeline */}
            <div className="flex justify-center py-0.5" aria-hidden="true">
              <svg width="24" height="22" viewBox="0 0 24 22">
                <line
                  x1="12"
                  y1="0"
                  x2="12"
                  y2="16"
                  stroke={anyLive ? 'var(--jv-warn)' : 'rgba(148, 163, 184, 0.35)'}
                  strokeWidth="1.5"
                  strokeDasharray={anyLive ? '3 3' : undefined}
                  className={anyLive ? 'jv-swarm-beam' : undefined}
                />
                <path d="M8 13l4 5 4-5" fill="none" stroke={anyLive ? 'var(--jv-warn)' : 'rgba(148, 163, 184, 0.55)'} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>

            {/* Sequential Stage Cards with dedicated non-overlapping flex arrow connectors */}
            <div className="flex flex-col gap-2 sm:flex-row sm:items-stretch sm:gap-0">
              {stageNodes.map((node, idx) => {
                const isSelected = selectedStageId === node.id;
                const isRunning = node.state === 'running';
                const nextRunning = stageNodes[idx + 1]?.state === 'running';
                const handoffHot = isRunning || nextRunning;
                return (
                  <React.Fragment key={node.id}>
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => {
                        sfx('click_sfx', 0.35);
                        setSelectedStageId(isSelected ? null : node.id);
                        if (node.specialistId) setSelectedSpecialistId(node.specialistId);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setSelectedStageId(isSelected ? null : node.id);
                          if (node.specialistId) setSelectedSpecialistId(node.specialistId);
                        }
                      }}
                      className="flex flex-1 min-w-0 cursor-pointer flex-col justify-between rounded-xl border bg-[#060c18]/90 p-2.5 text-left transition hover:border-white/30"
                      style={{
                        borderColor: isSelected
                          ? 'rgb(var(--accent-rgb))'
                          : isRunning
                            ? 'var(--jv-warn)'
                            : node.state === 'done'
                              ? 'var(--jv-ok)'
                              : 'rgba(255,255,255,0.12)',
                        boxShadow: isRunning ? '0 0 18px rgba(245, 158, 11, 0.16)' : undefined,
                      }}
                    >
                      <div>
                        <div className="flex items-center justify-between gap-1">
                          <span className="font-mono text-[9.5px] font-semibold tracking-wide" style={{ color: stageColor(node.state) }}>
                            {node.title} · {node.state.toUpperCase()}
                          </span>
                          <span className="relative flex h-2.5 w-2.5 shrink-0 items-center justify-center">
                            {isRunning && (
                              <span
                                className="absolute inline-flex h-full w-full animate-ping rounded-full opacity-75"
                                style={{ background: 'var(--jv-warn)' }}
                              />
                            )}
                            <span className="relative h-2 w-2 rounded-full" style={{ background: stageColor(node.state) }} />
                          </span>
                        </div>
                        <p
                          className="mt-1 break-words font-mono text-[10px] font-semibold text-[var(--jv-ink)]"
                          title={node.specialistId || node.fallbackTitle}
                        >
                          {node.specialistId || node.fallbackTitle}
                        </p>
                        <p className="mt-1 line-clamp-3 text-[10px] leading-snug text-[var(--jv-mist)]">
                          {node.subtitle}
                        </p>
                        {(() => {
                          const liveEv = liveToolForStage(node.items);
                          if (!liveEv) return null;
                          return (
                            <p className="mt-1.5 truncate rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[9px] text-amber-200">
                              {liveEv.toolName ? `⚡ ${liveEv.toolName}` : liveEv.summary}
                            </p>
                          );
                        })()}
                      </div>
                      <div className="mt-2 border-t border-white/5 pt-1.5 font-mono text-[9px] text-[var(--jv-faint)]">
                        {node.items.length === 0 ? (
                          <span>standby</span>
                        ) : (
                          <span>
                            {node.items[0]?.model?.split('/').pop() || 'worker'} · {node.items.length} card{node.items.length > 1 ? 's' : ''}
                          </span>
                        )}
                      </div>
                    </div>

                    {idx < stageNodes.length - 1 && (
                      <div className="hidden sm:flex shrink-0 items-center justify-center px-1" aria-hidden="true">
                        <svg width="22" height="16" viewBox="0 0 22 16">
                          <line
                            x1="0"
                            y1="8"
                            x2="16"
                            y2="8"
                            stroke={handoffHot ? 'var(--jv-warn)' : 'rgba(148, 163, 184, 0.35)'}
                            strokeWidth="1.6"
                            strokeDasharray={handoffHot ? '3 3' : undefined}
                            className={handoffHot ? 'jv-swarm-beam' : undefined}
                          />
                          <path
                            d="M13 3.5L19 8l-6 4.5"
                            fill="none"
                            stroke={handoffHot ? 'var(--jv-warn)' : 'rgba(var(--accent-rgb), 0.85)'}
                            strokeWidth="1.6"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </div>
                    )}
                  </React.Fragment>
                );
              })}
            </div>

            {selectedStageId && (
              <div className="mt-2 rounded-lg border border-white/10 bg-black/45 px-2.5 py-2 font-mono text-[10px]">
                <div className="mb-1 flex items-center justify-between text-[var(--jv-mist)]">
                  <span>STAGE CARDS · {selectedStageId.toUpperCase()} ({inspectedTasks.length})</span>
                  <button type="button" className="text-[var(--jv-faint)] hover:text-white" onClick={() => setSelectedStageId(null)}>
                    clear
                  </button>
                </div>
                {inspectedTasks.length === 0 ? (
                  <p className="text-[var(--jv-faint)]">No tasks dispatched to this stage yet.</p>
                ) : (
                  inspectedTasks.slice(0, 4).map((t) => (
                    <p key={t.id} className="break-words text-[var(--jv-ink)]">
                      [{t.status}] {t.title} · {t.model?.split('/').pop() || 'worker'}
                    </p>
                  ))
                )}
              </div>
            )}
          </div>

          {/* Shared Plan.md Ledger Bar */}
          <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-[#070f1d] px-2.5 py-1.5">
            <div className="flex min-w-0 items-center gap-2">
              <span className="shrink-0 rounded px-1.5 py-0.5 font-mono text-[9px] font-semibold" style={{ background: 'rgba(var(--accent-rgb), 0.2)', color: 'rgb(var(--accent-rgb))' }}>
                LEDGER
              </span>
              <span className="truncate font-mono text-[10px] text-[var(--jv-mist)]">
                {activePlanSummary
                  ? `${activePlanSummary.podId}/plan.md · ${activePlanSummary.gates.checked}/${activePlanSummary.gates.total} gates checked`
                  : 'plan.md auto-created on every Specialist Pod'}
              </span>
            </div>
            <span className="shrink-0 font-mono text-[9.5px] text-[var(--jv-ok)]">GATE A</span>
          </div>
        </div>

        {/* Right: Live Specialist Prompt Inspector OR Active Pod Gates */}
        <div className={`rounded-xl border border-white/10 bg-black/30 p-2.5 flex flex-col ${compact ? '' : 'lg:col-span-3'}`}>
          {selectedSpecialist ? (
            <>
              <div className="mb-1.5 flex items-center justify-between gap-1">
                <span className="jv-readout truncate">SPECIALIST INSPECTOR</span>
                <button
                  type="button"
                  onClick={() => setSelectedSpecialistId(null)}
                  className="shrink-0 font-mono text-[9px] text-[var(--jv-faint)] hover:text-white"
                >
                  Back to Gates
                </button>
              </div>
              <div className="jv-scroll max-h-[290px] space-y-2 overflow-y-auto pr-0.5">
                <div>
                  <div className="flex items-center gap-1.5">
                    <p className="font-mono text-[10.5px] font-semibold text-[var(--jv-ink)] break-words">
                      {selectedSpecialist.id}
                    </p>
                    <span
                      className={
                        selectedSpecialist.origin === 'dynamic'
                          ? 'shrink-0 rounded border border-cyan-400/40 bg-cyan-500/15 px-1 py-0.2 font-mono text-[8px] font-semibold text-cyan-200'
                          : 'shrink-0 rounded border border-white/10 bg-white/[0.04] px-1 py-0.2 font-mono text-[8px] text-[var(--jv-faint)]'
                      }
                    >
                      {selectedSpecialist.origin === 'dynamic' ? 'DYNAMIC' : 'CORE'}
                    </span>
                  </div>
                  <p className="font-mono text-[9px] text-[var(--jv-faint)]">
                    {selectedSpecialist.resolvedModel || selectedSpecialist.modelTier} · {selectedSpecialist.filesystem_access || 'scoped_write'}
                  </p>
                </div>
                {selectedSpecialist.allowed_tools && selectedSpecialist.allowed_tools.length > 0 && (
                  <div>
                    <span className="font-mono text-[9px] uppercase text-[var(--jv-faint)]">Allowed Tools</span>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {selectedSpecialist.allowed_tools.map((tool) => (
                        <span key={tool} className="rounded border border-white/10 bg-white/5 px-1.5 py-0.5 font-mono text-[8.5px] text-[var(--jv-mist)]">
                          {tool}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                {selectedSpecialist.write_roots && selectedSpecialist.write_roots.length > 0 && (
                  <div>
                    <span className="font-mono text-[9px] uppercase text-[var(--jv-faint)]">Write Roots</span>
                    <p className="mt-0.5 break-all font-mono text-[9px] text-[var(--jv-mist)]">
                      {selectedSpecialist.write_roots.join(', ')}
                    </p>
                  </div>
                )}
                {selectedSpecialist.compiledSystemPrompt ? (
                  <div>
                    <span className="font-mono text-[9px] uppercase text-[var(--jv-faint)]">Compiled System Prompt</span>
                    <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap rounded border border-white/10 bg-black/55 p-2 font-mono text-[9px] leading-relaxed text-[var(--jv-mist)]">
                      {selectedSpecialist.compiledSystemPrompt}
                    </pre>
                  </div>
                ) : selectedSpecialist.verification_rubric && selectedSpecialist.verification_rubric.length > 0 ? (
                  <div>
                    <span className="font-mono text-[9px] uppercase text-[var(--jv-faint)]">Verification Rubric</span>
                    <ul className="mt-1 space-y-1 text-[9.5px] leading-snug text-[var(--jv-mist)]">
                      {selectedSpecialist.verification_rubric.map((r, i) => (
                        <li key={i}>• {r}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            </>
          ) : (
            <>
              <div className="mb-1.5 flex items-center justify-between gap-1">
                <span className="jv-readout">POD GATES &amp; GUARDRAILS</span>
                <span className="font-mono text-[9px] text-[var(--jv-ok)]">
                  {activePlanSummary ? `${activePlanSummary.gates.checked}/${activePlanSummary.gates.total}` : 'LIVE'}
                </span>
              </div>
              <div className="mb-2 flex flex-wrap gap-1">
                <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[8.5px] text-emerald-300">
                  {status?.grokProhibited !== false && status?.claudeProhibited !== false ? '✓ No Grok/Claude' : 'Model Check'}
                </span>
                <span className="rounded border border-white/10 bg-white/5 px-1.5 py-0.5 font-mono text-[8.5px] text-[var(--jv-mist)]">
                  Vault RO
                </span>
                <span className="rounded border border-white/10 bg-white/5 px-1.5 py-0.5 font-mono text-[8.5px] text-[var(--jv-mist)]">
                  Jail: {budget?.securityLevel || 'L3_DEV'}
                </span>
              </div>
              <div className="jv-scroll max-h-[240px] space-y-1.5 overflow-y-auto border-t border-white/10 pt-2 pr-0.5 font-mono text-[9.5px]">
                {(planDetail?.gates?.items && planDetail.gates.items.length > 0) ? (
                  planDetail.gates.items.map((g, i) => (
                    <div key={i} className="flex items-start gap-1.5 leading-snug">
                      <span
                        className="shrink-0 whitespace-nowrap"
                        style={{ color: g.checked ? 'var(--jv-ok)' : 'var(--jv-warn)' }}
                      >
                        {g.checked ? '[x]' : '[ ]'}
                      </span>
                      <span className="break-words text-[var(--jv-mist)]">{g.text}</span>
                    </div>
                  ))
                ) : (
                  <p className="text-[9.5px] leading-snug text-[var(--jv-faint)]">
                    Click any specialist on the left to inspect its compiled prompt &amp; tools, or click &quot;Inspect plan.md&quot; to view live pod gates.
                  </p>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Expandable Hardcoded plan.md Drawer */}
      {planDetail && (
        <div className="rounded-xl border border-white/15 bg-black/40 p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="font-mono text-[10.5px] font-semibold" style={{ color: 'rgb(var(--accent-rgb))' }}>
              SHARED PLAN ARTIFACT · {planDetail.podId}/plan.md
              {planDetail.gates ? ` (${planDetail.gates.checked}/${planDetail.gates.total} gates checked)` : ''}
            </span>
            <button type="button" className="jv-btn sm quiet" onClick={() => setPlanDetail(null)}>
              Close
            </button>
          </div>
          {planLoading ? (
            <p className="font-mono text-[10px] text-[var(--jv-faint)]">Loading plan.md…</p>
          ) : planDetail.content ? (
            <PlanMarkdownRenderer content={planDetail.content} />
          ) : (
            <pre className="jv-scroll max-h-44 overflow-auto whitespace-pre-wrap rounded-lg border border-white/10 bg-black/50 p-2.5 font-mono text-[10.5px] leading-relaxed text-[var(--jv-mist)]">
              {planDetail.error || 'No content'}
            </pre>
          )}
        </div>
      )}

      {standaloneTasks.length > 0 && (
        <div className="rounded-xl border border-white/10 bg-black/25 px-3 py-2">
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="jv-readout">STANDALONE BACKLOG CARDS ({standaloneTasks.length})</span>
            <span className="font-mono text-[9px] text-[var(--jv-faint)]">queued outside specialist pods</span>
          </div>
          <div className="space-y-1 font-mono text-[10px]">
            {standaloneTasks.slice(0, 4).map((t) => (
              <div key={t.id} className="flex items-center justify-between gap-2 rounded bg-white/[0.03] px-2 py-1">
                <span className="truncate text-[var(--jv-mist)]">{t.title}</span>
                <span className="jv-pill shrink-0 text-[9px]">{t.status}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Live Team Context Room (F33) & Agent-to-Agent Communication Feed */}
      <div className="rounded-xl border border-white/10 bg-black/30 px-3 py-2.5">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="jv-readout">
              TEAM CONTEXT ROOM ({commFilter === 'context' ? channelPackets.length : commsFeed.length || notifications.length})
            </span>
            {activePodId && commFilter === 'context' && (
              <span className="rounded border border-white/10 bg-white/5 px-1.5 py-0.5 font-mono text-[8.5px] text-[var(--jv-faint)]">
                {activePodId}
              </span>
            )}
            <div className="flex gap-1">
              {(
                [
                  { id: 'context', label: 'Context Room' },
                  { id: 'all', label: 'All Comms' },
                  { id: 'handoffs', label: 'Handoffs' },
                  { id: 'tools', label: 'Tools' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setCommFilter(tab.id)}
                  className="rounded px-2 py-0.5 font-mono text-[9px] uppercase"
                  style={{
                    background: commFilter === tab.id ? 'rgba(var(--accent-rgb), 0.22)' : 'rgba(255,255,255,0.04)',
                    color: commFilter === tab.id ? 'rgb(var(--accent-rgb))' : 'var(--jv-faint)',
                  }}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            {commFilter === 'context' && activePodId && (
              <button
                type="button"
                className="jv-btn sm quiet"
                disabled={channelLoading}
                onClick={() => void loadChannel(activePodId)}
              >
                {channelLoading ? 'Syncing…' : 'Refresh Room'}
              </button>
            )}
            {onAction && commFilter !== 'context' && (
              <button
                type="button"
                className="jv-btn sm quiet"
                disabled={busyAction !== null || (commsFeed.length === 0 && notifications.length === 0)}
                onClick={() => onAction('clear_comms', { action: 'clear_comms' })}
              >
                {busyAction === 'clear_comms' ? 'Clearing…' : 'Clear Log'}
              </button>
            )}
          </div>
        </div>
        {(() => {
          if (commFilter === 'context') {
            if (channelLoading && channelPackets.length === 0) {
              return <p className="font-mono text-[10px] text-[var(--jv-faint)]">Loading shared Team Context Room packets…</p>;
            }
            if (channelPackets.length === 0) {
              return (
                <p className="font-mono text-[10px] text-[var(--jv-faint)]">
                  No shared team context packets logged for {activePodId || 'this pod'} yet. When a pod dispatches or completes a stage, Coordinator briefs, specialist handoffs, and JEV 1.14 readiness gates appear here.
                </p>
              );
            }
            const orderedPackets = [...channelPackets].reverse().slice(0, compact ? 4 : 12);
            return (
              <div className="jv-scroll max-h-[280px] space-y-2 overflow-y-auto pr-1 font-mono text-[10px]">
                {orderedPackets.map((rawPkt, pktIdx) => {
                  const rawRec = rawPkt as unknown as Record<string, unknown>;
                  const pktKind = String(rawPkt.kind || rawRec.type || 'handoff').toLowerCase();
                  const pktStatus = String(rawPkt.status || 'ok').toLowerCase();
                  const pktFrom = String(rawPkt.fromSpecialist || rawRec.agent || 'specialist');
                  const pktTo = String(rawPkt.toSpecialist || 'team');
                  const pktStage = rawPkt.stageOrder ?? (typeof rawRec.stage === 'number' ? rawRec.stage : 0);
                  const pktFiles = Array.isArray(rawPkt.filesChanged) ? rawPkt.filesChanged : [];
                  const pktOwned = Array.isArray(rawPkt.ownedPaths) ? rawPkt.ownedPaths : [];
                  const pktDecisions = Array.isArray(rawPkt.decisionsMade) ? rawPkt.decisionsMade : [];
                  const pktRisks = Array.isArray(rawPkt.openRisks) ? rawPkt.openRisks : [];
                  const pktTs = typeof rawPkt.ts === 'number' && Number.isFinite(rawPkt.ts) ? rawPkt.ts : 0;
                  const statusTone =
                    pktStatus === 'blocked'
                      ? 'var(--jv-bad)'
                      : pktKind === 'permission' || pktStatus === 'warn'
                        ? 'var(--jv-warn)'
                        : pktKind === 'brief'
                          ? 'rgb(var(--accent-rgb))'
                          : 'var(--jv-ok)';
                  const jevTone =
                    rawPkt.jevVerdict?.value === 'escalate'
                      ? 'var(--jv-bad)'
                      : rawPkt.jevVerdict?.value === 'needs_context'
                        ? 'var(--jv-warn)'
                        : 'var(--jv-ok)';
                  return (
                    <div
                      key={rawPkt.id || `pkt-${pktStage}-${pktIdx}`}
                      className="rounded-lg border border-white/10 bg-white/[0.025] px-2.5 py-2"
                      style={{ borderLeftWidth: 3, borderLeftColor: statusTone }}
                    >
                      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded bg-white/10 px-1.5 py-0.5 text-[9px] font-semibold text-[var(--jv-ink)]">
                            {pktFrom}
                          </span>
                          <span className="text-[var(--jv-faint)]">→</span>
                          <span className="rounded bg-white/10 px-1.5 py-0.5 text-[9px] font-semibold" style={{ color: statusTone }}>
                            {pktTo}
                          </span>
                          <span className="rounded border border-white/10 bg-black/30 px-1.5 py-0.5 text-[8.5px] uppercase text-[var(--jv-mist)]">
                            Stage {pktStage} · {pktKind.replace(/_/g, ' ')}
                          </span>
                          {rawPkt.jevVerdict && (
                            <span
                              className="rounded border px-1.5 py-0.5 text-[8.5px]"
                              style={{
                                borderColor: jevTone,
                                color: jevTone,
                                background: 'rgba(0,0,0,0.35)',
                              }}
                              title={rawPkt.jevVerdict.reason || ''}
                            >
                              JEV 1.14: {rawPkt.jevVerdict.value || 'ok'} · {Math.round((Number(rawPkt.jevVerdict.confidence) || 0) * 100)}% ({rawPkt.jevVerdict.band || 'auto'})
                            </span>
                          )}
                        </div>
                        <span className="shrink-0 text-[9px] text-[var(--jv-faint)]">{pktTs ? agoShort(pktTs) : ''}</span>
                      </div>

                      <p className="whitespace-pre-wrap break-words text-[10px] leading-snug text-[var(--jv-ink)]">
                        {rawPkt.summary || ''}
                      </p>

                      {(pktFiles.length > 0 || pktOwned.length > 0) && (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {pktFiles.map((f, idx) => (
                            <span
                              key={`fc-${idx}`}
                              className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[8.5px] text-emerald-300"
                            >
                              Δ {String(f)}
                            </span>
                          ))}
                          {pktOwned.map((p, idx) => (
                            <span
                              key={`op-${idx}`}
                              className="rounded border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 text-[8.5px] text-cyan-200"
                            >
                              own: {String(p)}
                            </span>
                          ))}
                        </div>
                      )}

                      {pktDecisions.length > 0 && (
                        <div className="mt-1.5 space-y-1 text-[9.5px] text-[var(--jv-mist)]">
                          <span className="text-[var(--jv-faint)]">Decisions &amp; Why:</span>
                          {pktDecisions.map((entry, di) => {
                            if (typeof entry === 'string') {
                              return (
                                <div key={di} className="pl-2 text-[var(--jv-mist)]">
                                  • {entry}
                                </div>
                              );
                            }
                            if (entry && typeof entry === 'object' && 'decision' in entry) {
                              return (
                                <div key={di} className="rounded bg-white/[0.03] px-2 py-1">
                                  <span className="font-semibold text-[var(--jv-ink)]">{String(entry.decision)}</span>
                                  {entry.why ? (
                                    <span className="text-[var(--jv-faint)]"> — Why: {String(entry.why)}</span>
                                  ) : null}
                                </div>
                              );
                            }
                            return (
                              <div key={di} className="pl-2 text-[var(--jv-mist)]">
                                • {JSON.stringify(entry)}
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {pktRisks.length > 0 && (
                        <div className="mt-1 text-[9.5px] text-amber-300/90">
                          <span className="text-[var(--jv-warn)]">Open Risks: </span>
                          {pktRisks.map((r) => String(r)).join(' · ')}
                        </div>
                      )}

                      {rawPkt.nextInstructions && (
                        <div className="mt-1.5 rounded bg-black/35 px-2 py-1 text-[9.5px] text-[var(--jv-mist)]">
                          <span style={{ color: 'rgb(var(--accent-rgb))' }}>Next Stage Brief: </span>
                          {String(rawPkt.nextInstructions)}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          }

          const filteredComms = commsFeed.filter((ev) => {
            if (commFilter === 'tools') return ev.kind === 'tool_start' || ev.kind === 'tool_end';
            if (commFilter === 'handoffs') return ev.kind === 'dispatch' || ev.kind === 'handoff' || ev.kind === 'compile' || ev.kind === 'verdict';
            return true;
          });
          if (filteredComms.length > 0) {
            return (
              <div className="space-y-1 font-mono text-[10px]">
                {filteredComms.slice(0, compact ? 5 : 10).map((c) => {
                  const toneColor =
                    c.kind === 'error'
                      ? 'var(--jv-bad)'
                      : c.kind === 'tool_start'
                        ? 'var(--jv-warn)'
                        : c.kind === 'handoff' || c.kind === 'dispatch'
                          ? 'rgb(var(--accent-rgb))'
                          : 'var(--jv-ok)';
                  return (
                    <div key={c.id} className="flex items-center justify-between gap-2 rounded bg-white/[0.03] px-2 py-0.5">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="shrink-0" style={{ color: toneColor }}>●</span>
                        <span className="shrink-0 text-[var(--jv-ink)]">{c.fromAgent}</span>
                        <span className="shrink-0 text-[var(--jv-faint)]">→</span>
                        <span className="shrink-0" style={{ color: toneColor }}>{c.toAgent}</span>
                        <span className="truncate text-[var(--jv-faint)]">· {c.summary}</span>
                      </div>
                      <span className="shrink-0 text-[var(--jv-faint)]">{agoShort(c.ts)}</span>
                    </div>
                  );
                })}
              </div>
            );
          }
          if (notifications.length === 0) {
            return <p className="font-mono text-[10px] text-[var(--jv-faint)]">No recent inter-agent or tool communications.</p>;
          }
          return (
            <div className="space-y-1 font-mono text-[10px]">
              {notifications.slice(0, compact ? 4 : 8).map((n) => (
                <div key={n.id} className="flex items-center justify-between gap-2 rounded bg-white/[0.02] px-2 py-0.5">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="shrink-0" style={{ color: n.severity === 'error' ? 'var(--jv-bad)' : 'var(--jv-ok)' }}>
                      ●
                    </span>
                    <span className="shrink-0 text-[var(--jv-ink)]">{n.agent || 'THEIA'}</span>
                    <span className="truncate text-[var(--jv-faint)]">{n.title}</span>
                  </div>
                  <span className="shrink-0 text-[var(--jv-faint)]">{agoShort(n.ts)}</span>
                </div>
              ))}
            </div>
          );
        })()}
      </div>
        </>
      )}
    </div>
  );
}
