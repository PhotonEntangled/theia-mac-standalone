import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Bot, Cpu, FileText, Radio, ShieldCheck, Users, Wrench, X } from 'lucide-react';
import type { KanbanTask } from './types';
import type { HarnessOverviewPayload } from '../harness/HarnessInspectorTabs';

interface NotificationItem {
  id: string;
  ts: number;
  kind: string;
  severity: 'info' | 'warn' | 'error';
  title: string;
  body?: string;
  taskId?: string;
  agent?: string;
  toAgent?: string;
  toolName?: string;
}

interface AgentTeamPanelProps {
  tasks: KanbanTask[];
  onSelectTask?: (task: KanbanTask) => void;
  initialOverview?: HarnessOverviewPayload | null;
  initialNotifications?: NotificationItem[] | null;
}

const MODE_LABELS: Record<string, string> = {
  all: 'All Modes',
  'dark-factory': 'Dark Factory',
  debby: 'Debby Research',
  kurzgesagt: 'Kurzgesagt Studio',
  'nz-tradies': 'NZ Tradies',
};

function formatTimeAgo(ts: number): string {
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.round(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  return `${hrs}h ago`;
}

export function AgentTeamPanel({
  tasks,
  onSelectTask,
  initialOverview = null,
  initialNotifications = null,
}: AgentTeamPanelProps) {
  const [overview, setOverview] = useState<HarnessOverviewPayload | null>(initialOverview);
  const [notifications, setNotifications] = useState<NotificationItem[]>(initialNotifications ?? []);
  const [modeFilter, setModeFilter] = useState<string>('all');
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [activePlanPodId, setActivePlanPodId] = useState<string | null>(null);
  const [podPlanContent, setPodPlanContent] = useState<string | null>(null);
  const [podPlanLoading, setPodPlanLoading] = useState(false);

  async function openPodPlan(podId: string) {
    if (activePlanPodId === podId) {
      setActivePlanPodId(null);
      return;
    }
    setActivePlanPodId(podId);
    setPodPlanLoading(true);
    setPodPlanContent(null);
    try {
      const res = await fetch(`/api/aletheia/pods/${encodeURIComponent(podId)}/plan`, { cache: 'no-store' });
      const json = (await res.json()) as { ok?: boolean; content?: string; error?: string };
      setPodPlanContent(json.ok && json.content ? json.content : json.error || 'plan.md unavailable');
    } catch {
      setPodPlanContent('Unable to fetch pod plan.md');
    } finally {
      setPodPlanLoading(false);
    }
  }

  useEffect(() => {
    if (initialOverview && initialNotifications) return;
    let active = true;
    const load = async () => {
      try {
        const [ovRes, notifRes, commsRes] = await Promise.all([
          fetch('/api/aletheia/harness/overview', { cache: 'no-store' }),
          fetch('/api/aletheia/notifications?limit=40', { cache: 'no-store' }),
          fetch('/api/aletheia/team/comms?limit=40', { cache: 'no-store' }),
        ]);
        const ovJson = (await ovRes.json().catch(() => null)) as HarnessOverviewPayload | null;
        const notifJson = (await notifRes.json().catch(() => null)) as { items?: NotificationItem[] } | null;
        const commsJson = (await commsRes.json().catch(() => null)) as {
          items?: Array<{ id: string; ts: number; kind: string; fromAgent: string; toAgent: string; toolName?: string; summary: string; taskId?: string }>;
        } | null;
        if (!active) return;
        if (ovJson?.ok) setOverview(ovJson);
        const mappedComms: NotificationItem[] = Array.isArray(commsJson?.items)
          ? commsJson.items.map((c) => ({
              id: c.id,
              ts: c.ts,
              kind: c.kind,
              severity: c.kind === 'error' ? 'error' : 'info',
              title: `${c.fromAgent} -> ${c.toAgent}`,
              body: c.summary,
              taskId: c.taskId,
              agent: c.fromAgent,
              toAgent: c.toAgent,
              toolName: c.toolName,
            }))
          : [];
        const baseNotifs = Array.isArray(notifJson?.items) ? notifJson.items : [];
        const merged = [...mappedComms, ...baseNotifs].sort((a, b) => (b.ts || 0) - (a.ts || 0));
        setNotifications(merged);
      } catch {
        // Keep last snapshot when temporarily offline
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 6000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [initialOverview, initialNotifications]);

  const templates = useMemo(() => overview?.specialists?.templates ?? [], [overview]);
  const filteredSpecialists = useMemo(
    () => (modeFilter === 'all' ? templates : templates.filter((t) => t.mode === modeFilter)),
    [templates, modeFilter],
  );

  // Map live active or review tasks onto specialists by label or assignee
  const tasksBySpecialist = useMemo(() => {
    const map = new Map<string, KanbanTask[]>();
    for (const task of tasks) {
      const candidates = [...(task.labels ?? []), task.assignee || '']
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      for (const spec of templates) {
        if (candidates.includes(spec.id.toLowerCase())) {
          map.set(spec.id, [...(map.get(spec.id) ?? []), task]);
        }
      }
    }
    return map;
  }, [tasks, templates]);

  // Inter-agent communication & handoff stream (F33 Agent Chat Rooms style)
  const commsFeed = useMemo(() => {
    const filtered = selectedAgentId
      ? notifications.filter(
          (n) =>
            (n.agent || '').toLowerCase() === selectedAgentId.toLowerCase() ||
            (n.body || '').toLowerCase().includes(selectedAgentId.toLowerCase()) ||
            n.title.toLowerCase().includes(selectedAgentId.toLowerCase()),
        )
      : notifications;
    return filtered.slice(0, 30);
  }, [notifications, selectedAgentId]);

  const activeWorkersCount = useMemo(
    () => tasks.filter((t) => t.status === 'in-progress' || t.status === 'running' || t.run?.status === 'running').length,
    [tasks],
  );
  const reviewTasksCount = useMemo(
    () => tasks.filter((t) => t.status === 'review').length,
    [tasks],
  );

  return (
    <div
      data-testid="agent-team-panel"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#050a0f] text-slate-100"
    >
      {/* Top Team Presence Strip (IndyDevDan v4/v5 Lead + Roster Pill Strip) */}
      {/* Animated Holographic Stage Pipeline Strip */}
      <div className="theia-holo-glass border-b px-4 py-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-mono text-[0.68rem] text-slate-200">
            <span className="rounded border border-[rgba(var(--accent-rgb,34,211,238),0.4)] bg-[rgba(var(--accent-rgb,34,211,238),0.14)] px-2 py-0.5 font-semibold">
              STAGE 1 · PLAN &amp; RESEARCH
            </span>
            <svg width="36" height="12" viewBox="0 0 36 12" aria-hidden="true">
              <line
                x1="2"
                y1="6"
                x2="34"
                y2="6"
                stroke={activeWorkersCount > 0 ? 'rgb(var(--accent-rgb, 34, 211, 238))' : 'rgba(148, 163, 184, 0.28)'}
                strokeWidth="1.5"
                strokeDasharray={activeWorkersCount > 0 ? '4 4' : undefined}
                className={activeWorkersCount > 0 ? 'theia-beam-flow' : undefined}
              />
            </svg>
            <span className="rounded border border-[rgba(var(--accent-rgb,34,211,238),0.3)] bg-black/30 px-2 py-0.5">
              STAGE 2 · BUILD / AUDIT
            </span>
            <svg width="36" height="12" viewBox="0 0 36 12" aria-hidden="true">
              <line
                x1="2"
                y1="6"
                x2="34"
                y2="6"
                stroke={activeWorkersCount > 0 ? 'rgb(var(--accent-rgb, 34, 211, 238))' : 'rgba(148, 163, 184, 0.28)'}
                strokeWidth="1.5"
                strokeDasharray={activeWorkersCount > 0 ? '4 4' : undefined}
                className={activeWorkersCount > 0 ? 'theia-beam-flow' : undefined}
              />
            </svg>
            <span className="rounded border border-emerald-400/35 bg-emerald-500/10 px-2 py-0.5 text-emerald-200">
              STAGE 3 · VERIFY &amp; GATE A
            </span>
          </div>
          <span className="font-mono text-[0.64rem] text-slate-400">
            Animated Swarm Flow · Vault RO Mounted
          </span>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[rgba(var(--accent-rgb,34,211,238),0.2)] theia-holo-glass bg-transparent/90 px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-md border border-cyan-400/45 bg-cyan-500/20 px-2.5 py-1 font-mono text-[0.72rem] font-semibold text-cyan-100">
            <Bot className="h-3.5 w-3.5 text-cyan-300" />
            <span>LEAD: THEIA Coordinator</span>
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-md border border-cyan-500/25 bg-[#07111c] px-2.5 py-1 font-mono text-[0.7rem] text-cyan-200">
            <Users className="h-3.5 w-3.5 text-cyan-400" />
            <span>{overview?.specialists?.enabledCount ?? templates.length}/{overview?.specialists?.totalCount ?? templates.length} Specialists Enabled</span>
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-400/30 bg-emerald-500/10 px-2 py-1 font-mono text-[0.68rem] text-emerald-300">
            <Radio className={`h-3 w-3 ${activeWorkersCount > 0 ? 'animate-pulse' : ''}`} />
            <span>{activeWorkersCount} Running · {reviewTasksCount} Review</span>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {(['all', 'dark-factory', 'debby', 'kurzgesagt', 'nz-tradies'] as const).map((m) => (
            <button
              key={m}
              type="button"
              data-testid={`team-mode-${m}`}
              onClick={() => setModeFilter(m)}
              className={`cursor-pointer rounded-md border px-2 py-1 font-mono text-[0.68rem] transition-colors ${
                modeFilter === m
                  ? 'border-cyan-400/50 bg-cyan-500/20 text-cyan-100'
                  : 'border-cyan-500/15 bg-[#07111c] text-slate-400 hover:text-cyan-100'
              }`}
            >
              {MODE_LABELS[m]}
            </button>
          ))}
        </div>
      </div>

      {/* Main Split: Left Roster Cards | Right Inter-Agent Comms & Handoffs */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-0 overflow-hidden lg:grid-cols-12">
        {/* Left: Specialist Subagent Cards */}
        <section className="min-h-0 overflow-y-auto border-b border-cyan-500/15 p-4 lg:col-span-7 lg:border-b-0 lg:border-r">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="font-mono text-xs font-semibold uppercase tracking-[0.14em] text-cyan-200">
              Specialist Agent Roster ({filteredSpecialists.length})
            </h3>
            {selectedAgentId && (
              <button
                type="button"
                onClick={() => setSelectedAgentId(null)}
                className="cursor-pointer font-mono text-[0.68rem] text-cyan-300 hover:underline"
              >
                Show all comms
              </button>
            )}
          </div>

          {filteredSpecialists.length === 0 ? (
            <div className="rounded-xl border theia-holo-card p-6 text-center font-mono text-xs text-slate-400">
              Loading specialist roster...
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {filteredSpecialists.map((spec) => {
                const assigned = tasksBySpecialist.get(spec.id) ?? [];
                const isRunning = assigned.some((t) => t.status === 'running' || t.run?.status === 'running');
                const isSelected = selectedAgentId === spec.id;
                return (
                  <div
                    key={spec.id}
                    data-testid={`team-agent-${spec.id}`}
                    onClick={() => setSelectedAgentId(isSelected ? null : spec.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedAgentId(isSelected ? null : spec.id);
                      }
                    }}
                    className={`cursor-pointer rounded-xl border p-3 transition-all ${
                      isSelected
                        ? 'border-cyan-400/60 bg-cyan-500/12 shadow-[0_0_16px_rgba(34,211,238,0.16)]'
                        : 'theia-holo-card hover:border-cyan-400/40'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`h-2 w-2 shrink-0 rounded-full ${
                              isRunning
                                ? 'animate-pulse bg-cyan-400 shadow-[0_0_8px_rgba(34,211,238,0.9)]'
                                : spec.enabled
                                  ? 'bg-emerald-400'
                                  : 'bg-slate-600'
                            }`}
                          />
                          <span className="truncate font-mono text-[0.76rem] font-semibold text-cyan-100">
                            {spec.id}
                          </span>
                        </div>
                        <div className="mt-1 line-clamp-2 text-[0.74rem] text-slate-300">
                          {spec.role}
                        </div>
                      </div>
                      <span className="shrink-0 rounded border border-cyan-500/25 theia-holo-glass bg-transparent px-1.5 py-0.5 font-mono text-[0.62rem] uppercase text-cyan-300">
                        {spec.model_tier}
                      </span>
                    </div>

                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5 font-mono text-[0.64rem] text-slate-400">
                      <span className="inline-flex items-center gap-1 rounded border border-cyan-500/15 theia-holo-glass bg-transparent px-1.5 py-0.5">
                        <Cpu className="h-3 w-3 text-cyan-400/80" />
                        {spec.resolvedModel.split('/').pop()}
                      </span>
                      <span className="inline-flex items-center gap-1 rounded border border-cyan-500/15 theia-holo-glass bg-transparent px-1.5 py-0.5">
                        <Wrench className="h-3 w-3 text-cyan-400/80" />
                        {spec.allowed_tools.length} tools · {spec.filesystem_access}
                      </span>
                      {spec.independent_of && (
                        <span className="inline-flex items-center gap-1 rounded border border-emerald-400/30 bg-emerald-500/10 px-1.5 py-0.5 text-emerald-300">
                          <ShieldCheck className="h-3 w-3" />
                          verifies {spec.independent_of}
                        </span>
                      )}
                    </div>

                    {assigned.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1 border-t border-cyan-500/15 pt-2">
                        {assigned.slice(0, 2).map((t) => (
                          <div key={t.id} className="flex max-w-full items-center gap-1">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onSelectTask?.(t);
                              }}
                              className="cursor-pointer truncate rounded border border-cyan-400/30 bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[0.64rem] text-cyan-200 hover:bg-cyan-500/20"
                            >
                              {t.status.toUpperCase()}: {t.title}
                            </button>
                            {t.podId && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void openPodPlan(t.podId!);
                                }}
                                title="Inspect hardcoded pod plan.md"
                                className="inline-flex cursor-pointer items-center gap-0.5 rounded border border-emerald-400/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[0.62rem] text-emerald-200 hover:bg-emerald-500/20"
                              >
                                <FileText className="h-2.5 w-2.5" />
                                plan.md
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Right: Inter-Agent Comms & Dispatch Handoff Feed */}
        <section className="flex min-h-0 flex-col overflow-hidden theia-holo-glass bg-transparent lg:col-span-5">
          <div className="flex items-center justify-between border-b border-cyan-500/15 px-4 py-2.5">
            <h3 className="font-mono text-xs font-semibold uppercase tracking-[0.14em] text-cyan-200">
              Agent Team Comms &amp; Handoffs
            </h3>
            <span className="font-mono text-[0.66rem] text-slate-400">
              {commsFeed.length} events
            </span>
          </div>

          <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-4">
            {commsFeed.length === 0 ? (
              <div className="rounded-xl border theia-holo-card p-5 text-center font-mono text-xs text-slate-400">
                No recent agent handoff events for this filter yet.
              </div>
            ) : (
              commsFeed.map((ev) => {
                const sender = ev.agent || 'THEIA Lead';
                const isAlert = ev.severity === 'error' || ev.kind === 'briefing_created';
                return (
                  <div
                    key={ev.id}
                    data-testid={`team-comm-${ev.id}`}
                    className={`rounded-xl border p-3 ${
                      isAlert
                        ? 'border-amber-400/40 bg-amber-500/10'
                        : 'theia-holo-card'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1 font-mono text-[0.66rem]">
                      <div className="flex items-center gap-1.5 text-cyan-200">
                        <span className="rounded bg-cyan-500/20 px-1.5 py-0.5 font-semibold">
                          {sender}
                        </span>
                        <ArrowRight className="h-3 w-3 text-cyan-400/70" />
                        <span className="text-slate-300">
                          {ev.toAgent || (ev.kind === 'task_dispatched' ? 'Worker' : 'Lead / Operator')}
                        </span>
                      </div>
                      <span className="text-slate-500">{formatTimeAgo(ev.ts)}</span>
                    </div>
                    <div className="mt-1.5 text-[0.78rem] font-medium text-slate-100">
                      {ev.title}
                    </div>
                    {ev.body && (
                      <div className="mt-1 line-clamp-3 font-mono text-[0.7rem] text-slate-400">
                        {ev.body}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </section>
      </div>
      {activePlanPodId && (
        <div className="border-t border-cyan-500/25 theia-holo-glass bg-transparent px-4 py-3">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="font-mono text-[0.7rem] font-semibold text-emerald-300">
              HARDCODED POD ARTIFACT · {activePlanPodId}/plan.md
            </span>
            <button
              type="button"
              onClick={() => setActivePlanPodId(null)}
              className="inline-flex cursor-pointer items-center gap-1 rounded border border-cyan-500/25 px-1.5 py-0.5 font-mono text-[0.64rem] text-slate-300 hover:text-white"
            >
              <X className="h-3 w-3" />
              Close
            </button>
          </div>
          <pre className="max-h-44 overflow-auto whitespace-pre-wrap rounded-lg border theia-holo-card p-2.5 font-mono text-[0.68rem] leading-relaxed text-slate-200">
            {podPlanLoading ? 'Loading plan.md...' : podPlanContent}
          </pre>
        </div>
      )}
    </div>
  );
}
