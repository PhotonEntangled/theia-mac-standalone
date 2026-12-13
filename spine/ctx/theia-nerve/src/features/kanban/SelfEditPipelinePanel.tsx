import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Code2,
  GitBranch,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  XCircle,
} from 'lucide-react';

export interface SelfEditStageRecord {
  key: string;
  label: string;
  status: 'pending' | 'running' | 'passed' | 'failed' | 'skipped' | 'awaiting_gate_a';
  detail?: string;
  updatedAt?: number;
}

export interface CheckReceipt {
  command: string;
  exitCode: number;
  durationMs: number;
  outputTail: string;
}

export interface SelfEditRun {
  id: string;
  goal: string;
  targetFiles: string[];
  specialistId: string;
  repoDir: string;
  baseBranch: string;
  baseCommitSha: string;
  branch: string;
  worktreePath: string;
  status:
    | 'draft'
    | 'worktree_ready'
    | 'verifying'
    | 'debug_needed'
    | 'awaiting_gate_a'
    | 'promoted'
    | 'rolled_back'
    | 'rejected'
    | 'blocked'
    | 'bail_out';
  stages: SelfEditStageRecord[];
  debugAttempts: number;
  maxDebugAttempts: number;
  diffStat: string;
  changedFiles: string[];
  diffPreview: string;
  checks: {
    tsc?: CheckReceipt;
    vitest?: CheckReceipt;
    build?: CheckReceipt;
  };
  review?: {
    reviewer: string;
    score: number;
    band: string;
    summary: string;
    findings: string[];
    approved: boolean;
  };
  bailOut?: {
    reason: string;
    couldNotVerify: string[];
    whatWouldUnblockMe: string[];
  };
  promotion?: {
    prePromoteSha: string;
    promotedSha?: string;
    healthStatus?: number;
    soulVerified?: boolean;
    rolledBack?: boolean;
    error?: string;
  };
  createdAt: number;
  updatedAt: number;
}

function statusPillTone(status: SelfEditRun['status']): string {
  switch (status) {
    case 'awaiting_gate_a':
      return 'border-amber-400/50 bg-amber-500/15 text-amber-200';
    case 'promoted':
      return 'border-emerald-400/50 bg-emerald-500/15 text-emerald-200';
    case 'debug_needed':
    case 'verifying':
    case 'worktree_ready':
      return 'border-cyan-400/50 bg-cyan-500/15 text-cyan-200';
    case 'bail_out':
    case 'blocked':
    case 'rolled_back':
    case 'rejected':
      return 'border-[#dc2626]/50 bg-[#dc2626]/15 text-[#fca5a5]';
    default:
      return 'border-slate-500/40 bg-slate-800/40 text-slate-300';
  }
}

function stageIcon(status: SelfEditStageRecord['status']) {
  switch (status) {
    case 'passed':
      return <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />;
    case 'failed':
      return <XCircle className="h-3.5 w-3.5 shrink-0 text-[#ef4444]" />;
    case 'awaiting_gate_a':
      return <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-400" />;
    case 'running':
      return <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin text-cyan-400" />;
    default:
      return <Clock className="h-3.5 w-3.5 shrink-0 text-slate-500" />;
  }
}

export function SelfEditPipelinePanel({
  initialRuns,
}: {
  initialRuns?: SelfEditRun[];
} = {}) {
  const [runs, setRuns] = useState<SelfEditRun[]>(initialRuns ?? []);
  const [selectedId, setSelectedId] = useState<string | null>(initialRuns?.[0]?.id ?? null);
  const [goal, setGoal] = useState('');
  const [targetFilesRaw, setTargetFilesRaw] = useState('');
  const [specialistId, setSpecialistId] = useState('backend-api-specialist');
  const [testPattern, setTestPattern] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadRuns = useCallback(async () => {
    try {
      const res = await fetch('/api/aletheia/self-edit/runs', { cache: 'no-store' });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; runs?: SelfEditRun[] } | null;
      if (data?.ok && Array.isArray(data.runs)) {
        setRuns(data.runs);
        setSelectedId((prev) => prev ?? data.runs![0]?.id ?? null);
      }
    } catch {
      // Keep last known snapshot
    }
  }, []);

  useEffect(() => {
    if (initialRuns) return;
    void loadRuns();
    const timer = window.setInterval(() => void loadRuns(), 8000);
    return () => window.clearInterval(timer);
  }, [initialRuns, loadRuns]);

  const activeRun = runs.find((r) => r.id === selectedId) ?? runs[0] ?? null;

  const updateRunInList = (updated: SelfEditRun) => {
    setRuns((prev) => {
      const idx = prev.findIndex((r) => r.id === updated.id);
      if (idx === -1) return [updated, ...prev];
      const next = [...prev];
      next[idx] = updated;
      return next;
    });
    setSelectedId(updated.id);
  };

  const handleLaunch = async () => {
    if (goal.trim().length < 4 || busyAction) return;
    setBusyAction('launch');
    setErrorMsg(null);
    try {
      const targetFiles = targetFilesRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await fetch('/api/aletheia/self-edit/runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ goal: goal.trim(), targetFiles, specialistId }),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; run?: SelfEditRun; error?: string } | null;
      if (!res.ok || !data?.run) {
        setErrorMsg(data?.error || `Failed to launch run (${res.status})`);
      } else {
        setGoal('');
        setTargetFilesRaw('');
        updateRunInList(data.run);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleVerify = async (runId: string) => {
    if (busyAction) return;
    setBusyAction('verify');
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/aletheia/self-edit/runs/${encodeURIComponent(runId)}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(testPattern.trim() ? { testPattern: testPattern.trim() } : {}),
        }),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; run?: SelfEditRun; error?: string } | null;
      if (!res.ok || !data?.run) {
        setErrorMsg(data?.error || `Verify failed (${res.status})`);
      } else {
        updateRunInList(data.run);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handlePromote = async (runId: string) => {
    if (busyAction) return;
    setBusyAction('promote');
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/aletheia/self-edit/runs/${encodeURIComponent(runId)}/promote`, {
        method: 'POST',
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; run?: SelfEditRun; error?: string } | null;
      if (!res.ok || !data?.run) {
        setErrorMsg(data?.error || `Promote failed (${res.status})`);
      } else {
        updateRunInList(data.run);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleReject = async (runId: string) => {
    if (busyAction) return;
    setBusyAction('reject');
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/aletheia/self-edit/runs/${encodeURIComponent(runId)}/reject`, {
        method: 'POST',
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; run?: SelfEditRun; error?: string } | null;
      if (!res.ok || !data?.run) {
        setErrorMsg(data?.error || `Reject failed (${res.status})`);
      } else {
        updateRunInList(data.run);
      }
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div
      data-testid="self-edit-pipeline-panel"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#050a0f] text-slate-100"
    >
      {/* Top Launcher Bar (Mobile & Desktop responsive) */}
      <div className="border-b border-cyan-500/20 bg-[#040910] p-3 sm:px-4 sm:py-3">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
          <div className="flex items-center gap-2">
            <GitBranch className="h-4 w-4 text-cyan-400" />
            <span className="font-mono text-xs font-semibold uppercase tracking-[0.14em] text-cyan-100">
              Deterministic Harness Self-Edit Pipeline
            </span>
          </div>
          <span className="rounded border border-emerald-400/35 bg-emerald-500/10 px-2 py-0.5 font-mono text-[0.65rem] text-emerald-300">
            Isolated Worktree Â· SOUL.md Locked Â· Auto-Rollback
          </span>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
          <input
            type="text"
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            placeholder="Describe harness fix or upgrade (e.g. Fix telemetry parser edge case)..."
            aria-label="Self-edit goal"
            className="rounded-lg border border-cyan-500/25 bg-[#07111c] px-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 outline-none focus:border-cyan-400 sm:col-span-5"
          />
          <input
            type="text"
            value={targetFilesRaw}
            onChange={(e) => setTargetFilesRaw(e.target.value)}
            placeholder="Target files (comma-separated, optional)"
            aria-label="Target files"
            className="rounded-lg border border-cyan-500/25 bg-[#07111c] px-3 py-1.5 font-mono text-xs text-slate-100 placeholder:text-slate-500 outline-none focus:border-cyan-400 sm:col-span-3"
          />
          <select
            value={specialistId}
            onChange={(e) => setSpecialistId(e.target.value)}
            aria-label="Specialist owner"
            className="rounded-lg border border-cyan-500/25 bg-[#07111c] px-2.5 py-1.5 font-mono text-xs text-cyan-100 outline-none focus:border-cyan-400 sm:col-span-2"
          >
            <option value="backend-api-specialist">backend-api-specialist</option>
            <option value="frontend-ui-specialist">frontend-ui-specialist</option>
          </select>
          <button
            type="button"
            data-testid="self-edit-launch-btn"
            disabled={busyAction !== null || goal.trim().length < 4}
            onClick={() => void handleLaunch()}
            className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-cyan-400/50 bg-cyan-500/20 px-3 py-1.5 font-mono text-xs font-medium text-cyan-100 transition-colors hover:bg-cyan-500/35 disabled:cursor-not-allowed disabled:opacity-45 sm:col-span-2"
          >
            <Play className="h-3.5 w-3.5" />
            <span>{busyAction === 'launch' ? 'Launching...' : 'Isolate Run'}</span>
          </button>
        </div>

        {errorMsg && (
          <div className="mt-2 rounded-md border border-[#dc2626]/50 bg-[#dc2626]/15 px-3 py-1.5 font-mono text-xs text-[#fca5a5]">
            {errorMsg}
          </div>
        )}
      </div>

      {/* Main Content: Left Run Selector | Right 7-Stage Pipeline Inspector */}
      <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-12">
        <aside className="min-h-0 max-h-48 lg:max-h-none overflow-y-auto border-b border-cyan-500/15 bg-[#040910] p-3 space-y-2 lg:col-span-4 lg:border-b-0 lg:border-r">
          <div className="flex items-center justify-between px-1">
            <span className="font-mono text-[0.68rem] uppercase tracking-[0.14em] text-cyan-300/80">
              Self-Edit Runs ({runs.length})
            </span>
            <button
              type="button"
              onClick={() => void loadRuns()}
              className="cursor-pointer font-mono text-[0.66rem] text-slate-400 hover:text-cyan-200"
            >
              Refresh
            </button>
          </div>

          {runs.length === 0 ? (
            <div className="rounded-xl border border-cyan-500/15 bg-[#08121d] p-4 text-center font-mono text-xs text-slate-400">
              No self-edit runs yet. Launch one above or ask THEIA in Message.
            </div>
          ) : (
            runs.map((r) => {
              const active = activeRun?.id === r.id;
              return (
                <button
                  key={r.id}
                  type="button"
                  data-testid={`self-edit-run-item-${r.id}`}
                  onClick={() => setSelectedId(r.id)}
                  className={`w-full cursor-pointer rounded-xl border p-2.5 text-left transition-all ${
                    active
                      ? 'border-cyan-400/60 bg-cyan-500/12'
                      : 'border-cyan-500/20 bg-[#08121d] hover:border-cyan-400/40'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-[0.72rem] font-semibold text-cyan-100">
                      {r.id}
                    </span>
                    <span className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[0.6rem] uppercase ${statusPillTone(r.status)}`}>
                      {r.status}
                    </span>
                  </div>
                  <div className="mt-1 line-clamp-2 text-xs text-slate-300">{r.goal}</div>
                  <div className="mt-1.5 flex items-center justify-between font-mono text-[0.62rem] text-slate-500">
                    <span>{r.specialistId}</span>
                    <span>Debug {r.debugAttempts}/{r.maxDebugAttempts}</span>
                  </div>
                </button>
              );
            })
          )}
        </aside>

        <section className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-5 space-y-4 lg:col-span-8">
          {!activeRun ? (
            <div className="rounded-xl border border-cyan-500/15 bg-[#08121d] p-8 text-center font-mono text-xs text-slate-400">
              Select a Self-Edit run to inspect its 7 stages, deterministic test receipts, diff, and Gate A promotion controls.
            </div>
          ) : (
            <>
              {/* Header + Worktree Path */}
              <div className="rounded-xl border border-cyan-500/20 bg-[#08121d] p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-mono text-sm font-semibold text-cyan-100">{activeRun.id}</h3>
                      <span className={`rounded border px-2 py-0.5 font-mono text-[0.65rem] uppercase ${statusPillTone(activeRun.status)}`}>
                        {activeRun.status}
                      </span>
                      <span className="rounded border border-cyan-500/25 bg-[#040910] px-2 py-0.5 font-mono text-[0.65rem] text-cyan-200">
                        Debug {activeRun.debugAttempts}/{activeRun.maxDebugAttempts}
                      </span>
                    </div>
                    <p className="mt-1.5 text-sm text-slate-200">{activeRun.goal}</p>
                    <div className="mt-2 font-mono text-[0.68rem] text-slate-400 break-all">
                      Branch: <span className="text-cyan-300">{activeRun.branch}</span> Â· Worktree: <span className="text-slate-300">{activeRun.worktreePath}</span>
                    </div>
                  </div>
                </div>

                {/* Gate A & Verify Action Controls */}
                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-cyan-500/15 pt-3">
                  <input
                    type="text"
                    value={testPattern}
                    onChange={(e) => setTestPattern(e.target.value)}
                    placeholder="Optional Vitest filter (e.g. server/lib/aletheia-jev.test.ts)"
                    className="min-w-[200px] flex-1 rounded-lg border border-cyan-500/25 bg-[#040910] px-2.5 py-1.5 font-mono text-xs text-slate-200 placeholder:text-slate-500 outline-none focus:border-cyan-400"
                  />
                  <button
                    type="button"
                    data-testid="self-edit-verify-btn"
                    disabled={busyAction !== null || activeRun.status === 'promoted' || activeRun.status === 'rejected'}
                    onClick={() => void handleVerify(activeRun.id)}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-cyan-400/50 bg-cyan-500/20 px-3 py-1.5 font-mono text-xs text-cyan-100 hover:bg-cyan-500/35 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${busyAction === 'verify' ? 'animate-spin' : ''}`} />
                    <span>{busyAction === 'verify' ? 'Verifying...' : 'Run Deterministic Verify'}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="self-edit-promote-btn"
                    disabled={busyAction !== null || activeRun.status !== 'awaiting_gate_a'}
                    onClick={() => void handlePromote(activeRun.id)}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-emerald-400/50 bg-emerald-500/20 px-3 py-1.5 font-mono text-xs font-medium text-emerald-200 hover:bg-emerald-500/35 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    <span>{busyAction === 'promote' ? 'Promoting...' : 'Approve & Promote (Gate A)'}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="self-edit-reject-btn"
                    disabled={busyAction !== null || activeRun.status === 'promoted' || activeRun.status === 'rejected'}
                    onClick={() => void handleReject(activeRun.id)}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#dc2626]/50 bg-[#dc2626]/15 px-3 py-1.5 font-mono text-xs text-[#fca5a5] hover:bg-[#dc2626]/30 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Reject</span>
                  </button>
                </div>
              </div>

              {/* 7-Stage Pipeline Stepper */}
              <div className="rounded-xl border border-cyan-500/20 bg-[#08121d] p-4">
                <div className="mb-2.5 font-mono text-[0.68rem] uppercase tracking-[0.14em] text-cyan-200">
                  7-Stage Verification &amp; Promotion Pipeline
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                  {activeRun.stages.map((st) => (
                    <div
                      key={st.key}
                      data-testid={`self-edit-stage-${st.key}`}
                      className="rounded-lg border border-cyan-500/15 bg-[#040910] p-2.5"
                    >
                      <div className="flex items-center gap-1.5">
                        {stageIcon(st.status)}
                        <span className="truncate font-mono text-[0.7rem] font-semibold text-slate-100">
                          {st.label}
                        </span>
                      </div>
                      <div className="mt-1 truncate font-mono text-[0.62rem] text-slate-400">
                        {st.detail || st.status}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Bail-Out Receipt (if blocked/exhausted) */}
              {activeRun.bailOut && (
                <div
                  data-testid="self-edit-bailout"
                  className="rounded-xl border border-[#dc2626]/55 bg-[#dc2626]/12 p-4 space-y-1.5"
                >
                  <div className="flex items-center gap-2 font-mono text-xs font-semibold text-[#fca5a5]">
                    <AlertTriangle className="h-4 w-4" />
                    <span>Typed Bail-Out / Blocked Receipt</span>
                  </div>
                  <p className="text-xs text-slate-200">{activeRun.bailOut.reason}</p>
                  {activeRun.bailOut.whatWouldUnblockMe.length > 0 && (
                    <ul className="list-disc pl-5 font-mono text-[0.7rem] text-amber-200">
                      {activeRun.bailOut.whatWouldUnblockMe.map((u, i) => (
                        <li key={i}>{u}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {/* Promotion / Auto-Rollback Receipt */}
              {activeRun.promotion && (
                <div className="rounded-xl border border-cyan-500/20 bg-[#08121d] p-4 font-mono text-xs space-y-1">
                  <div className="flex items-center gap-2 font-semibold text-cyan-100">
                    {activeRun.promotion.rolledBack ? (
                      <RotateCcw className="h-4 w-4 text-amber-400" />
                    ) : (
                      <ShieldCheck className="h-4 w-4 text-emerald-400" />
                    )}
                    <span>
                      {activeRun.promotion.rolledBack
                        ? 'Auto-Rollback Executed'
                        : `Promoted Commit ${activeRun.promotion.promotedSha?.slice(0, 7) || ''}`}
                    </span>
                  </div>
                  <div className="text-slate-400">
                    Pre-promote SHA: {activeRun.promotion.prePromoteSha} Â· Health: {activeRun.promotion.healthStatus ?? '--'} Â· SOUL.md verified: {String(activeRun.promotion.soulVerified ?? true)}
                  </div>
                  {activeRun.promotion.error && (
                    <div className="text-[#fca5a5]">{activeRun.promotion.error}</div>
                  )}
                </div>
              )}

              {/* Independent Code Review + Check Receipts */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {activeRun.review && (
                  <div
                    data-testid="self-edit-review-card"
                    className="rounded-xl border border-cyan-500/20 bg-[#08121d] p-4 space-y-2"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-xs font-semibold text-cyan-100">
                        Independent Review ({activeRun.review.reviewer})
                      </span>
                      <span className="rounded border border-emerald-400/40 bg-emerald-500/15 px-2 py-0.5 font-mono text-[0.68rem] text-emerald-200">
                        {Math.round(activeRun.review.score * 100)}% ({activeRun.review.band})
                      </span>
                    </div>
                    <p className="text-xs text-slate-300">{activeRun.review.summary}</p>
                    <ul className="list-disc pl-4 font-mono text-[0.68rem] text-slate-400">
                      {activeRun.review.findings.map((f, i) => (
                        <li key={i}>{f}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="rounded-xl border border-cyan-500/20 bg-[#08121d] p-4 space-y-2">
                  <div className="font-mono text-xs font-semibold text-cyan-100">
                    Deterministic Check Receipts
                  </div>
                  {(['tsc', 'vitest', 'build'] as const).map((key) => {
                    const chk = activeRun.checks[key];
                    if (!chk) return null;
                    return (
                      <div key={key} className="rounded-lg border border-cyan-500/15 bg-[#040910] p-2.5 font-mono text-[0.68rem]">
                        <div className="flex items-center justify-between">
                          <span className="text-cyan-200">{chk.command}</span>
                          <span className={chk.exitCode === 0 ? 'text-emerald-400' : 'text-[#ef4444]'}>
                            exit {chk.exitCode} Â· {chk.durationMs}ms
                          </span>
                        </div>
                        {chk.outputTail && (
                          <pre className="mt-1.5 max-h-28 overflow-y-auto whitespace-pre-wrap text-slate-400">
                            {chk.outputTail}
                          </pre>
                        )}
                      </div>
                    );
                  })}
                  {!activeRun.checks.tsc && !activeRun.checks.vitest && !activeRun.checks.build && (
                    <div className="font-mono text-xs text-slate-500">No deterministic checks run yet.</div>
                  )}
                </div>
              </div>

              {/* Scoped Diff Preview */}
              {(activeRun.diffStat || activeRun.diffPreview) && (
                <div className="rounded-xl border border-cyan-500/20 bg-[#08121d] p-4">
                  <div className="mb-2 flex items-center gap-2 font-mono text-xs font-semibold text-cyan-100">
                    <Code2 className="h-4 w-4 text-cyan-400" />
                    <span>Worktree Diff ({activeRun.changedFiles.length} file(s))</span>
                  </div>
                  {activeRun.diffStat && (
                    <pre className="mb-2 whitespace-pre-wrap rounded border border-cyan-500/15 bg-[#040910] p-2 font-mono text-[0.68rem] text-cyan-200">
                      {activeRun.diffStat}
                    </pre>
                  )}
                  {activeRun.diffPreview && (
                    <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap rounded border border-cyan-500/15 bg-[#040910] p-3 font-mono text-[0.68rem] text-slate-300">
                      {activeRun.diffPreview}
                    </pre>
                  )}
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
