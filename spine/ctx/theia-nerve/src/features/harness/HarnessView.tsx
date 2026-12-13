import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Save,
  ShieldCheck,
  FileText,
  Users,
  RefreshCw,
  Check,
  ArrowLeft,
  ChevronRight,
  Sparkles,
  GitMerge,
  Activity,
} from 'lucide-react';
import {
  ConsolidationsTab,
  OpsBudgetsTab,
  SkillsRulesTab,
  SpecialistsTab,
  formatDreamTimestampNz,
  type HarnessOverviewPayload,
} from './HarnessInspectorTabs';

interface WorkspaceFileItem {
  key: string;
  filename: string;
  group?: 'prompts' | 'teams';
  exists: boolean;
  size: number;
}

type SecurityLevel = 'L3_DEV' | 'L4_PINNED' | 'L5_NO_BASH';
type HarnessTabKey = 'prompts' | 'skills_rules' | 'specialists' | 'consolidations' | 'ops_budgets';

const SECURITY_OPTIONS: ReadonlyArray<{ level: SecurityLevel; short: string; title: string }> = [
  { level: 'L3_DEV', short: 'L3', title: 'L3_DEV: Sandboxed shell (L0 regex + L6 Jev)' },
  { level: 'L4_PINNED', short: 'L4', title: 'L4_PINNED: Pinned read-only/immutable scripts only (2 KB cap)' },
  { level: 'L5_NO_BASH', short: 'L5', title: 'L5_NO_BASH: Shell tool stripped & blocked (HTTP 403)' },
];

interface RouterStatusPayload {
  talkModel: string;
  valueModel?: string;
  fastAltModel: string;
  deepModel: string;
  workerModel: string;
  openRouterKeyMasked: string;
  grokProhibited: boolean;
  claudeProhibited: boolean;
  securityLevel?: SecurityLevel;
  shellEnabled?: boolean;
  activeWriterLeases?: number;
  services?: {
    durablePi: string;
    voiceGpu: string;
  };
  pricing?: {
    talk?: { promptPer1M: number; completionPer1M: number };
    value?: { promptPer1M: number; completionPer1M: number };
    fastAlt?: { promptPer1M: number; completionPer1M: number };
    deep?: { promptPer1M: number; completionPer1M: number };
    worker?: { promptPer1M: number; completionPer1M: number };
  };
}

export function HarnessView() {
  const [activeTab, setActiveTab] = useState<HarnessTabKey>('prompts');
  const [files, setFiles] = useState<WorkspaceFileItem[]>([]);
  const [selectedKey, setSelectedKey] = useState<string>('talkPersona');
  const [content, setContent] = useState<string>('');
  const [savedContent, setSavedContent] = useState<string>('');
  const [loadingFile, setLoadingFile] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveBanner, setSaveBanner] = useState<string | null>(null);
  const [status, setStatus] = useState<RouterStatusPayload | null>(null);
  const [overview, setOverview] = useState<HarnessOverviewPayload | null>(null);
  const [busyConsolidationId, setBusyConsolidationId] = useState<string | null>(null);
  const [updatingSecurity, setUpdatingSecurity] = useState(false);
  const [mobileShowEditor, setMobileShowEditor] = useState(false);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const loadFilesAndStatus = useCallback(async () => {
    try {
      const [wsRes, stRes, ovRes] = await Promise.all([
        fetch('/api/workspace').then((r) => (r.ok ? r.json() : null)),
        fetch('/api/aletheia/status').then((r) => (r.ok ? r.json() : null)),
        fetch('/api/aletheia/harness/overview').then((r) => (r.ok ? r.json() : null)),
      ]);
      if (wsRes?.ok && Array.isArray(wsRes.files)) {
        setFiles(wsRes.files);
      }
      if (stRes?.ok) {
        setStatus(stRes);
      }
      if (ovRes?.ok) {
        setOverview(ovRes);
      }
    } catch {
      // ignore
    }
  }, []);

  const loadFile = useCallback(async (key: string) => {
    setLoadingFile(true);
    setSaveBanner(null);
    try {
      const res = await fetch(`/api/workspace/${encodeURIComponent(key)}`);
      const data = await res.json();
      if (data?.ok) {
        setContent(data.content || '');
        setSavedContent(data.content || '');
      } else {
        setContent('');
        setSavedContent('');
      }
    } catch {
      setContent('');
      setSavedContent('');
    } finally {
      setLoadingFile(false);
    }
  }, []);

  useEffect(() => {
    void loadFilesAndStatus();
  }, [loadFilesAndStatus]);

  useEffect(() => {
    void loadFile(selectedKey);
  }, [selectedKey, loadFile]);

  const handleSave = useCallback(async () => {
    setSaving(true);
    setSaveBanner(null);
    try {
      const res = await fetch(`/api/workspace/${encodeURIComponent(selectedKey)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content }),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'Save failed');
      }
      setSavedContent(content);
      setSaveBanner('Saved');
      setTimeout(() => setSaveBanner(null), 2200);
    } catch (err) {
      setSaveBanner(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  }, [content, selectedKey]);

  const handleSelectFile = useCallback((key: string) => {
    setSelectedKey(key);
    setMobileShowEditor(true);
  }, []);

  const handleSetSecurityLevel = useCallback(async (level: SecurityLevel) => {
    if (updatingSecurity || status?.securityLevel === level) return;
    setUpdatingSecurity(true);
    try {
      const res = await fetch('/api/aletheia/security/mode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ level, actor: 'harness-ui' }),
      });
      const data = await res.json();
      if (res.ok && data?.ok) {
        setStatus((prev) =>
          prev
            ? {
                ...prev,
                securityLevel: data.securityLevel,
                shellEnabled: data.shellEnabled,
              }
            : prev,
        );
        void loadFilesAndStatus();
      }
    } catch {
      // ignore
    } finally {
      setUpdatingSecurity(false);
    }
  }, [status?.securityLevel, updatingSecurity, loadFilesAndStatus]);

  const handleConsolidationAction = useCallback(
    async (id: string, action: 'stage_briefing' | 'dismiss') => {
      setBusyConsolidationId(id);
      try {
        const res = await fetch(
          `/api/aletheia/harness/consolidations/${encodeURIComponent(id)}/action`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action }),
          },
        );
        if (res.ok) {
          await loadFilesAndStatus();
        }
      } finally {
        setBusyConsolidationId(null);
      }
    },
    [loadFilesAndStatus],
  );

  const handleUpdateBudget = useCallback(
    async (dailyCapUsd: number, perRunCapUsd: number) => {
      const res = await fetch('/api/aletheia/budget', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dailyCapUsd, perRunCapUsd }),
      });
      if (res.ok) {
        await loadFilesAndStatus();
      }
    },
    [loadFilesAndStatus],
  );

  const handleDismissDlq = useCallback(
    async (id: string) => {
      const res = await fetch(`/api/aletheia/dlq/${encodeURIComponent(id)}/dismiss`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: 'Dismissed from Harness Inspector' }),
      });
      if (res.ok) {
        await loadFilesAndStatus();
      }
    },
    [loadFilesAndStatus],
  );

  const handleTestNtfy = useCallback(async () => {
    const res = await fetch('/api/aletheia/notify/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    return (await res.json()) as {
      ok: boolean;
      sent?: boolean;
      skipped?: boolean;
      reason?: string;
      error?: string;
    };
  }, []);

  useEffect(() => {
    if (mobileShowEditor && scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
  }, [mobileShowEditor]);

  const isDirty = content !== savedContent;
  const promptFiles = files.filter((f) => f.group !== 'teams');
  const teamFiles = files.filter((f) => f.group === 'teams');
  const selectedFile = files.find((f) => f.key === selectedKey);

  const pendingConsolidations =
    overview?.dream?.pending_count ??
    overview?.consolidations?.pending_count ??
    overview?.consolidations?.counts?.ai_proposed ??
    0;
  const dreamRuns24h = overview?.dream?.runs_24h ?? overview?.consolidations?.runs_24h ?? 0;
  const dreamAdditions24h = overview?.dream?.additions_24h ?? overview?.consolidations?.additions_24h ?? 0;
  const lastDreamRunAt =
    overview?.dream?.last_successful_run_at ?? overview?.consolidations?.last_successful_run_at ?? null;
  const activeDlqCount = overview?.budget?.dlqCount ?? 0;
  const hideHeaderOnMobileEditor = activeTab === 'prompts' && mobileShowEditor;

  return (
    <div
      ref={scrollContainerRef}
      className={`flex h-full min-h-0 flex-1 flex-col overflow-x-hidden bg-transparent text-[#f1f5f9] ${
        hideHeaderOnMobileEditor
          ? 'overflow-hidden'
          : 'overflow-y-auto overscroll-y-contain touch-pan-y lg:overflow-hidden'
      }`}
    >
      {/* Live Model Tiers, Governance Strip & Unified Inspector Tabs */}
      <div
        className={`shrink-0 theia-holo-glass border-b px-4 pt-3.5 pb-0 sm:px-6 sm:pt-4 ${
          hideHeaderOnMobileEditor ? 'hidden lg:block' : 'block'
        }`}
      >
        <div className="mx-auto max-w-6xl">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h1 className="text-[1rem] font-semibold text-[#f1f5f9]">Harness &amp; Model Router</h1>
              <p className="text-[0.8rem] text-[#94a3b8]">
                Prompts, skills, Dream Mode consolidations, writer leases, and live spend caps
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 font-mono text-[0.74rem]">
              <div
                role="group"
                aria-label="Tool security level"
                className="inline-flex items-center rounded-md border border-border bg-[#111216] p-0.5"
              >
                {SECURITY_OPTIONS.map((opt) => {
                  const active = (status?.securityLevel || 'L3_DEV') === opt.level;
                  const activeStyle =
                    opt.level === 'L5_NO_BASH'
                      ? 'bg-[#dc2626] text-white'
                      : 'bg-[#181a20] text-[#f1f5f9] border border-[rgba(226,232,240,0.22)]';
                  return (
                    <button
                      key={opt.level}
                      type="button"
                      disabled={updatingSecurity}
                      onClick={() => void handleSetSecurityLevel(opt.level)}
                      title={opt.title}
                      data-testid={`security-level-${opt.short.toLowerCase()}`}
                      className={`cursor-pointer rounded px-2 py-0.5 text-[0.72rem] font-semibold transition-colors disabled:opacity-60 ${
                        active ? activeStyle : 'text-[#94a3b8] hover:text-[#f1f5f9]'
                      }`}
                    >
                      {opt.short}
                    </button>
                  );
                })}
              </div>
              <span className="inline-flex items-center gap-1.5 rounded-md border border-[#10b981]/30 bg-[#10b981]/10 px-2.5 py-1 text-[#10b981]">
                <ShieldCheck className="h-3.5 w-3.5" />
                Grok &amp; Claude Banned
              </span>
              <span className="rounded-md border border-border bg-[#111216] px-2.5 py-1 text-[#cbd5e1]">
                Key: {status?.openRouterKeyMasked || 'sk-or-v1-...'}
              </span>
              <button
                type="button"
                onClick={() => void loadFilesAndStatus()}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border bg-[#111216] px-2 py-1 text-[#94a3b8] hover:text-[#f1f5f9]"
                title="Refresh status"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-border bg-[#111216] p-3">
              <div className="text-[0.72rem] font-medium uppercase tracking-wider text-[#94a3b8]">Talk Tier (Default)</div>
              <div className="mt-1 truncate font-mono text-[0.82rem] font-semibold text-[#f1f5f9]">
                {status?.talkModel || 'deepseek/deepseek-v4.1-flash-1017'}
              </div>
              <div className="mt-1 font-mono text-[0.72rem] text-[#10b981]">
                ${status?.pricing?.talk?.promptPer1M ?? 0.02} / ${status?.pricing?.talk?.completionPer1M ?? 0.2} per 1M · reasoning off
              </div>
            </div>

            <div className="rounded-xl border border-border bg-[#111216] p-3">
              <div className="text-[0.72rem] font-medium uppercase tracking-wider text-[#94a3b8]">Value / Auto-Escalate</div>
              <div className="mt-1 truncate font-mono text-[0.82rem] font-semibold text-[#fbbf24]">
                {status?.valueModel || status?.fastAltModel || 'z-ai/glm-5.3-flash'}
              </div>
              <div className="mt-1 font-mono text-[0.72rem] text-[#94a3b8]">
                ${status?.pricing?.value?.promptPer1M ?? 0.15} / ${status?.pricing?.value?.completionPer1M ?? 0.5} per 1M
              </div>
            </div>

            <div className="rounded-xl border border-border bg-[#111216] p-3">
              <div className="text-[0.72rem] font-medium uppercase tracking-wider text-[#94a3b8]">Deep / OTR-1.0</div>
              <div className="mt-1 truncate font-mono text-[0.82rem] font-semibold text-[#38bdf8]">
                {status?.deepModel || 'xiaomi/mimo-v2.6-pro'}
              </div>
              <div className="mt-1 font-mono text-[0.72rem] text-[#94a3b8]">
                ${status?.pricing?.deep?.promptPer1M ?? 0.44} / ${status?.pricing?.deep?.completionPer1M ?? 0.87} per 1M
              </div>
            </div>

            <div className="rounded-xl border border-border bg-[#111216] p-3">
              <div className="text-[0.72rem] font-medium uppercase tracking-wider text-[#94a3b8]">Kanban Workers</div>
              <div className="mt-1 truncate font-mono text-[0.82rem] font-semibold text-[#f59e0b]">
                {status?.workerModel || 'deepseek/deepseek-v4.1-flash-1017'}
              </div>
              <div className="mt-1 flex items-center gap-2 font-mono text-[0.72rem] text-[#94a3b8]">
                <span>DPI: <span className={status?.services?.durablePi === 'ok' ? 'text-[#10b981]' : 'text-[#ef4444]'}>{status?.services?.durablePi || 'ok'}</span></span>
                <span>·</span>
                <span>GPU Voice: <span className={status?.services?.voiceGpu === 'ok' ? 'text-[#10b981]' : 'text-[#ef4444]'}>{status?.services?.voiceGpu || 'ok'}</span></span>
              </div>
            </div>
          </div>

          {/* 4-Tab Unified Inspector Bar */}
          <nav
            aria-label="Harness Inspector tabs"
            className="mt-3.5 flex flex-wrap items-center gap-1 border-t border-border/60 pt-2.5"
          >
            {[
              {
                key: 'prompts' as const,
                label: 'Prompts',
                icon: FileText,
                badge: null as number | string | null,
                title: undefined as string | undefined,
              },
              {
                key: 'skills_rules' as const,
                label: 'Skills & Rules',
                icon: Sparkles,
                badge: overview?.skills?.skills?.length ?? null,
              },
              {
                key: 'specialists' as const,
                label: 'Specialists',
                icon: Users,
                badge: overview?.specialists?.totalCount ?? null,
              },
              {
                key: 'consolidations' as const,
                label: 'Consolidations',
                icon: GitMerge,
                badge: pendingConsolidations > 0 ? `${pendingConsolidations} pending` : null,
                title: `Pending AI_PROPOSED proposals (${pendingConsolidations}). Last Dream run: ${formatDreamTimestampNz(lastDreamRunAt)} · 24h runs: ${dreamRuns24h} (+${dreamAdditions24h})`,
              },
              {
                key: 'ops_budgets' as const,
                label: 'Ops & Budgets',
                icon: Activity,
                badge: activeDlqCount > 0 ? activeDlqCount : null,
              },
            ].map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  title={tab.title}
                  data-testid={`harness-tab-${tab.key}`}
                  onClick={() => {
                    setActiveTab(tab.key);
                    if (tab.key !== 'prompts') {
                      setMobileShowEditor(false);
                    }
                  }}
                  className={`inline-flex cursor-pointer items-center gap-1.5 border-b-2 px-3 py-2 text-[0.78rem] font-medium transition-colors ${
                    isActive
                      ? 'border-[#dc2626] text-[#f1f5f9]'
                      : 'border-transparent text-[#94a3b8] hover:text-[#cbd5e1]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span>{tab.label}</span>
                  {tab.badge !== null && (
                    <span
                      className={`rounded-full px-1.5 py-0.5 font-mono text-[0.66rem] leading-none ${
                        isActive
                          ? 'bg-[#dc2626]/20 text-[#fca5a5]'
                          : 'bg-[#181a20] text-[#cbd5e1]'
                      }`}
                    >
                      {tab.badge}
                    </span>
                  )}
                </button>
              );
            })}
            <div
              data-testid="harness-dream-summary-pill"
              className="ml-auto hidden items-center gap-2 py-1.5 font-mono text-[0.7rem] text-[#94a3b8] md:inline-flex"
            >
              <span>Last Dream: <strong className="font-medium text-[#cbd5e1]">{formatDreamTimestampNz(lastDreamRunAt)}</strong></span>
              <span>·</span>
              <span>24h: <strong className="font-medium text-[#10b981]">{dreamRuns24h} runs</strong> (+{dreamAdditions24h})</span>
              <span>·</span>
              <span>Queue: <strong className="font-medium text-[#fca5a5]">{pendingConsolidations} pending</strong></span>
              {overview?.dreamFactory && (
                <>
                  <span>·</span>
                  <span className="rounded border border-[#dc2626]/40 bg-[#dc2626]/10 px-1.5 py-0.5 text-[#fca5a5]">
                    ZTE {overview.dreamFactory.autonomy_level}
                  </span>
                </>
              )}
            </div>
          </nav>
        </div>
      </div>

      {/* Tab Body */}
      {activeTab === 'prompts' && (
        <div
          className={`mx-auto flex w-full max-w-6xl flex-col lg:min-h-0 lg:flex-1 lg:flex-row lg:overflow-hidden ${
            mobileShowEditor ? 'min-h-0 flex-1 overflow-hidden' : 'shrink-0 lg:shrink'
          }`}
        >
          {/* Sidebar file list */}
          <aside
            className={`shrink-0 border-border bg-[#0c0d11]/60 p-3 pb-[max(1.5rem,env(safe-area-inset-bottom))] lg:w-64 lg:border-r lg:pb-3 lg:overflow-y-auto ${
              mobileShowEditor ? 'hidden lg:block' : 'block'
            }`}
          >
            <div className="mb-2 flex items-center gap-1.5 px-2 text-[0.72rem] font-semibold uppercase tracking-wider text-[#94a3b8]">
              <FileText className="h-3.5 w-3.5" />
              <span>Prompts</span>
            </div>
            <div className="flex flex-col gap-1">
              {promptFiles.map((f) => (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => handleSelectFile(f.key)}
                  className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-3 py-2.5 lg:px-2.5 lg:py-2 text-left font-mono text-[0.82rem] lg:text-[0.78rem] transition-colors ${
                    selectedKey === f.key
                      ? 'bg-[#181a20] text-[#f1f5f9] border border-[#dc2626]/40'
                      : 'text-[#94a3b8] hover:bg-[#111216] hover:text-[#f1f5f9] border border-transparent'
                  }`}
                >
                  <span className="truncate">{f.filename}</span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-[#64748b] lg:hidden" />
                </button>
              ))}
            </div>

            <div className="mt-4 mb-2 flex items-center gap-1.5 px-2 text-[0.72rem] font-semibold uppercase tracking-wider text-[#94a3b8]">
              <Users className="h-3.5 w-3.5" />
              <span>Team Pods</span>
            </div>
            <div className="flex flex-col gap-1">
              {teamFiles.map((f) => (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => handleSelectFile(f.key)}
                  className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-3 py-2.5 lg:px-2.5 lg:py-2 text-left font-mono text-[0.82rem] lg:text-[0.78rem] transition-colors ${
                    selectedKey === f.key
                      ? 'bg-[#181a20] text-[#f1f5f9] border border-[#dc2626]/40'
                      : 'text-[#94a3b8] hover:bg-[#111216] hover:text-[#f1f5f9] border border-transparent'
                  }`}
                >
                  <span className="truncate">{f.filename.replace(/^teams\//, '')}</span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-[#64748b] lg:hidden" />
                </button>
              ))}
            </div>
          </aside>

          {/* Main Editor Pane */}
          <section
            className={`min-h-0 flex-1 flex-col overflow-hidden bg-[#09090b] ${
              mobileShowEditor ? 'flex' : 'hidden lg:flex'
            }`}
          >
            <div className="sticky top-0 z-10 flex shrink-0 flex-col gap-2 theia-holo-glass border-b/95 px-3 py-2.5 backdrop-blur sm:px-4 lg:static lg:flex-row lg:items-center lg:justify-between lg:bg-[#0c0d11]/40">
              <div className="flex items-center justify-between gap-2 lg:contents">
                <button
                  type="button"
                  onClick={() => setMobileShowEditor(false)}
                  data-testid="harness-back-to-files"
                  className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-[#111216] px-2.5 py-1.5 text-[0.8rem] font-medium text-[#f1f5f9] transition-colors hover:border-[rgba(226,232,240,0.22)] hover:bg-[#181a20] lg:hidden"
                >
                  <ArrowLeft className="h-4 w-4 shrink-0" />
                  <span>Back to files</span>
                </button>

                <div className="hidden min-w-0 items-center gap-2 lg:flex">
                  <span className="truncate font-mono text-[0.82rem] font-medium text-[#f1f5f9]">
                    {selectedFile?.filename || selectedKey}
                  </span>
                  {isDirty && (
                    <span className="shrink-0 rounded-full bg-[#f59e0b]/15 px-2 py-0.5 text-[0.7rem] font-medium text-[#f59e0b]">
                      Unsaved
                    </span>
                  )}
                  {saveBanner && (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#10b981]/15 px-2 py-0.5 text-[0.7rem] font-medium text-[#10b981]">
                      <Check className="h-3 w-3" />
                      {saveBanner}
                    </span>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  {isDirty && (
                    <span className="rounded-full bg-[#f59e0b]/15 px-2 py-0.5 text-[0.7rem] font-medium text-[#f59e0b] lg:hidden">
                      Unsaved
                    </span>
                  )}
                  {saveBanner && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-[#10b981]/15 px-2 py-0.5 text-[0.7rem] font-medium text-[#10b981] lg:hidden">
                      <Check className="h-3 w-3" />
                      {saveBanner}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleSave()}
                    disabled={!isDirty || saving}
                    className="flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg bg-[#dc2626] px-3 py-1.5 text-[0.8rem] font-medium text-white transition-colors hover:bg-[#b91c1c] disabled:cursor-not-allowed disabled:bg-[#181a20] disabled:text-[#64748b] lg:min-h-0"
                  >
                    <Save className="h-3.5 w-3.5" />
                    <span>{saving ? 'Saving...' : 'Save'}</span>
                  </button>
                </div>
              </div>

              <div className="truncate font-mono text-[0.78rem] text-[#94a3b8] lg:hidden">
                {selectedFile?.filename || selectedKey}
              </div>
            </div>

            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-y-contain p-3 pb-[max(0.75rem,calc(env(safe-area-inset-bottom,0px)*0.5))] sm:p-4">
              {loadingFile ? (
                <div className="flex flex-1 items-center justify-center text-[0.85rem] text-[#94a3b8]">
                  Loading file...
                </div>
              ) : (
                <textarea
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  spellCheck={false}
                  className="min-h-0 w-full flex-1 resize-none overflow-y-auto rounded-xl border border-border bg-[#111216] p-3.5 sm:p-4 font-mono text-[16px] sm:text-[0.84rem] leading-relaxed text-[#f1f5f9] focus:border-[#dc2626]/60 focus:outline-none"
                />
              )}
            </div>
          </section>
        </div>
      )}

      {activeTab === 'skills_rules' && (
        <div className="shrink-0 pb-[max(1.5rem,env(safe-area-inset-bottom))] lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:overscroll-y-contain lg:pb-0">
          <SkillsRulesTab overview={overview} />
        </div>
      )}

      {activeTab === 'specialists' && (
        <div className="shrink-0 pb-[max(1.5rem,env(safe-area-inset-bottom))] lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:overscroll-y-contain lg:pb-0">
          <SpecialistsTab overview={overview} />
        </div>
      )}

      {activeTab === 'consolidations' && (
        <div className="shrink-0 pb-[max(1.5rem,env(safe-area-inset-bottom))] lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:overscroll-y-contain lg:pb-0">
          <ConsolidationsTab
            overview={overview}
            onAction={handleConsolidationAction}
            busyId={busyConsolidationId}
          />
        </div>
      )}

      {activeTab === 'ops_budgets' && (
        <div className="shrink-0 pb-[max(1.5rem,env(safe-area-inset-bottom))] lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:overscroll-y-contain lg:pb-0">
          <OpsBudgetsTab
            overview={overview}
            onUpdateBudget={handleUpdateBudget}
            onDismissDlq={handleDismissDlq}
            onTestNtfy={handleTestNtfy}
          />
        </div>
      )}
    </div>
  );
}
