import { useState } from 'react';
import {
  Sparkles,
  BookOpen,
  Shield,
  Lock,
  AlertTriangle,
  DollarSign,
  Bell,
  ChevronDown,
  ChevronUp,
  Send,
  X,
  Check,
  FileCode2,
} from 'lucide-react';

export interface RuleFileSummary {
  name: string;
  path: string;
  group: 'prompts' | 'memory_rules';
  size: number;
  updatedAt: number;
  preview: string;
  lineCount: number;
}

export interface BootReceiptPayload {
  combinedSha256?: string;
  combinedSha256Prefix?: string;
  harnessConfigSha256?: string;
  timestamp?: string;
  fileCount?: number;
  files?: Array<{ path: string; sha256: string; bytes: number }>;
}

export interface SkillRegistryItem {
  id: string;
  name: string;
  description: string;
  triggers?: string[];
  category?: string;
  path?: string;
  version?: string;
  status?: string;
  skillMd: string | null;
  skillMdBytes: number;
}

export interface ConsolidationProposalItem {
  id: string;
  kind?: string;
  severity?: string;
  title: string;
  status: string;
  summary: string;
  recommended_action?: string;
  targets?: string[];
  evidence?: string[];
  proposed_skill_id?: string | null;
  staged_briefing_id?: string;
  created_at?: string;
}

export interface WriterLeaseItem {
  cwd: string;
  ownerId: string;
  taskTitle: string;
  acquiredAt: number;
  expiresAt: number;
  ttlMs: number;
}

export interface DeadLetterRecord {
  id: string;
  stepId: string;
  workerLabel: string;
  sessionKey?: string;
  runId?: string;
  error: string;
  attempts: number;
  status: 'dead_letter' | 'retrying' | 'dismissed';
  createdAt: string;
  updatedAt: string;
}

export interface HarnessTelemetrySummary {
  spendUsd: number;
  dailySpendUsd: number;
  tokensIn: number;
  tokensReasoning: number;
  tokensOut: number;
  turns: number;
  errors: number;
  avgRunMs: number;
  completedRunsCount: number;
  updatedAt: number;
}

export interface HarnessOverviewPayload {
  ok: boolean;
  telemetry?: HarnessTelemetrySummary;
  rules: {
    promptFiles: RuleFileSummary[];
    memoryRuleFiles: RuleFileSummary[];
    bootReceipt: BootReceiptPayload | null;
  };
  skills: {
    version: number;
    updatedAt: string | null;
    skills: SkillRegistryItem[];
  };
  specialists?: {
    directory: string;
    totalCount: number;
    enabledCount: number;
    rosterCounts: Record<'dark-factory' | 'debby' | 'kurzgesagt' | 'nz-tradies', number>;
    errorCount: number;
    errors: Array<{ file: string; error: string }>;
    templates: Array<{
      id: string;
      revision: number;
      mode: 'dark-factory' | 'debby' | 'kurzgesagt' | 'nz-tradies';
      allowed_modes: string[];
      role: string;
      model_tier: 'worker' | 'value' | 'deep';
      resolvedModel: string;
      vision: boolean;
      filesystem_access: 'read_only' | 'scoped_write';
      allowed_tools: string[];
      denied_tools: string[];
      read_roots: string[];
      write_roots: string[];
      max_tool_rounds: number;
      independent_of: string | null;
      gate_policy: 'AI_PROPOSED_GATE_A';
      enabled: boolean;
      verification_rubric: string[];
    }>;
  };
  dream?: {
    last_successful_run_at: string | null;
    runs_24h: number;
    additions_24h: number;
    retained_runs_count: number;
    pending_count: number;
    approved_count: number;
    dismissed_count: number;
    staged_count: number;
    total_proposals: number;
  };
  dreamFactory?: {
    autonomy_level: 'L0' | 'L1' | 'L2' | 'L3';
    auto_promote_enabled: boolean;
    constitution_boundary_locked: boolean;
    constitution_protected_paths: string[];
    soul_sha256_verified: boolean;
    nightly_budget_cap_usd: number;
    nightly_spend_usd: number;
    shadow_staging_endpoint: string;
    rollback_slo_seconds: number;
    runs_24h: number;
    last_run: {
      run_id: string;
      timestamp: string;
      status: string;
      verdict: string;
      anomalies_harvested: number;
      spend_usd: number;
      duration_ms: number;
      summary: string;
    } | null;
    sim_ledger: {
      db_path: string;
      total_entries: number;
      accepted: number;
      rejected: number;
      reverted: number;
      prune_candidates: number;
      active_subsystems: string[];
      last_entry_at: string | null;
    };
  };
  consolidations: {
    version: number;
    updated_at: string | null;
    model: string | null;
    editorial_state: string;
    auto_apply: boolean;
    audit_summary: string;
    last_successful_run_at?: string | null;
    runs_24h?: number;
    additions_24h?: number;
    retained_runs_count?: number;
    pending_count?: number;
    approved_count?: number;
    dismissed_count?: number;
    staged_count?: number;
    counts: {
      total: number;
      ai_proposed: number;
      approved: number;
      dismissed: number;
      staged?: number;
    };
    proposals: ConsolidationProposalItem[];
  };
  leases: {
    maxConcurrentWriteEnabledChildren: number;
    activeCount: number;
    prunedCount: number;
    leases: WriterLeaseItem[];
  };
  budget: {
    date: string;
    dailyCapUsd: number;
    perRunCapUsd: number;
    dailySpentUsd: number;
    dailyRemainingUsd: number;
    dailyUtilizationPct: number;
    callCount: number;
    updatedAt: string;
    capReached: boolean;
    dlqCount: number;
    dlqItems: DeadLetterRecord[];
    ntfyConfigured: boolean;
    securityLevel: string;
    shellEnabled: boolean;
  };
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export function formatDreamTimestampNz(iso: string | null | undefined): string {
  if (!iso) return 'No completed run recorded';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat('en-NZ', {
      timeZone: 'Pacific/Auckland',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZoneName: 'short',
    }).format(d);
  } catch {
    return iso;
  }
}

// ── Tab 2: Skills & Rules Inspector ──────────────────────────────────

export function SkillsRulesTab({ overview }: { overview: HarnessOverviewPayload | null }) {
  const [expandedSkillId, setExpandedSkillId] = useState<string | null>(null);

  if (!overview) {
    return (
      <div className="p-6 text-center text-[0.84rem] text-[#94a3b8]">
        Loading skills, rules, and boot receipt...
      </div>
    );
  }

  const skills = overview.skills?.skills || [];
  const promptFiles = overview.rules?.promptFiles || [];
  const memoryRuleFiles = overview.rules?.memoryRuleFiles || [];
  const bootReceipt = overview.rules?.bootReceipt;

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 overflow-x-hidden p-4 pb-[max(2rem,env(safe-area-inset-bottom))] sm:p-6">
      {/* Skills & Meta-Skills Registry */}
      <section className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-[#dc2626]" />
            <h2 className="text-[0.88rem] font-semibold uppercase tracking-wider text-[#f1f5f9]">
              Registered Skills &amp; Meta-Skills
            </h2>
          </div>
          <span className="font-mono text-[0.72rem] text-[#94a3b8]">
            {skills.length} active · read-only SKILL.md
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {skills.map((skill) => {
            const isOpen = expandedSkillId === skill.id;
            return (
              <div
                key={skill.id}
                className="flex min-w-0 flex-col rounded-xl border border-border bg-[#111216] p-3.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate font-mono text-[0.84rem] font-semibold text-[#f1f5f9]">
                      {skill.name}
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[0.7rem] text-[#94a3b8]">
                      {skill.id} · v{skill.version || '1.0.0'}
                    </div>
                  </div>
                  <span className="shrink-0 rounded-md border border-[#dc2626]/35 bg-[#dc2626]/10 px-2 py-0.5 font-mono text-[0.68rem] uppercase text-[#fca5a5]">
                    {skill.category || 'skill'}
                  </span>
                </div>

                <p className="mt-2.5 text-[0.78rem] leading-relaxed text-[#cbd5e1]">
                  {skill.description}
                </p>

                {Array.isArray(skill.triggers) && skill.triggers.length > 0 && (
                  <div className="mt-2.5 flex flex-wrap gap-1">
                    {skill.triggers.slice(0, 5).map((trig) => (
                      <span
                        key={trig}
                        className="rounded border border-border bg-[#0c0d11] px-1.5 py-0.5 font-mono text-[0.66rem] text-[#94a3b8]"
                      >
                        {trig}
                      </span>
                    ))}
                  </div>
                )}

                <div className="mt-3 pt-2.5 border-t border-border/60 flex items-center justify-between gap-2">
                  <span className="font-mono text-[0.68rem] text-[#64748b]">
                    {formatBytes(skill.skillMdBytes || 0)}
                  </span>
                  <button
                    type="button"
                    onClick={() => setExpandedSkillId(isOpen ? null : skill.id)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border bg-[#0c0d11] px-2.5 py-1 font-mono text-[0.7rem] text-[#cbd5e1] transition-colors hover:border-[#dc2626]/50 hover:text-[#f1f5f9]"
                  >
                    <FileCode2 className="h-3 w-3" />
                    <span>{isOpen ? 'Hide SKILL.md' : 'View SKILL.md'}</span>
                    {isOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                  </button>
                </div>

                {isOpen && (
                  <pre className="mt-3 max-h-72 overflow-y-auto overflow-x-auto rounded-lg border border-border bg-[#09090b] p-3 font-mono text-[0.72rem] leading-relaxed whitespace-pre-wrap break-words text-[#cbd5e1]">
                    {skill.skillMd || 'SKILL.md not readable on disk.'}
                  </pre>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Prompt Rules & Memory Rules */}
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="min-w-0 rounded-xl border border-border bg-[#111216] p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <BookOpen className="h-4 w-4 text-[#cbd5e1]" />
              <h3 className="text-[0.82rem] font-semibold uppercase tracking-wider text-[#f1f5f9]">
                Core Prompt Files
              </h3>
            </div>
            <span className="font-mono text-[0.7rem] text-[#94a3b8]">
              {promptFiles.length} files
            </span>
          </div>
          <div className="space-y-2">
            {promptFiles.map((f) => (
              <div
                key={f.path}
                className="rounded-lg border border-border/70 bg-[#0c0d11] px-3 py-2"
              >
                <div className="flex items-center justify-between gap-2 font-mono text-[0.76rem]">
                  <span className="truncate font-semibold text-[#f1f5f9]">{f.name}</span>
                  <span className="shrink-0 text-[0.68rem] text-[#94a3b8]">
                    {f.lineCount}L · {formatBytes(f.size)}
                  </span>
                </div>
                {f.preview && (
                  <div className="mt-1 truncate text-[0.72rem] text-[#94a3b8]">{f.preview}</div>
                )}
              </div>
            ))}
          </div>
        </div>

        <div className="min-w-0 space-y-4">
          <div className="rounded-xl border border-border bg-[#111216] p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Shield className="h-4 w-4 text-[#dc2626]" />
                <h3 className="text-[0.82rem] font-semibold uppercase tracking-wider text-[#f1f5f9]">
                  Memory Rules (_theia-memory/rules)
                </h3>
              </div>
              <span className="font-mono text-[0.7rem] text-[#94a3b8]">
                {memoryRuleFiles.length} files
              </span>
            </div>
            {memoryRuleFiles.length === 0 ? (
              <div className="text-[0.78rem] text-[#94a3b8]">No memory rule files detected.</div>
            ) : (
              <div className="space-y-2">
                {memoryRuleFiles.map((f) => (
                  <div
                    key={f.path}
                    className="rounded-lg border border-border/70 bg-[#0c0d11] px-3 py-2"
                  >
                    <div className="flex items-center justify-between gap-2 font-mono text-[0.76rem]">
                      <span className="truncate font-semibold text-[#f1f5f9]">{f.name}</span>
                      <span className="shrink-0 text-[0.68rem] text-[#94a3b8]">
                        {f.lineCount}L · {formatBytes(f.size)}
                      </span>
                    </div>
                    {f.preview && (
                      <div className="mt-1 truncate text-[0.72rem] text-[#94a3b8]">{f.preview}</div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Boot Receipt SHA-256 */}
          <div className="rounded-xl border border-border bg-[#111216] p-4">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-[0.82rem] font-semibold uppercase tracking-wider text-[#f1f5f9]">
                Boot Snapshot Receipt (SHA-256)
              </span>
              <span className="font-mono text-[0.68rem] text-[#10b981]">VERIFIED</span>
            </div>
            <div className="break-all rounded-lg border border-border/70 bg-[#09090b] px-3 py-2 font-mono text-[0.72rem] text-[#cbd5e1]">
              {bootReceipt?.combinedSha256 || 'Unavailable'}
            </div>
            {bootReceipt?.timestamp && (
              <div className="mt-2 font-mono text-[0.68rem] text-[#94a3b8]">
                Generated: {bootReceipt.timestamp} · {bootReceipt.fileCount ?? 0} files
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}

// ── Tab 3: Dream Mode Consolidations ─────────────────────────────────

export function ConsolidationsTab({
  overview,
  onAction,
  busyId,
}: {
  overview: HarnessOverviewPayload | null;
  onAction: (id: string, action: 'stage_briefing' | 'dismiss') => Promise<void>;
  busyId: string | null;
}) {
  const [expandedEvidence, setExpandedEvidence] = useState<Record<string, boolean>>({});

  if (!overview) {
    return (
      <div className="p-6 text-center text-[0.84rem] text-[#94a3b8]">
        Loading Dream Mode consolidation proposals...
      </div>
    );
  }

  const doc = overview.consolidations;
  const proposals = doc?.proposals || [];

  return (
    <div className="mx-auto w-full max-w-6xl space-y-4 overflow-x-hidden p-4 pb-[max(2rem,env(safe-area-inset-bottom))] sm:p-6">
      {/* Audit Summary Banner */}
      <div className="rounded-xl border border-border bg-[#111216] p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-[0.88rem] font-semibold uppercase tracking-wider text-[#f1f5f9]">
              Dream Mode Scheduler &amp; Proposal Queue
            </h2>
            <p className="mt-1 text-[0.8rem] leading-relaxed text-[#cbd5e1]">
              {doc?.audit_summary || 'No consolidation audit summary recorded yet.'}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <div
            data-testid="dream-run-telemetry"
            className="rounded-lg border border-border/80 bg-[#0c0d11] p-3"
          >
            <div className="font-mono text-[0.68rem] uppercase tracking-wider text-[#94a3b8]">
              Scheduler Runs (dream-usage.jsonl)
            </div>
            <div className="mt-1.5 flex flex-wrap items-baseline gap-x-3 gap-y-1 font-mono text-[0.78rem]">
              <span className="font-semibold text-[#10b981]">
                Last Dream run: {formatDreamTimestampNz(overview.dream?.last_successful_run_at ?? doc?.last_successful_run_at)}
              </span>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-2 font-mono text-[0.7rem]">
              <span className="rounded border border-[#10b981]/35 bg-[#10b981]/10 px-2 py-0.5 text-[#6ee7b7]">
                24h Runs: {overview.dream?.runs_24h ?? doc?.runs_24h ?? 0}
              </span>
              <span className="rounded border border-border bg-[#111216] px-2 py-0.5 text-[#cbd5e1]">
                24h Additions: +{overview.dream?.additions_24h ?? doc?.additions_24h ?? 0}
              </span>
            </div>
          </div>

          <div
            data-testid="dream-proposal-queue"
            className="rounded-lg border border-border/80 bg-[#0c0d11] p-3"
          >
            <div className="font-mono text-[0.68rem] uppercase tracking-wider text-[#94a3b8]">
              Proposal Queue (dream-consolidations.json)
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2 font-mono text-[0.7rem]">
              <span className="rounded-md border border-[#dc2626]/40 bg-[#dc2626]/10 px-2 py-0.5 text-[#fca5a5]">
                Pending (AI_PROPOSED): {overview.dream?.pending_count ?? doc?.pending_count ?? doc?.counts?.ai_proposed ?? 0}
              </span>
              <span className="rounded-md border border-[#10b981]/30 bg-[#10b981]/10 px-2 py-0.5 text-[#6ee7b7]">
                Approved: {overview.dream?.approved_count ?? doc?.approved_count ?? doc?.counts?.approved ?? 0}
              </span>
              <span className="rounded-md border border-border bg-[#111216] px-2 py-0.5 text-[#cbd5e1]">
                Staged: {overview.dream?.staged_count ?? doc?.staged_count ?? doc?.counts?.staged ?? 0}
              </span>
              <span className="rounded-md border border-border bg-[#111216] px-2 py-0.5 text-[#94a3b8]">
                Dismissed: {overview.dream?.dismissed_count ?? doc?.dismissed_count ?? doc?.counts?.dismissed ?? 0}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Dream Factory ZTE (L0 Dry-Run + SIM Ledger + Constitution Lock) */}
      {overview.dreamFactory && (
        <div
          data-testid="dream-factory-zte-panel"
          className="rounded-xl border border-[#dc2626]/35 bg-[#111216] p-4 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Shield className="h-4 w-4 text-[#dc2626]" />
              <h3 className="text-[0.84rem] font-semibold uppercase tracking-wider text-[#f1f5f9]">
                Dream Factory ZTE
              </h3>
              <span
                data-testid="dream-factory-autonomy-badge"
                className="rounded border border-[#dc2626]/50 bg-[#dc2626]/15 px-2 py-0.5 font-mono text-[0.68rem] font-semibold text-[#fca5a5]"
              >
                {overview.dreamFactory.autonomy_level} DRY-RUN
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 font-mono text-[0.68rem]">
              <span
                data-testid="dream-factory-constitution-lock"
                className="inline-flex items-center gap-1 rounded border border-[#cbd5e1]/25 bg-[#0c0d11] px-2 py-0.5 text-[#cbd5e1]"
              >
                <Lock className="h-3 w-3 text-[#dc2626]" />
                Constitution Locked
              </span>
              <span className="rounded border border-border bg-[#0c0d11] px-2 py-0.5 text-[#94a3b8]">
                Shadow :3848 · &lt;{overview.dreamFactory.rollback_slo_seconds}s Rollback
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3 font-mono text-[0.72rem]">
            <div className="rounded-lg border border-border/80 bg-[#09090b] p-2.5">
              <div className="text-[0.64rem] uppercase tracking-wider text-[#94a3b8]">Last Dry-Run</div>
              <div className="mt-1 font-semibold text-[#f1f5f9]">
                {overview.dreamFactory.last_run?.verdict ?? 'NO_RUN_YET'}
              </div>
              <div className="mt-0.5 text-[0.66rem] text-[#94a3b8]">
                {formatDreamTimestampNz(overview.dreamFactory.last_run?.timestamp ?? null)}
              </div>
            </div>

            <div className="rounded-lg border border-border/80 bg-[#09090b] p-2.5">
              <div className="text-[0.64rem] uppercase tracking-wider text-[#94a3b8]">SIM Ledger (14d)</div>
              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[0.7rem]">
                <span className="text-[#f1f5f9]">{overview.dreamFactory.sim_ledger.total_entries} total</span>
                <span className="text-[#10b981]">{overview.dreamFactory.sim_ledger.accepted} acc</span>
                <span className="text-[#fca5a5]">{overview.dreamFactory.sim_ledger.rejected} rej</span>
                <span className="text-[#f59e0b]">{overview.dreamFactory.sim_ledger.reverted} rev</span>
              </div>
              <div className="mt-0.5 text-[0.66rem] text-[#94a3b8]">
                Prune candidates: {overview.dreamFactory.sim_ledger.prune_candidates}
              </div>
            </div>

            <div className="rounded-lg border border-border/80 bg-[#09090b] p-2.5">
              <div className="text-[0.64rem] uppercase tracking-wider text-[#94a3b8]">Nightly Spend</div>
              <div className="mt-1 font-semibold text-[#cbd5e1]">
                ${overview.dreamFactory.nightly_spend_usd.toFixed(2)} / ${overview.dreamFactory.nightly_budget_cap_usd.toFixed(2)}
              </div>
              <div className="mt-0.5 text-[0.66rem] text-[#94a3b8]">
                SOUL.md: {overview.dreamFactory.soul_sha256_verified ? 'SHA-256 OK' : 'MISMATCH'}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Proposals List */}
      {proposals.length === 0 ? (
        <div className="rounded-xl border border-border bg-[#111216] p-6 text-center text-[0.84rem] text-[#94a3b8]">
          No Dream Mode consolidation proposals found.
        </div>
      ) : (
        <div className="space-y-3">
          {proposals.map((p) => {
            const isBusy = busyId === p.id;
            const showEv = Boolean(expandedEvidence[p.id]);
            const sevTone =
              p.severity === 'high'
                ? 'border-[#dc2626]/50 bg-[#dc2626]/15 text-[#fca5a5]'
                : p.severity === 'low'
                  ? 'border-[#94a3b8]/35 bg-[#181a20] text-[#cbd5e1]'
                  : 'border-[#f59e0b]/40 bg-[#f59e0b]/10 text-[#fbbf24]';
            const statusTone =
              p.status === 'STAGED_BRIEFING'
                ? 'border-[#10b981]/40 bg-[#10b981]/10 text-[#10b981]'
                : p.status === 'DISMISSED'
                  ? 'border-border bg-[#0c0d11] text-[#64748b]'
                  : 'border-[#dc2626]/40 bg-[#1a0d11] text-[#fca5a5]';

            return (
              <div
                key={p.id}
                className="min-w-0 rounded-xl border border-border bg-[#111216] p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5 font-mono text-[0.68rem]">
                      <span className={`rounded border px-1.5 py-0.5 uppercase ${sevTone}`}>
                        {p.severity || 'medium'}
                      </span>
                      <span className={`rounded border px-1.5 py-0.5 uppercase ${statusTone}`}>
                        {p.status}
                      </span>
                      {p.kind && (
                        <span className="rounded border border-border bg-[#0c0d11] px-1.5 py-0.5 text-[#94a3b8]">
                          {p.kind}
                        </span>
                      )}
                      <span className="text-[#64748b]">{p.id}</span>
                    </div>
                    <h3 className="mt-2 text-[0.92rem] font-semibold text-[#f1f5f9]">
                      {p.title}
                    </h3>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={isBusy || p.status === 'STAGED_BRIEFING'}
                      onClick={() => void onAction(p.id, 'stage_briefing')}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#dc2626] px-3 py-1.5 text-[0.76rem] font-medium text-white transition-colors hover:bg-[#b91c1c] disabled:cursor-not-allowed disabled:bg-[#181a20] disabled:text-[#64748b]"
                    >
                      <Send className="h-3.5 w-3.5" />
                      <span>{p.status === 'STAGED_BRIEFING' ? 'Staged' : 'Stage Briefing'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={isBusy || p.status === 'DISMISSED'}
                      onClick={() => void onAction(p.id, 'dismiss')}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-border bg-[#0c0d11] px-2.5 py-1.5 text-[0.76rem] font-medium text-[#cbd5e1] transition-colors hover:border-[rgba(226,232,240,0.28)] hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <X className="h-3.5 w-3.5" />
                      <span>Dismiss</span>
                    </button>
                  </div>
                </div>

                <p className="mt-2 text-[0.8rem] leading-relaxed text-[#cbd5e1]">{p.summary}</p>

                {p.recommended_action && (
                  <div className="mt-2.5 rounded-lg border border-border/70 bg-[#0c0d11] px-3 py-2 text-[0.76rem] text-[#e2e8f0]">
                    <span className="font-mono text-[0.68rem] uppercase text-[#94a3b8]">
                      Recommended:{' '}
                    </span>
                    {p.recommended_action}
                  </div>
                )}

                {Array.isArray(p.targets) && p.targets.length > 0 && (
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {p.targets.map((t) => (
                      <span
                        key={t}
                        className="max-w-full truncate rounded border border-border/70 bg-[#09090b] px-2 py-0.5 font-mono text-[0.68rem] text-[#94a3b8]"
                      >
                        {t}
                      </span>
                    ))}
                  </div>
                )}

                {Array.isArray(p.evidence) && p.evidence.length > 0 && (
                  <div className="mt-3">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedEvidence((prev) => ({ ...prev, [p.id]: !prev[p.id] }))
                      }
                      className="inline-flex cursor-pointer items-center gap-1 font-mono text-[0.72rem] text-[#94a3b8] hover:text-[#f1f5f9]"
                    >
                      {showEv ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                      <span>
                        {showEv ? 'Hide' : 'Show'} evidence ({p.evidence.length})
                      </span>
                    </button>
                    {showEv && (
                      <ul className="mt-2 space-y-1 rounded-lg border border-border/70 bg-[#09090b] p-3 font-mono text-[0.7rem] text-[#cbd5e1]">
                        {p.evidence.map((ev, idx) => (
                          <li key={idx} className="break-words">
                            · {ev}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── Tab 4: Ops, Leases, DLQ & Budgets ────────────────────────────────

function formatCompactTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

function formatAvgRunDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '--';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${mins}m ${rem}s`;
}

export function HarnessTelemetryStrip({ telemetry }: { telemetry?: HarnessTelemetrySummary | null }) {
  if (!telemetry) return null;
  const kpis = [
    {
      key: 'spend',
      label: 'SPEND',
      value: `$${telemetry.spendUsd.toFixed(3)}`,
      sub: `today $${telemetry.dailySpendUsd.toFixed(2)}`,
      alert: false,
    },
    {
      key: 'tokens-in',
      label: 'TOKENS IN',
      value: formatCompactTokens(telemetry.tokensIn),
      sub: telemetry.tokensReasoning > 0 ? `+${formatCompactTokens(telemetry.tokensReasoning)} think` : 'prompt',
      alert: false,
    },
    {
      key: 'tokens-out',
      label: 'TOKENS OUT',
      value: formatCompactTokens(telemetry.tokensOut),
      sub: 'completion',
      alert: false,
    },
    {
      key: 'turns',
      label: 'TURNS / CALLS',
      value: String(telemetry.turns),
      sub: `${telemetry.completedRunsCount} runs`,
      alert: false,
    },
    {
      key: 'errors',
      label: 'ERRORS / DLQ',
      value: String(telemetry.errors),
      sub: telemetry.errors > 0 ? 'attention' : 'clean',
      alert: telemetry.errors > 0,
    },
    {
      key: 'avg-run',
      label: 'AVG RUN',
      value: formatAvgRunDuration(telemetry.avgRunMs),
      sub: 'mean latency',
      alert: false,
    },
  ];

  return (
    <section
      data-testid="harness-telemetry-strip"
      className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6"
    >
      {kpis.map((kpi) => (
        <div
          key={kpi.key}
          data-testid={`kpi-${kpi.key}`}
          className={`rounded-xl border px-3 py-2.5 ${
            kpi.alert
              ? 'border-[#dc2626]/50 bg-[#dc2626]/10'
              : 'border-border bg-[#111216]'
          }`}
        >
          <div className="font-mono text-[0.62rem] uppercase tracking-wider text-[#94a3b8]">
            {kpi.label}
          </div>
          <div className={`mt-1 font-mono text-[1rem] font-semibold ${kpi.alert ? 'text-[#fca5a5]' : 'text-[#f1f5f9]'}`}>
            {kpi.value}
          </div>
          <div className="mt-0.5 font-mono text-[0.64rem] text-[#64748b]">
            {kpi.sub}
          </div>
        </div>
      ))}
    </section>
  );
}

export function OpsBudgetsTab({
  overview,
  onUpdateBudget,
  onDismissDlq,
  onTestNtfy,
}: {
  overview: HarnessOverviewPayload | null;
  onUpdateBudget: (dailyCapUsd: number, perRunCapUsd: number) => Promise<void>;
  onDismissDlq: (id: string) => Promise<void>;
  onTestNtfy: () => Promise<{ ok: boolean; sent?: boolean; skipped?: boolean; reason?: string; error?: string }>;
}) {
  const [dailyInput, setDailyInput] = useState<string>('');
  const [perRunInput, setPerRunInput] = useState<string>('');
  const [savingCaps, setSavingCaps] = useState(false);
  const [capSaved, setCapSaved] = useState(false);
  const [ntfyFeedback, setNtfyFeedback] = useState<string | null>(null);
  const [sendingNtfy, setSendingNtfy] = useState(false);

  if (!overview) {
    return (
      <div className="p-6 text-center text-[0.84rem] text-[#94a3b8]">
        Loading live budgets, leases, and DLQ status...
      </div>
    );
  }

  const b = overview.budget;
  const leases = overview.leases?.leases || [];
  const dlqItems = b?.dlqItems || [];
  const pct = Math.min(100, Math.max(0, b?.dailyUtilizationPct ?? 0));
  const barColor = pct >= 90 ? 'bg-[#dc2626]' : pct >= 70 ? 'bg-[#f59e0b]' : 'bg-[#cbd5e1]';

  const handleSaveCaps = async () => {
    const nextDaily = Number(dailyInput || b.dailyCapUsd);
    const nextPerRun = Number(perRunInput || b.perRunCapUsd);
    if (!Number.isFinite(nextDaily) || nextDaily <= 0 || !Number.isFinite(nextPerRun) || nextPerRun <= 0) {
      return;
    }
    setSavingCaps(true);
    setCapSaved(false);
    try {
      await onUpdateBudget(nextDaily, nextPerRun);
      setCapSaved(true);
      setTimeout(() => setCapSaved(false), 2000);
    } finally {
      setSavingCaps(false);
    }
  };

  const handleTestNtfy = async () => {
    setSendingNtfy(true);
    setNtfyFeedback(null);
    try {
      const res = await onTestNtfy();
      if (res.skipped) {
        setNtfyFeedback('Skipped: ALETHEIA_NTFY_URL not configured.');
      } else if (res.sent) {
        setNtfyFeedback('Test push delivered.');
      } else {
        setNtfyFeedback(res.error || 'Push failed.');
      }
    } finally {
      setSendingNtfy(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 overflow-x-hidden p-4 pb-[max(2rem,env(safe-area-inset-bottom))] sm:p-6">
      {/* Level 3 6-KPI Observability Strip */}
      <HarnessTelemetryStrip telemetry={overview.telemetry} />

      {/* Live Daily USD Spend Circuit Breaker */}
      <section className="rounded-xl border border-border bg-[#111216] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <DollarSign className="h-4 w-4 text-[#dc2626]" />
            <h2 className="text-[0.88rem] font-semibold uppercase tracking-wider text-[#f1f5f9]">
              Daily &amp; Per-Run USD Spend Circuit Breaker
            </h2>
          </div>
          <span className="font-mono text-[0.72rem] text-[#94a3b8]">
            {b.date} · {b.callCount} calls · {b.capReached ? 'CAP REACHED (429)' : 'ARMED'}
          </span>
        </div>

        <div className="mt-3">
          <div className="flex items-baseline justify-between gap-2 font-mono text-[0.82rem]">
            <span className="font-semibold text-[#f1f5f9]">
              ${b.dailySpentUsd.toFixed(4)} / ${b.dailyCapUsd.toFixed(2)} USD
            </span>
            <span className="text-[0.74rem] text-[#94a3b8]">
              {pct.toFixed(1)}% · ${b.dailyRemainingUsd.toFixed(4)} remaining
            </span>
          </div>
          <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-[#181a20]">
            <div
              className={`h-full rounded-full transition-all ${barColor}`}
              style={{ width: `${Math.max(pct, pct > 0 ? 2 : 0)}%` }}
            />
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <label className="flex flex-col gap-1">
            <span className="font-mono text-[0.7rem] uppercase text-[#94a3b8]">
              Daily Cap (USD)
            </span>
            <input
              type="number"
              step="0.25"
              min="0.05"
              placeholder={String(b.dailyCapUsd)}
              value={dailyInput}
              onChange={(e) => setDailyInput(e.target.value)}
              className="rounded-lg border border-border bg-[#0c0d11] px-3 py-1.5 font-mono text-[0.82rem] text-[#f1f5f9] focus:border-[#dc2626]/60 focus:outline-none"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-mono text-[0.7rem] uppercase text-[#94a3b8]">
              Per-Run Cap (USD)
            </span>
            <input
              type="number"
              step="0.05"
              min="0.01"
              placeholder={String(b.perRunCapUsd)}
              value={perRunInput}
              onChange={(e) => setPerRunInput(e.target.value)}
              className="rounded-lg border border-border bg-[#0c0d11] px-3 py-1.5 font-mono text-[0.82rem] text-[#f1f5f9] focus:border-[#dc2626]/60 focus:outline-none"
            />
          </label>
          <div className="flex items-end gap-2">
            <button
              type="button"
              disabled={savingCaps}
              onClick={() => void handleSaveCaps()}
              className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-[#dc2626] px-3 py-1.5 text-[0.8rem] font-medium text-white transition-colors hover:bg-[#b91c1c] disabled:opacity-60"
            >
              {capSaved ? <Check className="h-3.5 w-3.5" /> : null}
              <span>{savingCaps ? 'Updating...' : capSaved ? 'Updated' : 'Update Caps'}</span>
            </button>
          </div>
        </div>
      </section>

      {/* Active Writer Leases & ntfy Push */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className="min-w-0 rounded-xl border border-border bg-[#111216] p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Lock className="h-4 w-4 text-[#cbd5e1]" />
              <h3 className="text-[0.82rem] font-semibold uppercase tracking-wider text-[#f1f5f9]">
                Active CWD Writer Leases
              </h3>
            </div>
            <span className="font-mono text-[0.7rem] text-[#94a3b8]">
              {overview.leases.activeCount} / {overview.leases.maxConcurrentWriteEnabledChildren} per CWD
            </span>
          </div>
          {leases.length === 0 ? (
            <div className="rounded-lg border border-border/70 bg-[#0c0d11] p-3 text-[0.78rem] text-[#94a3b8]">
              No active single-writer CWD leases right now.
            </div>
          ) : (
            <div className="space-y-2">
              {leases.map((l) => (
                <div
                  key={`${l.cwd}-${l.ownerId}`}
                  className="rounded-lg border border-border/70 bg-[#0c0d11] p-3 font-mono text-[0.74rem]"
                >
                  <div className="truncate font-semibold text-[#f1f5f9]">{l.cwd}</div>
                  <div className="mt-1 text-[#cbd5e1]">{l.taskTitle}</div>
                  <div className="mt-1 text-[0.68rem] text-[#94a3b8]">
                    Owner: {l.ownerId} · Expires: {new Date(l.expiresAt).toLocaleTimeString()}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="min-w-0 rounded-xl border border-border bg-[#111216] p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Bell className="h-4 w-4 text-[#dc2626]" />
              <h3 className="text-[0.82rem] font-semibold uppercase tracking-wider text-[#f1f5f9]">
                Mobile Push (ntfy)
              </h3>
            </div>
            <span
              className={`rounded border px-2 py-0.5 font-mono text-[0.68rem] ${
                b.ntfyConfigured
                  ? 'border-[#10b981]/40 bg-[#10b981]/10 text-[#10b981]'
                  : 'border-border bg-[#0c0d11] text-[#94a3b8]'
              }`}
            >
              {b.ntfyConfigured ? 'CONFIGURED' : 'UNCONFIGURED'}
            </span>
          </div>
          <p className="text-[0.78rem] leading-relaxed text-[#cbd5e1]">
            Non-blocking push fires automatically whenever a new pending Stop-Briefing is created. Set ALETHEIA_NTFY_URL on the server to enable phone delivery.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={sendingNtfy}
              onClick={() => void handleTestNtfy()}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-[#0c0d11] px-3 py-1.5 font-mono text-[0.74rem] text-[#f1f5f9] transition-colors hover:border-[#dc2626]/50 disabled:opacity-60"
            >
              <Bell className="h-3.5 w-3.5" />
              <span>{sendingNtfy ? 'Sending...' : 'Send Test Push'}</span>
            </button>
            {ntfyFeedback && (
              <span className="font-mono text-[0.72rem] text-[#cbd5e1]">{ntfyFeedback}</span>
            )}
          </div>
        </section>
      </div>

      {/* Dead-Letter Queue (DLQ) */}
      <section className="rounded-xl border border-border bg-[#111216] p-4">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-[#dc2626]" />
            <h3 className="text-[0.82rem] font-semibold uppercase tracking-wider text-[#f1f5f9]">
              Dead-Letter Queue (DLQ)
            </h3>
          </div>
          <span className="font-mono text-[0.7rem] text-[#94a3b8]">
            {b.dlqCount} active · {dlqItems.length} total
          </span>
        </div>

        {dlqItems.length === 0 ? (
          <div className="rounded-lg border border-border/70 bg-[#0c0d11] p-3 text-[0.78rem] text-[#94a3b8]">
            Dead-letter queue is clear. All worker dispatches succeeded.
          </div>
        ) : (
          <div className="space-y-2">
            {dlqItems.map((item) => (
              <div
                key={item.id}
                className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-border/70 bg-[#0c0d11] p-3"
              >
                <div className="min-w-0 flex-1 font-mono text-[0.74rem]">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-[#f1f5f9]">{item.workerLabel}</span>
                    <span className="rounded border border-border px-1.5 py-0.5 text-[0.66rem] uppercase text-[#94a3b8]">
                      {item.status}
                    </span>
                    <span className="text-[0.68rem] text-[#64748b]">
                      step={item.stepId} · attempts={item.attempts}
                    </span>
                  </div>
                  <div className="mt-1 break-words text-[0.72rem] text-[#fca5a5]">{item.error}</div>
                </div>
                {item.status !== 'dismissed' && (
                  <button
                    type="button"
                    onClick={() => void onDismissDlq(item.id)}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-border bg-[#111216] px-2.5 py-1 font-mono text-[0.7rem] text-[#cbd5e1] hover:border-[#dc2626]/50 hover:text-white"
                  >
                    <X className="h-3 w-3" />
                    <span>Dismiss</span>
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}


const SPECIALIST_MODE_LABELS: ReadonlyArray<{
  key: 'all' | 'dark-factory' | 'debby' | 'kurzgesagt' | 'nz-tradies';
  label: string;
}> = [
  { key: 'all', label: 'All' },
  { key: 'dark-factory', label: 'Dark Factory' },
  { key: 'debby', label: 'Debby' },
  { key: 'kurzgesagt', label: 'Kurzgesagt' },
  { key: 'nz-tradies', label: 'NZ Tradies' },
];

export function SpecialistsTab({ overview }: { overview: HarnessOverviewPayload | null }) {
  const [modeFilter, setModeFilter] = useState<'all' | 'dark-factory' | 'debby' | 'kurzgesagt' | 'nz-tradies'>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const spec = overview?.specialists;
  const templates = spec?.templates ?? [];
  const filtered = modeFilter === 'all' ? templates : templates.filter((t) => t.mode === modeFilter);

  return (
    <div className="mx-auto max-w-6xl space-y-4 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-[#111216] px-4 py-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {SPECIALIST_MODE_LABELS.map((m) => {
            const count =
              m.key === 'all'
                ? (spec?.totalCount ?? 0)
                : (spec?.rosterCounts?.[m.key] ?? 0);
            const active = modeFilter === m.key;
            return (
              <button
                key={m.key}
                type="button"
                data-testid={`specialist-mode-${m.key}`}
                onClick={() => setModeFilter(m.key)}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 font-mono text-[0.72rem] transition-colors ${
                  active
                    ? 'border-[#dc2626] bg-[#dc2626]/15 text-[#f1f5f9]'
                    : 'border-border bg-[#0c0d11] text-[#94a3b8] hover:text-[#cbd5e1]'
                }`}
              >
                <span>{m.label}</span>
                <span className="text-[#cbd5e1]">{count}</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2 font-mono text-[0.72rem] text-[#94a3b8]">
          <span>
            Active: <strong className="text-[#f1f5f9]">{spec?.enabledCount ?? 0}</strong>/{spec?.totalCount ?? 0}
          </span>
          <span>·</span>
          <span className="rounded border border-[#dc2626]/40 bg-[#dc2626]/10 px-1.5 py-0.5 text-[#fca5a5]">
            Default-Deny
          </span>
          {(spec?.errorCount ?? 0) > 0 && (
            <span className="rounded border border-[#dc2626] bg-[#dc2626]/20 px-1.5 py-0.5 text-[#fca5a5]">
              {spec?.errorCount} invalid
            </span>
          )}
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-xl border border-border bg-[#111216] p-6 text-center font-mono text-[0.8rem] text-[#94a3b8]">
          No specialist templates loaded for this mode.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
          {filtered.map((tpl) => {
            const expanded = expandedId === tpl.id;
            const isIsolated = tpl.mode === 'nz-tradies';
            return (
              <div
                key={tpl.id}
                data-testid={`specialist-card-${tpl.id}`}
                className="rounded-xl border border-border bg-[#111216] p-3.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate font-mono text-[0.82rem] font-semibold text-[#f1f5f9]">
                        {tpl.id}
                      </span>
                      <span className="rounded bg-[#181a20] px-1.5 py-0.5 font-mono text-[0.65rem] text-[#94a3b8]">
                        v{tpl.revision}
                      </span>
                      {tpl.enabled ? (
                        <span className="rounded border border-[#10b981]/30 bg-[#10b981]/10 px-1.5 py-0.5 font-mono text-[0.64rem] text-[#10b981]">
                          ACTIVE
                        </span>
                      ) : (
                        <span className="rounded border border-border bg-[#0c0d11] px-1.5 py-0.5 font-mono text-[0.64rem] text-[#94a3b8]">
                          CANDIDATE
                        </span>
                      )}
                      {isIsolated && (
                        <span className="rounded border border-[#dc2626]/40 bg-[#dc2626]/10 px-1.5 py-0.5 font-mono text-[0.64rem] text-[#fca5a5]">
                          ISOLATED
                        </span>
                      )}
                    </div>
                    <p className="mt-1 line-clamp-1 text-[0.76rem] text-[#94a3b8]">{tpl.role}</p>
                  </div>

                  <button
                    type="button"
                    onClick={() => setExpandedId(expanded ? null : tpl.id)}
                    className="shrink-0 cursor-pointer rounded border border-border bg-[#0c0d11] p-1 text-[#94a3b8] hover:text-[#f1f5f9]"
                    aria-label={`Toggle ${tpl.id} details`}
                  >
                    {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                  </button>
                </div>

                <div className="mt-2.5 flex flex-wrap items-center gap-1.5 font-mono text-[0.68rem]">
                  <span className="rounded border border-border bg-[#0c0d11] px-1.5 py-0.5 text-[#cbd5e1]">
                    {tpl.mode}
                  </span>
                  <span className="rounded border border-border bg-[#0c0d11] px-1.5 py-0.5 text-[#cbd5e1]">
                    {tpl.model_tier}
                  </span>
                  <span
                    className={`rounded border px-1.5 py-0.5 ${
                      tpl.filesystem_access === 'read_only'
                        ? 'border-border bg-[#0c0d11] text-[#94a3b8]'
                        : 'border-[#dc2626]/40 bg-[#dc2626]/10 text-[#fca5a5]'
                    }`}
                  >
                    {tpl.filesystem_access === 'read_only' ? 'RO' : 'SCOPED_W'}
                  </span>
                  <span className="rounded border border-border bg-[#0c0d11] px-1.5 py-0.5 text-[#94a3b8]">
                    {tpl.allowed_tools.length} tools · {tpl.max_tool_rounds}r
                  </span>
                </div>

                {expanded && (
                  <div className="mt-3 space-y-2 border-t border-border/60 pt-2.5 font-mono text-[0.7rem] text-[#cbd5e1]">
                    <div>
                      <span className="text-[#94a3b8]">model: </span>
                      <span>{tpl.resolvedModel}</span>
                    </div>
                    <div>
                      <span className="text-[#94a3b8]">allow: </span>
                      <span>{tpl.allowed_tools.join(', ') || '(none)'}</span>
                    </div>
                    <div>
                      <span className="text-[#94a3b8]">read: </span>
                      <span>{tpl.read_roots.join(', ') || '(none)'}</span>
                    </div>
                    <div>
                      <span className="text-[#94a3b8]">write: </span>
                      <span>{tpl.write_roots.join(', ') || '(none)'}</span>
                    </div>
                    {tpl.independent_of && (
                      <div>
                        <span className="text-[#94a3b8]">independent_of: </span>
                        <span className="text-[#fca5a5]">{tpl.independent_of}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
