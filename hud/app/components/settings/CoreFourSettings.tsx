'use client';

/**
 * Settings → Core Four (CTMP): IndyDevDan left-rail harness control plane.
 * Unifies Context, Tools, Model & Prompt controls alongside live Traces & Evals,
 * Systemd Cron routines, Meta-Template inspection, Harness Feature Map, and Hotkeys.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { FeatureMapItem } from '../../lib/server/featureMapStore';
import { sfx } from '../../lib/sfx';
import { FeatureMapMatrix } from '../aletheia/FeatureMapMatrix';
import type { SettingsTab } from '../SettingsModal';

interface PromptBlock {
  id: string;
  label: string;
  category: 'core' | 'extension' | 'memory';
  path: string;
  bytes: number;
  estimatedTokens: number;
  content: string;
}

interface ConsolidationProposal {
  id: string;
  kind?: string;
  severity?: string;
  title?: string;
  status?: string;
  summary?: string;
  recommended_action?: string;
  targets?: string[];
}

interface SpecialistTemplateSummary {
  id: string;
  mode: string;
  role?: string;
  model_tier?: string;
  resolvedModel?: string;
  filesystem_access?: string;
  independent_of?: string | null;
  enabled?: boolean;
}

interface CronTimerSummary {
  unit: string;
  activates: string;
  nextAt: number | null;
  leftSec: number | null;
  lastAt: number | null;
  passedSec: number | null;
  active: boolean;
}

interface HarnessPayload {
  ok: boolean;
  origin?: string;
  error?: string;
  status?: {
    talkModel?: string;
    valueModel?: string;
    deepModel?: string;
    workerModel?: string;
    activeMode?: string;
    activeModel?: string;
    openRouterKeyMasked?: string;
    grokProhibited?: boolean;
    claudeProhibited?: boolean;
    jevEnabled?: boolean;
    jevModel?: string;
    services?: { durablePi?: string; voiceGpu?: string };
    pendingBriefingsCount?: number;
  } | null;
  overview?: {
    rules?: {
      bootReceipt?: { receipt_id?: string; total_files?: number; verified_at?: string };
    };
    skills?: { skills?: Array<{ id?: string; enabled?: boolean }> } | Array<unknown>;
    specialists?: { totalCount?: number; enabledCount?: number; templates?: SpecialistTemplateSummary[] };
    dream?: {
      last_successful_run_at?: string | null;
      runs_24h?: number;
      pending_count?: number;
      approved_count?: number;
      dismissed_count?: number;
    };
    dreamFactory?: {
      autonomy_level?: string;
      auto_promote_enabled?: boolean;
      constitution_boundary_locked?: boolean;
      soul_sha256_verified?: boolean;
      nightly_budget_cap_usd?: number;
      nightly_spend_usd?: number;
      runs_24h?: number;
      last_run?: {
        run_id?: string;
        timestamp?: string;
        verdict?: string;
        duration_ms?: number;
        summary?: string;
      };
      sim_ledger?: {
        total_entries?: number;
        accepted?: number;
        rejected?: number;
        reverted?: number;
        last_entry_at?: string;
      };
      models?: Record<string, string>;
    };
    consolidations?: {
      proposals?: ConsolidationProposal[];
    };
    telemetry?: {
      spendUsd?: number;
      dailySpendUsd?: number;
      tokensIn?: number;
      tokensOut?: number;
      tokensReasoning?: number;
      turns?: number;
      errors?: number;
      avgRunMs?: number;
      completedRunsCount?: number;
    };
    budget?: {
      dailyCapUsd?: number;
      perRunCapUsd?: number;
      dailySpentUsd?: number;
      dailyRemainingUsd?: number;
      dailyUtilizationPct?: number;
      callCount?: number;
      capReached?: boolean;
      securityLevel?: string;
      shellEnabled?: boolean;
    };
  } | null;
  promptBlocks?: {
    totalTokens?: number;
    blocks?: PromptBlock[];
  } | null;
  cron?: {
    ok?: boolean;
    timers?: CronTimerSummary[];
  } | null;
  metaTemplate?: {
    ok?: boolean;
    path?: string;
    content?: string;
  } | null;
}

type CoreSubTab =
  | 'models'
  | 'context'
  | 'tools'
  | 'traces'
  | 'cron'
  | 'feature-map'
  | 'hotkeys';

const SUB_TABS: Array<{ id: CoreSubTab; group: 'CORE FOUR' | 'OBSERVE & CONTROL'; label: string; badge: string }> = [
  { id: 'models', group: 'CORE FOUR', label: 'Overview & Models', badge: 'M' },
  { id: 'context', group: 'CORE FOUR', label: 'Context & Prompt', badge: 'C/P' },
  { id: 'tools', group: 'CORE FOUR', label: 'Tools & Specialists', badge: 'T' },
  { id: 'traces', group: 'OBSERVE & CONTROL', label: 'Traces & Evals', badge: 'O' },
  { id: 'cron', group: 'OBSERVE & CONTROL', label: 'Cron & Routines', badge: 'R' },
  { id: 'feature-map', group: 'OBSERVE & CONTROL', label: 'Feature Map', badge: 'E' },
  { id: 'hotkeys', group: 'OBSERVE & CONTROL', label: 'Hotkeys', badge: '?' },
];

function fmtCountdown(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec)) return '—';
  if (sec < 60) return `${sec}s`;
  const mins = Math.round(sec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = (mins / 60).toFixed(1);
  return `${hrs}h`;
}

export function CoreFourSettings({
  onJumpTab,
}: {
  onJumpTab: (tab: SettingsTab) => void;
}) {
  const [subTab, setSubTab] = useState<CoreSubTab>('models');
  const [data, setData] = useState<HarnessPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [dailyCapInput, setDailyCapInput] = useState('');
  const [perRunCapInput, setPerRunCapInput] = useState('');
  const [expandedBlock, setExpandedBlock] = useState<string | null>(null);
  const [showMetaTemplate, setShowMetaTemplate] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/aletheia/harness', { cache: 'no-store' });
      const payload = (await res.json()) as HarnessPayload;
      setData(payload);
      if (payload.overview?.budget) {
        if (typeof payload.overview.budget.dailyCapUsd === 'number') {
          setDailyCapInput(String(payload.overview.budget.dailyCapUsd));
        }
        if (typeof payload.overview.budget.perRunCapUsd === 'number') {
          setPerRunCapInput(String(payload.overview.budget.perRunCapUsd));
        }
      }
    } catch (err) {
      setData({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to reach THEIA server spine.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function saveBudget() {
    const daily = Number.parseFloat(dailyCapInput);
    const perRun = Number.parseFloat(perRunCapInput);
    if ((!Number.isFinite(daily) || daily <= 0) && (!Number.isFinite(perRun) || perRun <= 0)) {
      sfx('error', 0.4);
      setFeedback({ ok: false, text: 'Enter a positive USD amount for daily or per-run cap.' });
      return;
    }
    setBusyKey('budget');
    setFeedback(null);
    try {
      const res = await fetch('/api/aletheia/harness', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'budget',
          ...(Number.isFinite(daily) && daily > 0 ? { dailyCapUsd: daily } : {}),
          ...(Number.isFinite(perRun) && perRun > 0 ? { perRunCapUsd: perRun } : {}),
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        sfx('error', 0.4);
        setFeedback({ ok: false, text: json.error || `Budget update failed (HTTP ${res.status}).` });
      } else {
        sfx('select_confirm', 0.5);
        setFeedback({ ok: true, text: 'Server spend caps updated on theia-nerve.' });
        await load();
      }
    } catch (err) {
      sfx('error', 0.4);
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Budget update failed.' });
    } finally {
      setBusyKey(null);
    }
  }

  async function handleProposal(id: string, decision: 'stage_briefing' | 'dismiss') {
    setBusyKey(id);
    setFeedback(null);
    try {
      const res = await fetch('/api/aletheia/harness', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'consolidation', id, decision }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        sfx('error', 0.4);
        setFeedback({ ok: false, text: json.error || 'Failed to update consolidation proposal.' });
      } else {
        sfx('select_confirm', 0.5);
        setFeedback({
          ok: true,
          text: decision === 'stage_briefing'
            ? `Staged ${id} into Stop-Briefings for Gate A review.`
            : `Dismissed ${id}.`,
        });
        await load();
      }
    } catch (err) {
      sfx('error', 0.4);
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Proposal action failed.' });
    } finally {
      setBusyKey(null);
    }
  }

  async function compactMainThread() {
    setBusyKey('compact');
    setFeedback(null);
    try {
      const res = await fetch('/api/aletheia/harness', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'compact', sessionKey: 'agent:main:main' }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string; message?: string };
      if (!res.ok || json.ok === false) {
        sfx('error', 0.4);
        setFeedback({ ok: false, text: json.error || `Compaction failed (HTTP ${res.status}).` });
      } else {
        sfx('select_confirm', 0.5);
        setFeedback({ ok: true, text: json.message || 'Main server session compacted cleanly.' });
        await load();
      }
    } catch (err) {
      sfx('error', 0.4);
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Compaction failed.' });
    } finally {
      setBusyKey(null);
    }
  }

  async function triggerDreamDryRun() {
    setBusyKey('dream-dry-run');
    setFeedback(null);
    try {
      const res = await fetch('/api/aletheia/harness', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'trigger_dream' }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string; receipt?: { verdict?: string; summary?: string } };
      if (!res.ok || json.ok === false) {
        sfx('error', 0.4);
        setFeedback({ ok: false, text: json.error || `Dry-run failed (HTTP ${res.status}).` });
      } else {
        sfx('select_confirm', 0.5);
        setFeedback({ ok: true, text: json.receipt?.summary || `Dream Factory dry-run: ${json.receipt?.verdict || 'ok'}` });
        await load();
      }
    } catch (err) {
      sfx('error', 0.4);
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Dry-run failed.' });
    } finally {
      setBusyKey(null);
    }
  }

  const status = data?.status;
  const overview = data?.overview;
  const budget = overview?.budget;
  const dream = overview?.dream;
  const df = overview?.dreamFactory;
  const pendingProposals = (overview?.consolidations?.proposals ?? []).filter(
    (p) => (p.status || 'AI_PROPOSED').toUpperCase() === 'AI_PROPOSED',
  );
  const blocks = data?.promptBlocks?.blocks ?? [];
  const spendPct = Math.max(0, Math.min(100, Number(budget?.dailyUtilizationPct ?? 0)));
  const timers = data?.cron?.timers ?? [];
  const specialistTemplates = overview?.specialists?.templates ?? [];

  // System-wide THEIA harness Feature Map computed strictly from live capabilities
  const systemFeatures = useMemo<FeatureMapItem[]>(() => {
    const now = Date.now();
    const online = Boolean(data?.ok);
    const hasIndependent = specialistTemplates.some((s) => Boolean(s.independent_of));
    return [
      {
        id: 'sys-f1',
        code: 'F1',
        title: 'Spine Heartbeat',
        summary: 'Live tailnet link to theia-nerve OpenRouter router & memory spine.',
        effort: 1,
        value: 5,
        status: online ? 'unlocked' : 'locked',
        goalPrompt: '',
        podMode: 'dark-factory',
        updatedAt: now,
      },
      {
        id: 'sys-f2',
        code: 'F2',
        title: 'Banned Provider Veto',
        summary: 'Hard block preventing Grok/xAI and Claude/Anthropic models everywhere.',
        effort: 1,
        value: 5,
        status: status?.grokProhibited && status?.claudeProhibited ? 'unlocked' : 'planned',
        goalPrompt: '',
        podMode: 'dark-factory',
        updatedAt: now,
      },
      {
        id: 'sys-f3',
        code: 'F3',
        title: 'Hardcoded plan.md',
        summary: 'Shared pod plan.md + Windows sidecar update_plan checklist tracking.',
        effort: 2,
        value: 5,
        status: online ? 'unlocked' : 'planned',
        goalPrompt: '',
        podMode: 'dark-factory',
        updatedAt: now,
      },
      {
        id: 'sys-f4',
        code: 'F4',
        title: '3-Stage Compaction',
        summary: '60/75/85% automatic thread compaction + verbatim error preservation.',
        effort: 2,
        value: 4,
        status: online ? 'unlocked' : 'planned',
        goalPrompt: '',
        podMode: 'dark-factory',
        updatedAt: now,
      },
      {
        id: 'sys-f5',
        code: 'F5',
        title: 'Independent Verifiers',
        summary: 'Stage 3 read-only checker auditing diffs & primary citations.',
        effort: 3,
        value: 5,
        status: hasIndependent ? 'unlocked' : 'planned',
        goalPrompt: '',
        podMode: 'dark-factory',
        updatedAt: now,
      },
      {
        id: 'sys-f6',
        code: 'F6',
        title: 'Durable-Pi Coding Engine',
        summary: 'Native Windows & server durable-pi replacing legacy codex.exe.',
        effort: 3,
        value: 5,
        status: status?.services?.durablePi === 'ok' ? 'unlocked' : 'in_progress',
        goalPrompt: '',
        podMode: 'dark-factory',
        updatedAt: now,
      },
      {
        id: 'sys-f7',
        code: 'F7',
        title: 'Meta-Template Registry',
        summary: 'Zod-validated YAML specialist definitions across all 4 pods.',
        effort: 2,
        value: 4,
        status: data?.metaTemplate?.ok ? 'unlocked' : 'planned',
        goalPrompt: '',
        podMode: 'dark-factory',
        updatedAt: now,
      },
      {
        id: 'sys-f8',
        code: 'F8',
        title: 'Systemd Cron Routines',
        summary: 'Scheduled 12h Dreaming, Morning Brief, and Tradie Scout timers.',
        effort: 2,
        value: 3,
        status: timers.length > 0 ? 'unlocked' : 'planned',
        goalPrompt: '',
        podMode: 'dark-factory',
        updatedAt: now,
      },
      {
        id: 'sys-f9',
        code: 'F9',
        title: 'Dream Sim Ledger',
        summary: 'SQLite simulation evaluation & rollback audit ledger (L0 dry-run).',
        effort: 4,
        value: 4,
        status: (df?.sim_ledger?.total_entries ?? 0) > 0 ? 'unlocked' : 'planned',
        goalPrompt: '',
        podMode: 'dark-factory',
        updatedAt: now,
      },
      {
        id: 'sys-f10',
        code: 'F10',
        title: 'L3 Auto-Promote',
        summary: 'Autonomous L3 overnight promotion (explicitly held behind Gate A).',
        effort: 5,
        value: 5,
        status: df?.auto_promote_enabled ? 'in_progress' : 'locked',
        goalPrompt: '',
        podMode: 'dark-factory',
        updatedAt: now,
      },
    ];
  }, [data?.ok, data?.metaTemplate?.ok, status, specialistTemplates, timers.length, df]);

  const sysUnlocked = systemFeatures.filter((f) => f.status === 'unlocked').length;
  const sysLevel = Math.min(4, Math.max(1, Math.ceil((sysUnlocked / systemFeatures.length) * 4)));

  return (
    <div className="space-y-4">
      {/* Top Spine Bar */}
      <div className="jv-group">
        <div className="jv-row">
          <div className="min-w-0 flex-1">
            <p className="jv-row-title flex items-center gap-2">
              THEIA Server Spine
              <span className="jv-pill">
                {loading ? 'Checking…' : data?.ok ? 'Online' : 'Unreachable'}
              </span>
            </p>
            <p className="jv-row-desc truncate font-mono text-[11.5px]">
              {data?.origin || '127.0.0.1:30190'}
              {status?.openRouterKeyMasked ? ` · OpenRouter ${status.openRouterKeyMasked}` : ''}
            </p>
          </div>
          <button
            type="button"
            className="jv-btn sm"
            disabled={loading}
            onClick={() => {
              sfx('click_sfx', 0.4);
              void load();
            }}
          >
            {loading ? 'Syncing…' : 'Refresh'}
          </button>
        </div>
        {data?.error && !loading && (
          <div className="jv-row-stack">
            <p className="text-[12.5px]" style={{ color: 'var(--jv-warn)' }}>
              {data.error}
            </p>
          </div>
        )}
        {feedback && (
          <div className="jv-row-stack">
            <p className="text-[12.5px]" style={{ color: feedback.ok ? 'var(--jv-ok)' : 'var(--jv-warn)' }}>
              {feedback.text}
            </p>
          </div>
        )}
      </div>

      {/* IndyDevDan Left-Rail + Active View Container */}
      <div className="grid gap-4 md:grid-cols-[174px_1fr]">
        {/* Left Sub-Nav Rail */}
        <aside className="flex flex-row gap-1 overflow-x-auto rounded-xl border border-white/10 bg-black/25 p-2 md:flex-col md:overflow-visible">
          {(['CORE FOUR', 'OBSERVE & CONTROL'] as const).map((group) => (
            <div key={group} className="flex flex-row gap-1 md:flex-col">
              <p className="hidden px-2 pt-2 pb-1 font-mono text-[9.5px] tracking-[0.14em] text-[var(--jv-faint)] md:block">
                {group}
              </p>
              {SUB_TABS.filter((t) => t.group === group).map((tab) => {
                const active = subTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      sfx('click_sfx', 0.35);
                      setSubTab(tab.id);
                    }}
                    className="flex shrink-0 items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-[12px] transition"
                    style={{
                      background: active ? 'rgba(var(--accent-rgb), 0.18)' : 'transparent',
                      color: active ? 'var(--jv-ink)' : 'var(--jv-faint)',
                      border: `1px solid ${active ? 'rgba(var(--accent-rgb), 0.4)' : 'transparent'}`,
                    }}
                  >
                    <span className="truncate font-medium">{tab.label}</span>
                    <span className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[9.5px] text-[var(--jv-mist)]">
                      {tab.badge}
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
        </aside>

        {/* Right Active Sub-View */}
        <div className="min-w-0 space-y-5">
          {subTab === 'models' && (
            <section className="space-y-3">
              <p className="jv-section-title">M · Models, Routing Tiers &amp; Spend Caps</p>
              <div className="jv-group">
                <div className="jv-row">
                  <div className="min-w-0 flex-1">
                    <p className="jv-row-title">Active Server Routing Stack</p>
                    <p className="jv-row-desc font-mono text-[11.5px]">
                      Talk: {status?.talkModel || 'qwen/qwen4-35b-a3b'} · Deep: {status?.deepModel || 'qwen/qwen4-max'} · Worker:{' '}
                      {status?.workerModel || 'qwen/qwen4-max'} · Value: {status?.valueModel || 'z-ai/glm-5.3-flash'}
                    </p>
                  </div>
                  <span className="jv-pill">
                    {status?.grokProhibited && status?.claudeProhibited ? 'Grok/Claude Veto' : 'Policy Check'}
                  </span>
                </div>
                <div className="jv-row-stack">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="jv-row-title">Daily OpenRouter Spend</span>
                    <span className="jv-title text-[13px] tabular-nums" style={{ color: budget?.capReached ? 'var(--jv-warn)' : 'var(--jv-mist)' }}>
                      ${Number(budget?.dailySpentUsd ?? 0).toFixed(4)} / ${Number(budget?.dailyCapUsd ?? 5).toFixed(2)} ({spendPct.toFixed(1)}%)
                    </span>
                  </div>
                  <div className="jv-meter mt-2.5">
                    <span style={{ width: `${Math.max(2, spendPct)}%`, ...(budget?.capReached ? { background: 'var(--jv-warn)', boxShadow: 'none' } : {}) }} />
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-3">
                    <div>
                      <label className="mb-1 block text-[11.5px] text-[var(--jv-faint)]" htmlFor="ctmp-daily-cap">
                        Daily cap (USD)
                      </label>
                      <input
                        id="ctmp-daily-cap"
                        type="number"
                        step="0.25"
                        min="0.25"
                        value={dailyCapInput}
                        onChange={(e) => setDailyCapInput(e.target.value)}
                        className="jv-input font-mono text-[12.5px]"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11.5px] text-[var(--jv-faint)]" htmlFor="ctmp-run-cap">
                        Per-run cap (USD)
                      </label>
                      <input
                        id="ctmp-run-cap"
                        type="number"
                        step="0.05"
                        min="0.05"
                        value={perRunCapInput}
                        onChange={(e) => setPerRunCapInput(e.target.value)}
                        className="jv-input font-mono text-[12.5px]"
                      />
                    </div>
                  </div>
                  <div className="mt-3 flex items-center justify-between gap-3">
                    <p className="jv-row-desc">
                      {budget?.callCount ?? 0} calls today · {overview?.telemetry?.turns ?? 0} total server turns · {overview?.telemetry?.errors ?? 0} active errors
                    </p>
                    <button
                      type="button"
                      className="jv-btn sm primary"
                      disabled={busyKey === 'budget' || !data?.ok}
                      onClick={() => void saveBudget()}
                    >
                      {busyKey === 'budget' ? 'Saving…' : 'Update Caps'}
                    </button>
                  </div>
                </div>
              </div>
            </section>
          )}

          {subTab === 'context' && (
            <section className="space-y-5">
              <div>
                <p className="jv-section-title">C · Context, Compaction &amp; Dream Consolidations</p>
                <div className="jv-group">
                  <div className="jv-row">
                    <div className="min-w-0 flex-1">
                      <p className="jv-row-title">3-Stage Compaction &amp; Thread Sync</p>
                      <p className="jv-row-desc">
                        Auto-compacts at 60% / 75% / 85% with verbatim error preservation. Desktop Friday chats mirror automatically to Mobile threads.
                      </p>
                    </div>
                    <button
                      type="button"
                      className="jv-btn sm"
                      disabled={busyKey === 'compact' || !data?.ok}
                      onClick={() => {
                        sfx('click_sfx', 0.4);
                        void compactMainThread();
                      }}
                    >
                      {busyKey === 'compact' ? 'Compacting…' : 'Compact Main'}
                    </button>
                  </div>
                  <div className="jv-row">
                    <div className="min-w-0 flex-1">
                      <p className="jv-row-title">12h Dreaming Consolidation</p>
                      <p className="jv-row-desc">
                        Last run: {dream?.last_successful_run_at || 'Not recorded'} · {dream?.runs_24h ?? 0} runs/24h ·{' '}
                        {dream?.pending_count ?? 0} pending · {dream?.approved_count ?? 0} approved · {dream?.dismissed_count ?? 0} dismissed
                      </p>
                    </div>
                    <span className="jv-pill">{(dream?.pending_count ?? 0) === 0 ? 'Queue clear' : `${dream?.pending_count} pending`}</span>
                  </div>
                  {pendingProposals.map((p) => (
                    <div key={p.id} className="jv-row" style={{ alignItems: 'flex-start' }}>
                      <div className="min-w-0 flex-1">
                        <p className="jv-row-title flex items-center gap-2">
                          {p.title || p.id}
                          {p.severity && <span className="jv-pill">{p.severity}</span>}
                        </p>
                        {p.summary && <p className="jv-row-desc mt-1">{p.summary}</p>}
                      </div>
                      <div className="flex shrink-0 gap-2">
                        <button
                          type="button"
                          className="jv-btn sm primary"
                          disabled={busyKey === p.id}
                          onClick={() => void handleProposal(p.id, 'stage_briefing')}
                        >
                          Stage
                        </button>
                        <button
                          type="button"
                          className="jv-btn sm quiet"
                          disabled={busyKey === p.id}
                          onClick={() => void handleProposal(p.id, 'dismiss')}
                        >
                          Dismiss
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <p className="jv-section-title">
                  P · Prompt Blocks ({blocks.length} files · ~{data?.promptBlocks?.totalTokens ?? 0} tokens)
                </p>
                <div className="jv-group">
                  <div className="jv-row">
                    <div className="min-w-0 flex-1">
                      <p className="jv-row-title">Desktop Persona Prompt</p>
                      <p className="jv-row-desc">Standing instructions for local Voice &amp; Message live in Voice settings.</p>
                    </div>
                    <button
                      type="button"
                      className="jv-btn sm"
                      onClick={() => {
                        sfx('switch_interface', 0.4, 2);
                        onJumpTab('jarvis');
                      }}
                    >
                      Edit Voice Prompt
                    </button>
                  </div>
                  {blocks.map((b) => {
                    const isOpen = expandedBlock === b.id;
                    return (
                      <div key={b.id} className="jv-row-stack">
                        <div className="flex items-center justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <p className="jv-row-title flex items-center gap-2">
                              {b.label}
                              <span className="jv-pill">{b.id === 'SOUL.md' ? 'Constitution Locked' : b.category}</span>
                            </p>
                            <p className="jv-row-desc font-mono text-[11px]">
                              {b.id} · {b.bytes} bytes · ~{b.estimatedTokens} tok
                            </p>
                          </div>
                          <button
                            type="button"
                            className="jv-btn sm"
                            onClick={() => {
                              sfx('click_sfx', 0.4);
                              setExpandedBlock(isOpen ? null : b.id);
                            }}
                          >
                            {isOpen ? 'Hide' : 'Inspect'}
                          </button>
                        </div>
                        {isOpen && (
                          <pre
                            className="jv-scroll mt-3 max-h-56 overflow-auto whitespace-pre-wrap rounded-xl p-3 font-mono text-[11px] leading-relaxed text-[var(--jv-mist)]"
                            style={{ background: 'rgba(0,0,0,0.38)' }}
                          >
                            {b.content}
                          </pre>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </section>
          )}

          {subTab === 'tools' && (
            <section className="space-y-4">
              <p className="jv-section-title">T · Tools, Specialist Pods &amp; Meta-Template (UI-11)</p>
              <div className="jv-group">
                <div className="jv-row">
                  <div className="min-w-0 flex-1">
                    <p className="jv-row-title">Durable-Pi Dark Factory &amp; Jail</p>
                    <p className="jv-row-desc">
                      Worker backend: {status?.services?.durablePi || 'unknown'} · Security: {budget?.securityLevel || 'L3_DEV'} · Shell:{' '}
                      {budget?.shellEnabled ? 'enabled (bwrap worktrees)' : 'restricted'} · Independent post-run verifier active
                    </p>
                  </div>
                  <span className="jv-pill">{status?.services?.durablePi === 'ok' ? 'Ready' : 'Check server'}</span>
                </div>
                <div className="jv-row">
                  <div className="min-w-0 flex-1">
                    <p className="jv-row-title">Local Windows Abilities</p>
                    <p className="jv-row-desc">
                      Toggle built-in desktop &amp; MCP functions (`aletheia_dispatch_factory`, `coding_agent`, Voice tools).
                    </p>
                  </div>
                  <button
                    type="button"
                    className="jv-btn sm"
                    onClick={() => {
                      sfx('switch_interface', 0.4, 2);
                      onJumpTab('abilities');
                    }}
                  >
                    Open Abilities
                  </button>
                </div>
                <div className="jv-row-stack">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <p className="jv-row-title">Specialist Meta-Template (`specialist-meta-template.yaml`)</p>
                      <p className="jv-row-desc font-mono text-[11px]">
                        {data?.metaTemplate?.path || '/srv/aletheia/prompts/specialist-meta-template.yaml'} (read-only Gate A blueprint)
                      </p>
                    </div>
                    <button
                      type="button"
                      className="jv-btn sm"
                      onClick={() => { sfx('click_sfx', 0.35); setShowMetaTemplate((v) => !v); }}
                    >
                      {showMetaTemplate ? 'Hide YAML' : 'Inspect YAML'}
                    </button>
                  </div>
                  {showMetaTemplate && (
                    <pre
                      className="jv-scroll mt-3 max-h-56 overflow-auto whitespace-pre-wrap rounded-xl p-3 font-mono text-[11px] text-[var(--jv-mist)]"
                      style={{ background: 'rgba(0,0,0,0.42)' }}
                    >
                      {data?.metaTemplate?.content || 'Meta-template YAML unavailable.'}
                    </pre>
                  )}
                </div>
              </div>

              <div className="jv-group">
                <div className="jv-row-stack">
                  <p className="jv-row-title mb-2">
                    Registered YAML Specialists ({overview?.specialists?.enabledCount ?? specialistTemplates.length}/{overview?.specialists?.totalCount ?? specialistTemplates.length})
                  </p>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {specialistTemplates.map((sp) => (
                      <div key={sp.id} className="rounded-lg border border-white/10 bg-black/30 px-2.5 py-2">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="truncate font-mono text-[11px] font-semibold text-[var(--jv-ink)]">{sp.id}</span>
                          <span className="jv-pill text-[9.5px]">{sp.mode}</span>
                        </div>
                        <p className="mt-1 truncate font-mono text-[10px] text-[var(--jv-faint)]">
                          {(sp.resolvedModel || sp.model_tier || 'worker').split('/').pop()} · {sp.filesystem_access || 'read_only'}
                          {sp.independent_of ? ` · checks ${sp.independent_of}` : ''}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </section>
          )}

          {subTab === 'traces' && (
            <section className="space-y-4">
              <p className="jv-section-title">O · Traces, Token Telemetry &amp; Dream Factory Evals (UI-02 / UI-05)</p>
              <div className="grid gap-2.5 sm:grid-cols-4">
                {[
                  { label: 'Total Spend', val: `$${Number(overview?.telemetry?.spendUsd ?? 0).toFixed(4)}`, sub: `${budget?.callCount ?? 0} calls today` },
                  { label: 'Input / Out Tokens', val: `${Math.round(((overview?.telemetry?.tokensIn ?? 0) + (overview?.telemetry?.tokensOut ?? 0)) / 1000)}k`, sub: `${overview?.telemetry?.turns ?? 0} total turns` },
                  { label: 'Avg Pod Run', val: `${Math.round((overview?.telemetry?.avgRunMs ?? 0) / 1000)}s`, sub: `${overview?.telemetry?.completedRunsCount ?? 0} completed runs` },
                  { label: 'Errors / DLQ', val: String(overview?.telemetry?.errors ?? 0), sub: (overview?.telemetry?.errors ?? 0) === 0 ? 'All lanes clean' : 'Check Kanban DLQ' },
                ].map((stat) => (
                  <div key={stat.label} className="rounded-xl border border-white/10 bg-black/30 p-3">
                    <p className="jv-readout">{stat.label}</p>
                    <p className="mt-1 font-mono text-[18px] font-semibold text-[var(--jv-ink)]">{stat.val}</p>
                    <p className="mt-0.5 text-[10.5px] text-[var(--jv-faint)]">{stat.sub}</p>
                  </div>
                ))}
              </div>

              <div className="jv-group">
                <div className="jv-row">
                  <div className="min-w-0 flex-1">
                    <p className="jv-row-title flex items-center gap-2">
                      Dream Factory Simulation &amp; Eval Ledger
                      <span className="jv-pill">{df?.autonomy_level || 'L0'}</span>
                    </p>
                    <p className="jv-row-desc">
                      Sim Ledger entries: {df?.sim_ledger?.total_entries ?? 0} (accepted {df?.sim_ledger?.accepted ?? 0} · rejected {df?.sim_ledger?.rejected ?? 0} · reverted {df?.sim_ledger?.reverted ?? 0}) · SOUL SHA-256:{' '}
                      {df?.soul_sha256_verified ? 'Verified' : 'Check'}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="jv-btn sm primary"
                    disabled={busyKey === 'dream-dry-run' || !data?.ok}
                    onClick={() => void triggerDreamDryRun()}
                  >
                    {busyKey === 'dream-dry-run' ? 'Running…' : 'Run Eval Dry-Run'}
                  </button>
                </div>
                {df?.last_run && (
                  <div className="jv-row-stack">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-[11px] text-[var(--jv-ink)]">
                        Last Run: {df.last_run.run_id} ({df.last_run.verdict})
                      </span>
                      <span className="font-mono text-[10.5px] text-[var(--jv-faint)]">
                        {df.last_run.duration_ms ?? 0}ms · {df.last_run.timestamp}
                      </span>
                    </div>
                    {df.last_run.summary && <p className="jv-row-desc mt-1">{df.last_run.summary}</p>}
                  </div>
                )}
              </div>
            </section>
          )}

          {subTab === 'cron' && (
            <section className="space-y-4">
              <p className="jv-section-title">R · Scheduled Systemd Routines &amp; Timers (UI-05)</p>
              <div className="jv-group">
                {timers.length === 0 ? (
                  <div className="jv-row-stack">
                    <p className="jv-row-desc">No active `aletheia*` systemd timers reported by the spine.</p>
                  </div>
                ) : (
                  timers.map((tm) => (
                    <div key={tm.unit} className="jv-row">
                      <div className="min-w-0 flex-1">
                        <p className="jv-row-title font-mono text-[12px]">{tm.unit}</p>
                        <p className="jv-row-desc font-mono text-[11px]">
                          Activates: {tm.activates || '—'} · Next in {fmtCountdown(tm.leftSec)} · Last ran {fmtCountdown(tm.passedSec)} ago
                        </p>
                      </div>
                      <span className="jv-pill" style={{ color: tm.active ? 'var(--jv-ok)' : 'var(--jv-faint)' }}>
                        {tm.active ? 'Armed' : 'Idle'}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </section>
          )}

          {subTab === 'feature-map' && (
            <section className="space-y-3">
              <FeatureMapMatrix
                title="THEIA Core Harness · Feature Map (UI-04)"
                subtitle="Live capability status computed directly from active server telemetry, policy locks, and durable-pi engine health."
                items={systemFeatures}
                levelCurrent={sysLevel}
                levelTotal={4}
                readOnly
              />
            </section>
          )}

          {subTab === 'hotkeys' && (
            <section className="space-y-3">
              <p className="jv-section-title">Desktop &amp; Cockpit Keyboard Shortcuts (UI-05)</p>
              <div className="jv-group">
                {[
                  { keys: 'Ctrl + K / Cmd + K', desc: 'Open HUD Command Palette across pages, widgets, and actions' },
                  { keys: 'Escape', desc: 'Close active settings drawer, expanded topology modal, or overlay' },
                  { keys: 'Enter', desc: 'Send chat message in Message or Cockpit Talk pane' },
                  { keys: 'Shift + Enter', desc: 'Insert newline inside Message composer without sending' },
                  { keys: 'Ctrl + , / Cmd + ,', desc: 'Open THEIA Configuration & Core Four settings' },
                ].map((hk) => (
                  <div key={hk.keys} className="jv-row">
                    <span className="jv-row-desc flex-1">{hk.desc}</span>
                    <kbd className="rounded border border-white/15 bg-black/45 px-2 py-0.5 font-mono text-[11px] text-[var(--jv-ink)]">
                      {hk.keys}
                    </kbd>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
