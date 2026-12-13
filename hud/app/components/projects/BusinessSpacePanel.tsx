'use client';

/**
 * Business Space overlay bar/drawer inside an opened Business Project:
 * connects the local project folder to synced ALETHEIORAMA Vault files,
 * scoped THEIA Specialist Pods, persisted per-business Feature Map,
 * connected Swarm Topology view, and live Kanban pod dispatch with plan.md.
 */

import React, { useCallback, useEffect, useState } from 'react';
import type { ProjectBusinessBinding } from '../../lib/projects';
import type { FeatureMapItem, FeatureMapStatus } from '../../lib/server/featureMapStore';
import { sfx } from '../../lib/sfx';
import { FeatureMapMatrix } from '../aletheia/FeatureMapMatrix';
import {
  SwarmTopologyView,
  type TopologyBudget,
  type TopologyNotification,
  type TopologyPodPlanSummary,
  type TopologySpecialist,
  type TopologyStatus,
  type TopologyTask,
  type TopologyTelemetry,
} from '../aletheia/SwarmTopologyView';

interface BusinessContextPayload {
  ok: boolean;
  error?: string;
  notes?: Array<{ path?: string; title?: string; modifiedAt?: string }>;
  specialists?: Array<{ id: string; mode: string; resolvedModel?: string; modelTier?: string }>;
  tasks?: Array<{ id: string; title: string; status: string; stageId?: string; model?: string }>;
}

interface FeatureMapPayload {
  ok: boolean;
  levelCurrent?: number;
  levelTotal?: number;
  items?: FeatureMapItem[];
}

interface TeamPayload {
  ok: boolean;
  specialists?: { templates?: TopologySpecialist[] } | null;
  telemetry?: TopologyTelemetry | null;
  budget?: TopologyBudget | null;
  status?: TopologyStatus | null;
  podPlans?: TopologyPodPlanSummary[];
  tasks?: TopologyTask[];
  notifications?: TopologyNotification[];
}

export function BusinessSpacePanel({
  projectName,
  business,
}: {
  projectName: string;
  business: ProjectBusinessBinding;
}) {
  const [ctx, setCtx] = useState<BusinessContextPayload | null>(null);
  const [team, setTeam] = useState<TeamPayload | null>(null);
  const [featureMap, setFeatureMap] = useState<FeatureMapPayload | null>(null);
  const [expanded, setExpanded] = useState(true);
  const [subView, setSubView] = useState<'overview' | 'feature-map' | 'topology'>('overview');
  const [goal, setGoal] = useState('');
  const [launching, setLaunching] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const loadContext = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ mode: business.mode, vaultFolder: business.vaultFolder });
      const [ctxRes, fmRes, teamRes] = await Promise.all([
        fetch(`/api/aletheia/projects-context?${qs.toString()}`, { cache: 'no-store' }),
        fetch(`/api/aletheia/feature-map?mode=${encodeURIComponent(business.mode)}`, { cache: 'no-store' }).catch(() => null),
        fetch('/api/aletheia/team', { cache: 'no-store' }).catch(() => null),
      ]);
      const data = (await ctxRes.json()) as BusinessContextPayload;
      setCtx(data);
      if (fmRes?.ok) {
        const fmJson = (await fmRes.json()) as FeatureMapPayload;
        if (fmJson.ok) setFeatureMap(fmJson);
      }
      if (teamRes?.ok) {
        const teamJson = (await teamRes.json()) as TeamPayload;
        if (teamJson.ok) setTeam(teamJson);
      }
    } catch {
      setCtx({ ok: false, error: 'Server spine unreachable' });
    }
  }, [business.mode, business.vaultFolder]);

  useEffect(() => {
    void loadContext();
  }, [loadContext]);

  async function launchMission(cleanGoal: string, titleOverride?: string) {
    if (!cleanGoal || launching) return;
    setLaunching(true);
    setNotice(null);
    try {
      const res = await fetch('/api/aletheia/team', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          missionTitle: titleOverride || `${projectName}: ${cleanGoal.slice(0, 72)}`,
          goal: cleanGoal,
          mode: business.mode,
          stages: '3-stage',
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        podId?: string;
        planPath?: string;
        tasks?: Array<unknown>;
        error?: string;
      };
      if (!res.ok || !json.ok) {
        sfx('error', 0.4);
        setNotice({ ok: false, text: json.error || `Pod launch failed (HTTP ${res.status})` });
      } else {
        sfx('select_confirm', 0.5);
        setGoal('');
        setNotice({
          ok: true,
          text: `Launched ${json.tasks?.length ?? 3}-stage ${business.mode} pod (${json.podId})${json.planPath ? ' with hardcoded plan.md' : ''}.`,
        });
        await loadContext();
      }
    } catch (err) {
      sfx('error', 0.4);
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Pod launch failed' });
    } finally {
      setLaunching(false);
    }
  }

  async function handleFeatureStatus(item: FeatureMapItem, status: FeatureMapStatus) {
    const res = await fetch('/api/aletheia/feature-map', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: business.mode, action: 'set_status', id: item.id, status }),
    });
    const json = (await res.json()) as FeatureMapPayload;
    if (json.ok) setFeatureMap(json);
  }

  async function handleAddFeature(input: {
    title: string;
    summary: string;
    effort: 1 | 2 | 3 | 4 | 5;
    value: 1 | 2 | 3 | 4 | 5;
    goalPrompt: string;
  }) {
    const res = await fetch('/api/aletheia/feature-map', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: business.mode, action: 'upsert', ...input }),
    });
    const json = (await res.json()) as FeatureMapPayload;
    if (json.ok) setFeatureMap(json);
  }

  async function handleDispatchFeature(item: FeatureMapItem) {
    await handleFeatureStatus(item, 'in_progress');
    await launchMission(item.goalPrompt || item.summary, `${projectName} [${item.code}]: ${item.title}`);
    setSubView('topology');
  }

  return (
    <div className="pointer-events-auto border-b border-white/10 bg-[#070b14]/95 px-6 py-3 backdrop-blur-md">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="jv-pill">{business.podLabel}</span>
          <span className="font-mono text-[11px] text-[var(--jv-faint)]">
            Vault: {business.vaultFolder}/ ({ctx?.notes?.length ?? 0} notes) · {ctx?.specialists?.length ?? business.specialistIds.length} specialists · {ctx?.tasks?.length ?? 0} tasks
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {([
            { id: 'overview', label: 'Overview' },
            { id: 'feature-map', label: 'Feature Map' },
            { id: 'topology', label: 'Topology & plan.md' },
          ] as const).map((tab) => (
            <button
              key={tab.id}
              type="button"
              className="rounded px-2 py-1 font-mono text-[10.5px] transition"
              style={{
                background: subView === tab.id ? 'rgba(var(--accent-rgb), 0.24)' : 'rgba(255,255,255,0.05)',
                color: subView === tab.id ? 'rgb(var(--accent-rgb))' : 'var(--jv-faint)',
                border: `1px solid ${subView === tab.id ? 'rgba(var(--accent-rgb), 0.45)' : 'rgba(255,255,255,0.08)'}`,
              }}
              onClick={() => {
                sfx('click_sfx', 0.35);
                setExpanded(true);
                setSubView(tab.id);
              }}
            >
              {tab.label}
            </button>
          ))}
          <button
            type="button"
            className="jv-btn sm"
            onClick={() => { sfx('click_sfx', 0.4); void loadContext(); }}
          >
            Sync Spine
          </button>
          <button
            type="button"
            className="jv-btn sm"
            onClick={() => { sfx('click_sfx', 0.4); setExpanded((v) => !v); }}
          >
            {expanded ? 'Collapse Space' : 'Expand Space'}
          </button>
        </div>
      </div>

      {notice && (
        <p className="mt-2 text-[11.5px]" style={{ color: notice.ok ? 'var(--jv-ok)' : 'var(--jv-warn)' }}>
          {notice.text}
        </p>
      )}

      {expanded && subView === 'overview' && (
        <div className="mt-3 grid gap-3 lg:grid-cols-3">
          {/* Synced Obsidian Vault Notes */}
          <div className="rounded-xl border border-white/10 bg-black/30 p-3">
            <p className="jv-readout mb-1.5">Obsidian Context ({business.vaultFolder}/)</p>
            <div className="jv-scroll max-h-28 space-y-1 overflow-y-auto text-[11.5px]">
              {(ctx?.notes ?? []).length === 0 ? (
                <p className="text-[var(--jv-faint)]">No indexed notes in {business.vaultFolder}/ yet.</p>
              ) : (
                (ctx?.notes ?? []).slice(0, 8).map((n, idx) => (
                  <p key={n.path || idx} className="truncate font-mono text-[var(--jv-mist)]">
                    {n.path || n.title}
                  </p>
                ))
              )}
            </div>
          </div>

          {/* Scoped Specialists & Tasks */}
          <div className="rounded-xl border border-white/10 bg-black/30 p-3">
            <p className="jv-readout mb-1.5">Scoped Agents & Active Cards</p>
            <div className="flex flex-wrap gap-1">
              {(ctx?.specialists && ctx.specialists.length > 0
                ? ctx.specialists.map((s) => s.id)
                : business.specialistIds
              ).map((id) => (
                <span key={id} className="rounded border border-white/10 bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-[var(--jv-ink)]">
                  {id}
                </span>
              ))}
            </div>
            {(ctx?.tasks ?? []).slice(0, 3).map((t) => (
              <p key={t.id} className="mt-1.5 truncate text-[11px] text-[var(--jv-faint)]">
                [{t.status}] {t.title}
              </p>
            ))}
          </div>

          {/* Launch Business Specialist Pod */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void launchMission(goal.trim());
            }}
            className="flex flex-col justify-between rounded-xl border border-white/10 bg-black/30 p-3"
          >
            <div>
              <p className="jv-readout mb-1.5">Dispatch {business.mode} Specialist Team</p>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={goal}
                  onChange={(e) => setGoal(e.target.value)}
                  placeholder={`Mission brief for ${projectName} specialists…`}
                  className="jv-input min-w-0 flex-1 text-[12px]"
                />
                <button type="submit" className="jv-btn sm primary" disabled={launching || !goal.trim()}>
                  {launching ? 'Launching…' : 'Run Pod'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {expanded && subView === 'feature-map' && (
        <div className="mt-3">
          <FeatureMapMatrix
            title={`${projectName} · Feature Map`}
            subtitle="Prioritized by Effort (1–5) vs Value (1–5). Selecting a tile can directly launch a 3-stage Specialist Pod with hardcoded plan.md."
            items={featureMap?.items ?? []}
            levelCurrent={featureMap?.levelCurrent ?? 1}
            levelTotal={featureMap?.levelTotal ?? 4}
            busy={launching}
            onDispatchFeature={(item) => void handleDispatchFeature(item)}
            onSetStatus={(item, st) => void handleFeatureStatus(item, st)}
            onAddFeature={(inp) => void handleAddFeature(inp)}
          />
        </div>
      )}

      {expanded && subView === 'topology' && (
        <div className="mt-3">
          <SwarmTopologyView
            mode={business.mode}
            tasks={team?.tasks ?? []}
            specialists={(team?.specialists?.templates ?? []).filter((s) => s.mode === business.mode)}
            notifications={team?.notifications ?? []}
            telemetry={team?.telemetry}
            budget={team?.budget}
            status={team?.status}
            podPlans={team?.podPlans ?? []}
            onRefresh={() => void loadContext()}
          />
        </div>
      )}
    </div>
  );
}
