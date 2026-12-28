'use client';

/**
 * Home Screen HUD widget showing THEIA's server-side Specialist Teams,
 * active multi-stage Pod DAG progress, and inter-agent handoff feed.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { sfx } from '../../../lib/sfx';
import {
  SwarmTopologyView,
  type TeamCommEvent,
  type TopologyBudget,
  type TopologyPodPlanSummary,
  type TopologyStatus,
  type TopologyTelemetry,
} from '../../aletheia/SwarmTopologyView';
import { FeatureMapMatrix } from '../../aletheia/FeatureMapMatrix';
import { ArchitectureMapView } from '../../aletheia/ArchitectureMapView';
import { MetaFactoryView, type MetaFactoryLibraryResponse } from '../../aletheia/MetaFactoryView';
import type { SlotInTemplate, SystemArchitectureSnapshot } from '../../../lib/server/architectureScanner';
import type { FeatureMapItem, FeatureMapMode, FeatureMapStatus } from '../../../lib/server/featureMapStore';

interface SpecialistSummary {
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

interface TeamTask {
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

interface TeamNotification {
  id: string;
  ts: number;
  kind: string;
  severity?: string;
  title: string;
  body?: string;
  agent?: string;
}

interface TeamPayload {
  ok: boolean;
  error?: string;
  specialists?: {
    totalCount?: number;
    enabledCount?: number;
    templates?: SpecialistSummary[];
  } | null;
  telemetry?: TopologyTelemetry | null;
  budget?: TopologyBudget | null;
  status?: TopologyStatus | null;
  podPlans?: TopologyPodPlanSummary[];
  tasks?: TeamTask[];
  notifications?: TeamNotification[];
  commsFeed?: TeamCommEvent[];
}

const MODE_OPTIONS = [
  { id: 'all', label: 'All' },
  { id: 'dark-factory', label: 'Factory' },
  { id: 'debby', label: 'Debby' },
  { id: 'nz-tradies', label: 'Tradies' },
  { id: 'kurzgesagt', label: 'Studio' },
] as const;

function agoShort(ts: number): string {
  const sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.round(sec / 60);
  if (m < 60) return `${m}m`;
  return `${Math.round(m / 60)}h`;
}

export function AgentTeamWidget() {
  const [data, setData] = useState<TeamPayload | null>(null);
  const [mode, setMode] = useState<string>('all');
  const [tab, setTab] = useState<'graph' | 'meta' | 'pods' | 'map' | 'arch' | 'comms' | 'roster'>('graph');
  const [expandedOpen, setExpandedOpen] = useState(false);
  const [matrixOpen, setMatrixOpen] = useState(false);
  const [archOpen, setArchOpen] = useState(false);
  const [metaOpen, setMetaOpen] = useState(false);
  const [archSnapshot, setArchSnapshot] = useState<SystemArchitectureSnapshot | null>(null);
  const [archLoading, setArchLoading] = useState(false);
  const [metaLibrary, setMetaLibrary] = useState<MetaFactoryLibraryResponse | null>(null);
  const [metaLoading, setMetaLoading] = useState(false);
  const [featureMap, setFeatureMap] = useState<{ items: FeatureMapItem[]; levelCurrent: number; levelTotal: number } | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const effectiveMapMode: FeatureMapMode =
    mode === 'debby' || mode === 'nz-tradies' || mode === 'kurzgesagt' || mode === 'dark-factory'
      ? mode
      : 'dark-factory';

  const loadFeatureMap = useCallback(async (targetMode: FeatureMapMode) => {
    try {
      const res = await fetch(`/api/aletheia/feature-map?mode=${encodeURIComponent(targetMode)}`, { cache: 'no-store' });
      if (!res.ok) return;
      const json = (await res.json()) as { items?: FeatureMapItem[]; levelCurrent?: number; levelTotal?: number };
      if (Array.isArray(json.items)) {
        setFeatureMap({
          items: json.items,
          levelCurrent: json.levelCurrent ?? 1,
          levelTotal: json.levelTotal ?? 4,
        });
      }
    } catch {
      /* ignore */
    }
  }, []);

  const loadArchitecture = useCallback(async (force = false) => {
    setArchLoading(true);
    try {
      const res = await fetch(`/api/aletheia/architecture${force ? '?refresh=1' : ''}`, { cache: 'no-store' });
      if (!res.ok) return;
      const json = (await res.json()) as SystemArchitectureSnapshot;
      if (json.ok && Array.isArray(json.subsystems)) {
        setArchSnapshot(json);
      }
    } catch {
      /* ignore */
    } finally {
      setArchLoading(false);
    }
  }, []);

  useEffect(() => {
    if (tab === 'arch' || archOpen) {
      void loadArchitecture(false);
    }
  }, [tab, archOpen, loadArchitecture]);

  const loadMetaFactory = useCallback(async () => {
    setMetaLoading(true);
    try {
      const res = await fetch('/api/aletheia/meta-factory', { cache: 'no-store' });
      if (!res.ok) return;
      const json = (await res.json()) as MetaFactoryLibraryResponse;
      setMetaLibrary(json);
    } catch {
      /* ignore */
    } finally {
      setMetaLoading(false);
    }
  }, []);

  useEffect(() => {
    if (tab === 'meta' || metaOpen) {
      void loadMetaFactory();
    }
  }, [tab, metaOpen, loadMetaFactory]);

  useEffect(() => {
    void loadFeatureMap(effectiveMapMode);
  }, [effectiveMapMode, loadFeatureMap]);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/aletheia/team', { cache: 'no-store' });
      const json = (await res.json()) as TeamPayload;
      setData(json);
    } catch {
      setData((prev) => prev ?? { ok: false, error: 'THEIA server offline' });
    }
  }, []);

  const dispatchFeatureItem = useCallback(
    async (item: FeatureMapItem) => {
      if (busyAction) return;
      sfx('select_confirm', 0.45);
      setBusyAction(`fm:${item.id}`);
      try {
        await fetch('/api/aletheia/feature-map', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: item.podMode, action: 'set_status', id: item.id, status: 'in_progress' }),
        });
        await fetch('/api/aletheia/factory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'dispatch',
            title: `[${item.code}] ${item.title}`,
            description: item.goalPrompt || item.summary,
            labels: [item.podMode, 'feature-map', `feature:${item.podMode}:${item.id}`],
            priority: item.value >= 5 ? 'high' : 'normal',
            executeNow: true,
          }),
        });
        await Promise.all([load(), loadFeatureMap(effectiveMapMode)]);
      } finally {
        setBusyAction(null);
      }
    },
    [busyAction, effectiveMapMode, load, loadFeatureMap],
  );

  const updateFeatureStatus = useCallback(
    async (item: FeatureMapItem, status: FeatureMapStatus) => {
      await fetch('/api/aletheia/feature-map', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: item.podMode, action: 'set_status', id: item.id, status }),
      });
      await loadFeatureMap(effectiveMapMode);
    },
    [effectiveMapMode, loadFeatureMap],
  );

  const dispatchScopedFeature = useCallback(
    async (template: SlotInTemplate, customGoal?: string) => {
      if (busyAction) return;
      sfx('select_confirm', 0.45);
      setBusyAction(`slot:${template.id}`);
      try {
        await fetch('/api/aletheia/factory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'dispatch',
            title: `[ARCH] ${template.label}`,
            description: customGoal || template.goalTemplate,
            labels: [template.podMode, 'architecture-slot', template.id],
            priority: 'high',
            executeNow: true,
          }),
        });
        await load();
      } finally {
        setBusyAction(null);
      }
    },
    [busyAction, load],
  );

  const addFeatureItem = useCallback(
    async (input: { title: string; summary: string; effort: 1 | 2 | 3 | 4 | 5; value: 1 | 2 | 3 | 4 | 5; goalPrompt: string }) => {
      await fetch('/api/aletheia/feature-map', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: effectiveMapMode, action: 'upsert', status: 'planned', ...input }),
      });
      await loadFeatureMap(effectiveMapMode);
    },
    [effectiveMapMode, loadFeatureMap],
  );

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 8000);
    const onRefresh = () => void load();
    window.addEventListener('jarvis:aletheia-factory-updated', onRefresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('jarvis:aletheia-factory-updated', onRefresh);
    };
  }, [load]);

  const runFactoryAction = useCallback(
    async (actionKey: string, payload: Record<string, unknown>) => {
      if (busyAction) return;
      sfx('click_sfx', 0.4);
      setBusyAction(actionKey);
      try {
        await fetch('/api/aletheia/factory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        await load();
      } finally {
        setBusyAction(null);
      }
    },
    [busyAction, load],
  );

  const templates = useMemo(
    () => (data?.specialists?.templates ?? []).filter((t) => t.enabled !== false),
    [data?.specialists?.templates],
  );
  const tasks = useMemo(() => data?.tasks ?? [], [data?.tasks]);
  const notifications = useMemo(() => data?.notifications ?? [], [data?.notifications]);
  const commsFeed = useMemo(() => data?.commsFeed ?? [], [data?.commsFeed]);

  const filteredTemplates = useMemo(
    () => (mode === 'all' ? templates : templates.filter((t) => t.mode === mode)),
    [templates, mode],
  );

  const visibleTasks = useMemo(() => {
    const base = mode === 'all'
      ? tasks
      : tasks.filter((t) => (t.labels ?? []).includes(mode) || (t.teamId || '').includes(mode));
    return [...base]
      .sort((a, b) => {
        const aActive = a.status === 'in-progress' || a.status === 'review' ? 0 : 1;
        const bActive = b.status === 'in-progress' || b.status === 'review' ? 0 : 1;
        if (aActive !== bActive) return aActive - bActive;
        return (a.stageOrder ?? 99) - (b.stageOrder ?? 99);
      })
      .slice(0, 6);
  }, [tasks, mode]);

  const runningCount = useMemo(
    () => tasks.filter((t) => t.status === 'in-progress' || t.run?.status === 'running').length,
    [tasks],
  );
  const reviewCount = useMemo(
    () => tasks.filter((t) => t.status === 'review').length,
    [tasks],
  );

  // Deterministic loop: if a Factory task tagged `feature:<mode>:<id>` finishes (`done`),
  // automatically flip the matching server Feature Map item to `unlocked`.
  useEffect(() => {
    if (!featureMap?.items.length || tasks.length === 0) return;
    const doneTags = new Set(
      tasks
        .filter((t) => t.status === 'done')
        .flatMap((t) => t.labels ?? [])
        .filter((l) => l.startsWith('feature:')),
    );
    if (doneTags.size === 0) return;
    for (const item of featureMap.items) {
      if (item.status !== 'unlocked' && doneTags.has(`feature:${item.podMode}:${item.id}`)) {
        void updateFeatureStatus(item, 'unlocked');
      }
    }
  }, [featureMap, tasks, updateFeatureStatus]);

  const sortedQuickWins = useMemo(() => {
    const rank = (s: FeatureMapStatus) => (s === 'in_progress' ? 0 : s === 'planned' ? 1 : s === 'locked' ? 2 : 3);
    return [...(featureMap?.items ?? [])].sort((a, b) => {
      const dr = rank(a.status) - rank(b.status);
      if (dr !== 0) return dr;
      return (b.value - b.effort) - (a.value - a.effort);
    });
  }, [featureMap]);

  return (
    <div className="flex h-full min-h-0 flex-col gap-2 text-[12px] text-[var(--jv-ink)]">
      {/* Header strip */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className="h-2 w-2 rounded-full shrink-0"
            style={{ background: data?.ok ? (runningCount > 0 ? 'var(--jv-warn)' : 'var(--jv-ok)') : 'var(--jv-bad)' }}
          />
          <span className="jv-readout truncate">
            {templates.length} AGENTS · {runningCount} LIVE · {reviewCount} REVIEW
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          {tab === 'pods' && (
            <button
              type="button"
              className="jv-btn sm"
              disabled={busyAction !== null}
              onClick={() => void runFactoryAction('clear_stale', { action: 'clear_stale' })}
            >
              {busyAction === 'clear_stale' ? 'Clearing…' : 'Clear Stale'}
            </button>
          )}

        {tab === 'comms' && (
            <button
              type="button"
              className="jv-btn sm"
              disabled={busyAction !== null || notifications.length === 0}
              onClick={() => void runFactoryAction('clear_comms', { action: 'clear_comms' })}
            >
              {busyAction === 'clear_comms' ? 'Clearing…' : 'Clear Comms'}
            </button>
          )}
          <button
            type="button"
            className="jv-btn sm"
            onClick={() => {
              sfx('click_sfx', 0.4);
              setExpandedOpen(true);
            }}
          >
            Topology
          </button>
          <button
            type="button"
            className="jv-btn sm"
            onClick={() => {
              sfx('click_sfx', 0.4);
              window.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { page: 'cockpit' } }));
            }}
          >
            Cockpit
          </button>
        </div>
      </div>

      {/* Mode filter + view tabs */}
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex flex-wrap gap-1">
          {MODE_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => { sfx('click_sfx', 0.35); setMode(opt.id); }}
              className="rounded px-1.5 py-0.5 font-mono text-[10px] transition"
              style={{
                background: mode === opt.id ? 'rgba(var(--accent-rgb), 0.24)' : 'rgba(255,255,255,0.05)',
                color: mode === opt.id ? 'rgb(var(--accent-rgb))' : 'var(--jv-faint)',
                border: `1px solid ${mode === opt.id ? 'rgba(var(--accent-rgb), 0.45)' : 'rgba(255,255,255,0.08)'}`,
              }}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-1">
          {(['graph', 'meta', 'pods', 'map', 'arch', 'comms', 'roster'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => { sfx('click_sfx', 0.35); setTab(t); }}
              className="rounded px-1.5 py-0.5 font-mono text-[10px] uppercase"
              style={{
                background: tab === t ? 'rgba(255,255,255,0.12)' : 'transparent',
                color: tab === t ? 'var(--jv-ink)' : 'var(--jv-faint)',
              }}
            >
              {t}
            </button>
          ))}
        </div>
      </div>

      {/* Body */}
      <div className="jv-scroll min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-1">
        {data && !data.ok && (
          <p className="text-[11.5px]" style={{ color: 'var(--jv-warn)' }}>
            {data.error || 'THEIA server offline'}
          </p>
        )}

        {tab === 'pods' && (
          visibleTasks.length === 0 ? (
            <p className="py-4 text-center text-[11.5px] text-[var(--jv-faint)]">
              No specialist tasks in this view. Launch a pod via Talk or Projects.
            </p>
          ) : (
            visibleTasks.map((t) => (
              <div
                key={t.id}
                className="rounded-lg border border-white/10 bg-black/25 px-2.5 py-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium text-[11.5px]">{t.title}</span>
                  <div className="flex items-center gap-1 shrink-0">
                    {(t.status === 'in-progress' || t.status === 'todo' || t.status === 'backlog' || t.status === 'review') && (
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => void runFactoryAction(`abort:${t.id}`, { action: 'abort', taskId: t.id })}
                        className="rounded border border-red-400/35 bg-red-500/15 px-1.5 py-0.5 font-mono text-[9px] text-red-200 hover:bg-red-500/25 disabled:opacity-40"
                      >
                        {busyAction === `abort:${t.id}` ? '…' : 'Abort'}
                      </button>
                    )}
                    <span className="jv-pill shrink-0 text-[9.5px]">{t.status}</span>
                  </div>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-[var(--jv-faint)]">
                  {t.stageId && <span>{t.stageId}</span>}
                  {t.model && <span>· {t.model.split('/').pop()}</span>}
                  {(t.labels ?? []).slice(0, 2).map((l) => (
                    <span key={l} className="rounded bg-white/5 px-1 text-[9.5px]">{l}</span>
                  ))}
                </div>
              </div>
            ))
          )
        )}

        {tab === 'graph' && (
          <SwarmTopologyView
            mode={mode}
            tasks={tasks}
            specialists={templates}
            notifications={notifications}
            commsFeed={commsFeed}
            telemetry={data?.telemetry}
            budget={data?.budget}
            status={data?.status}
            podPlans={data?.podPlans ?? []}
            compact
            busyAction={busyAction}
            onAction={runFactoryAction}
            onRefresh={() => void load()}
          />
        )}

        {tab === 'map' && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 px-0.5 font-mono text-[10px] text-[var(--jv-faint)]">
              <span>QUICK WINS · {effectiveMapMode.toUpperCase()}</span>
              <button
                type="button"
                className="jv-btn sm"
                onClick={() => { sfx('click_sfx', 0.4); setMatrixOpen(true); }}
              >
                5×5 Matrix
              </button>
            </div>
            {sortedQuickWins.length === 0 ? (
              <p className="py-4 text-center text-[11px] text-[var(--jv-faint)]">Loading server Feature Map…</p>
            ) : (
              sortedQuickWins.map((item) => (
                <div key={item.id} className="rounded-lg border border-white/10 bg-black/25 px-2.5 py-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <span className="mr-1.5 font-mono text-[10px] text-[var(--jv-faint)]">{item.code}</span>
                      <span className="font-medium text-[11.5px]">{item.title}</span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <span className="rounded bg-white/5 px-1 font-mono text-[9.5px] text-[var(--jv-faint)]">
                        V{item.value}/E{item.effort}
                      </span>
                      <span className="jv-pill text-[9px]">{item.status}</span>
                      {item.status !== 'unlocked' && (
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() => void dispatchFeatureItem(item)}
                          className="rounded border border-emerald-400/35 bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[9px] text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-40"
                        >
                          {busyAction === `fm:${item.id}` ? '…' : 'Dispatch'}
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="mt-0.5 line-clamp-1 text-[10.5px] text-[var(--jv-mist)]">{item.summary}</p>
                </div>
              ))
            )}
          </div>
        )}

        {tab === 'meta' && (
          <MetaFactoryView
            library={metaLibrary}
            loading={metaLoading}
            modeFilter={mode}
            compact
            onRefresh={() => void loadMetaFactory()}
            onOpenModal={() => setMetaOpen(true)}
          />
        )}

        {tab === 'arch' && (
          <ArchitectureMapView
            snapshot={archSnapshot}
            loading={archLoading}
            compact
            busyAction={busyAction}
            onRefresh={(force) => void loadArchitecture(Boolean(force))}
            onOpenBlueprint={() => setArchOpen(true)}
            onDispatchScopedFeature={(tpl, goal) => void dispatchScopedFeature(tpl, goal)}
          />
        )}

        {tab === 'comms' && (
          commsFeed.length === 0 && notifications.length === 0 ? (
            <p className="py-4 text-center text-[11.5px] text-[var(--jv-faint)]">No recent inter-agent tool calls or handoffs.</p>
          ) : (
            <>
              {commsFeed.slice(0, 10).map((c) => (
                <div key={c.id} className="rounded-lg border border-white/10 bg-black/30 px-2.5 py-1.5">
                  <div className="flex items-center justify-between gap-2 font-mono text-[10px]">
                    <span className="truncate" style={{ color: 'rgb(var(--accent-rgb))' }}>
                      {c.fromAgent} → {c.toAgent}
                    </span>
                    <span className="shrink-0 text-[9px] text-[var(--jv-faint)]">{c.kind} · {agoShort(c.ts)}</span>
                  </div>
                  <p className="mt-0.5 line-clamp-2 text-[10.5px] text-[var(--jv-mist)]">{c.summary}</p>
                </div>
              ))}
              {notifications.slice(0, 6).map((n) => (
                <div key={n.id} className="rounded-lg border border-white/10 bg-black/20 px-2.5 py-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[11px] font-medium text-[var(--jv-mist)]">
                      {n.agent || 'THEIA'} · {n.title}
                    </span>
                    <span className="font-mono text-[9.5px] text-[var(--jv-faint)]">{agoShort(n.ts)}</span>
                  </div>
                  {n.body && <p className="mt-0.5 line-clamp-2 text-[10.5px] text-[var(--jv-faint)]">{n.body}</p>}
                </div>
              ))}
            </>
          )
        )}

        {tab === 'roster' && (
          <div className="grid grid-cols-1 gap-1.5">
            {filteredTemplates.map((spec) => (
              <div key={spec.id} className="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-black/25 px-2.5 py-1.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <p className="truncate font-mono text-[11px] text-[var(--jv-ink)]">{spec.id}</p>
                    {spec.origin === 'dynamic' && (
                      <span className="shrink-0 rounded border border-cyan-400/40 bg-cyan-500/15 px-1 py-0.2 font-mono text-[8px] font-semibold text-cyan-200">
                        DYN
                      </span>
                    )}
                  </div>
                  <p className="truncate text-[10px] text-[var(--jv-faint)]">
                    {spec.mode} · {(spec.resolvedModel || spec.modelTier || 'worker').split('/').pop()}
                  </p>
                </div>
                <span className="jv-pill text-[9.5px]">{spec.modelTier || 'worker'}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {expandedOpen && typeof document !== 'undefined' && createPortal(
        <div
          className="fixed inset-0 z-[82] flex items-center justify-center p-4 jv-sans"
          style={{ background: 'rgba(2,4,10,0.68)', backdropFilter: 'blur(12px)', WebkitBackdropFilter: 'blur(12px)' }}
          role="dialog"
          aria-modal="true"
          aria-label="THEIA Swarm Topology"
        >
          <div className="jv-glass-strong flex max-h-[90vh] w-full max-w-[1120px] flex-col overflow-hidden text-[var(--jv-ink)]">
            <header className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-6 py-4">
              <div>
                <p className="jv-readout">THEIA SWARM TOPOLOGY &amp; COMMS</p>
                <h2 className="jv-title text-[20px] font-semibold">Connected Agent Team &amp; Shared plan.md Ledger</h2>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {MODE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => { sfx('click_sfx', 0.35); setMode(opt.id); }}
                    className="rounded px-2 py-1 font-mono text-[10.5px]"
                    style={{
                      background: mode === opt.id ? 'rgba(var(--accent-rgb), 0.24)' : 'rgba(255,255,255,0.05)',
                      color: mode === opt.id ? 'rgb(var(--accent-rgb))' : 'var(--jv-faint)',
                      border: `1px solid ${mode === opt.id ? 'rgba(var(--accent-rgb), 0.45)' : 'rgba(255,255,255,0.08)'}`,
                    }}
                  >
                    {opt.label}
                  </button>
                ))}
                <button
                  type="button"
                  className="jv-btn sm quiet"
                  onClick={() => { sfx('click', 0.4); setExpandedOpen(false); }}
                >
                  Close
                </button>
              </div>
            </header>
            <div className="jv-scroll min-h-0 flex-1 overflow-y-auto p-6">
              <SwarmTopologyView
                mode={mode}
                tasks={tasks}
                specialists={templates}
                notifications={notifications}
                commsFeed={commsFeed}
                telemetry={data?.telemetry}
                budget={data?.budget}
                status={data?.status}
                podPlans={data?.podPlans ?? []}
                busyAction={busyAction}
                onAction={runFactoryAction}
                onRefresh={() => void load()}
              />
            </div>
          </div>
        </div>,
        document.body,
      )}
      {metaOpen && typeof document !== 'undefined' && createPortal(
        <div
          className="fixed inset-0 z-[84] flex items-center justify-center p-4 jv-sans"
          style={{ background: 'rgba(2,4,10,0.72)', backdropFilter: 'blur(12px)', WebkitBackdropFilter: 'blur(12px)' }}
          role="dialog"
          aria-modal="true"
          aria-label="THEIA Meta-Factory Library"
        >
          <div className="jv-glass-strong flex max-h-[92vh] w-full max-w-[1140px] flex-col overflow-hidden text-[var(--jv-ink)]">
            <header className="flex items-center justify-between gap-3 border-b border-white/10 px-6 py-4">
              <div>
                <p className="jv-readout">ARCHIVE-AND-SPECIALIZE META-FACTORY</p>
                <h2 className="jv-title text-[19px] font-semibold">THEIA Versioned Factory Lineage &amp; G06 Changelogs</h2>
              </div>
              <button
                type="button"
                className="jv-btn sm quiet"
                onClick={() => { sfx('click', 0.4); setMetaOpen(false); }}
              >
                Close
              </button>
            </header>
            <div className="jv-scroll min-h-0 flex-1 overflow-y-auto p-6">
              <MetaFactoryView
                library={metaLibrary}
                loading={metaLoading}
                modeFilter={mode}
                onRefresh={() => void loadMetaFactory()}
              />
            </div>
          </div>
        </div>,
        document.body,
      )}
      {archOpen && typeof document !== 'undefined' && createPortal(
        <div
          className="fixed inset-0 z-[84] flex items-center justify-center p-4 jv-sans"
          style={{ background: 'rgba(2,4,10,0.72)', backdropFilter: 'blur(12px)', WebkitBackdropFilter: 'blur(12px)' }}
          role="dialog"
          aria-modal="true"
          aria-label="THEIA System Architecture Blueprint"
        >
          <div className="jv-glass-strong flex max-h-[92vh] w-full max-w-[1180px] flex-col overflow-hidden text-[var(--jv-ink)]">
            <header className="flex items-center justify-between gap-3 border-b border-white/10 px-6 py-4">
              <div>
                <p className="jv-readout">CODE-SCANNED ARCHITECTURE BLUEPRINT</p>
                <h2 className="jv-title text-[19px] font-semibold">THEIA Subsystems, Git Provenance &amp; Feature Slot-In Map</h2>
              </div>
              <button
                type="button"
                className="jv-btn sm quiet"
                onClick={() => { sfx('click', 0.4); setArchOpen(false); }}
              >
                Close
              </button>
            </header>
            <div className="jv-scroll min-h-0 flex-1 overflow-y-auto p-6">
              <ArchitectureMapView
                snapshot={archSnapshot}
                loading={archLoading}
                busyAction={busyAction}
                onRefresh={(force) => void loadArchitecture(Boolean(force))}
                onDispatchScopedFeature={(tpl, goal) => void dispatchScopedFeature(tpl, goal)}
              />
            </div>
          </div>
        </div>,
        document.body,
      )}
      {matrixOpen && featureMap && typeof document !== 'undefined' && createPortal(
        <div
          className="fixed inset-0 z-[83] flex items-center justify-center p-4 jv-sans"
          style={{ background: 'rgba(2,4,10,0.68)', backdropFilter: 'blur(12px)', WebkitBackdropFilter: 'blur(12px)' }}
          role="dialog"
          aria-modal="true"
          aria-label="THEIA Feature Map Matrix"
        >
          <div className="jv-glass-strong flex max-h-[90vh] w-full max-w-[1040px] flex-col overflow-hidden text-[var(--jv-ink)]">
            <header className="flex items-center justify-between gap-3 border-b border-white/10 px-6 py-4">
              <div>
                <p className="jv-readout">SERVER-SYNCED FEATURE MAP</p>
                <h2 className="jv-title text-[19px] font-semibold">Effort vs Value Matrix · {effectiveMapMode}</h2>
              </div>
              <button
                type="button"
                className="jv-btn sm quiet"
                onClick={() => { sfx('click', 0.4); setMatrixOpen(false); }}
              >
                Close
              </button>
            </header>
            <div className="jv-scroll min-h-0 flex-1 overflow-y-auto p-6">
              <FeatureMapMatrix
                title={`${effectiveMapMode.toUpperCase()} Feature Map`}
                subtitle="Synced with theia-server. Dispatched items auto-unlock when their Factory task completes."
                items={featureMap.items}
                levelCurrent={featureMap.levelCurrent}
                levelTotal={featureMap.levelTotal}
                busy={busyAction !== null}
                onDispatchFeature={(item) => void dispatchFeatureItem(item)}
                onSetStatus={(item, status) => void updateFeatureStatus(item, status)}
                onAddFeature={(input) => void addFeatureItem(input)}
              />
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
