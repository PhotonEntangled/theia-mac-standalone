import { useEffect, useState } from 'react';
import {
  Activity,
  Bot,
  Clock,
  Cpu,
  FileText,
  Keyboard,
  Layers,
  Shield,
  Sliders,
  Wrench,
  X,
} from 'lucide-react';
import { HarnessTelemetryStrip, type HarnessOverviewPayload } from './HarnessInspectorTabs';

export type CoreFourSection =
  | 'agent'
  | 'context'
  | 'model'
  | 'prompt'
  | 'tools'
  | 'cron'
  | 'traces'
  | 'harness'
  | 'hotkeys';

export interface PromptBlockItem {
  id: string;
  label: string;
  category: 'core' | 'extension' | 'memory';
  path: string;
  bytes: number;
  estimatedTokens: number;
  content: string;
}

interface RouterStatusLite {
  activeMode?: string;
  activeModel?: string;
  jevModel?: string;
  jevEnabled?: boolean;
  grokProhibited?: boolean;
  securityLevel?: string;
  shellEnabled?: boolean;
  toolsEnabled?: string[];
  contextGauge?: {
    estimatedTokens?: number;
    maxContextTokens?: number;
    utilizationPct?: number;
    stage?: string;
  };
  pricing?: Record<string, { model?: string; inputPer1M?: number; outputPer1M?: number }>;
  allowedModels?: Array<{ id: string; label: string; tier?: string }>;
}

interface CoreFourModalProps {
  open: boolean;
  onClose: () => void;
  initialSection?: CoreFourSection;
  onOpenHarnessView?: () => void;
  initialOverview?: HarnessOverviewPayload | null;
  initialStatus?: RouterStatusLite | null;
  initialPromptBlocks?: { totalTokens: number; blocks: PromptBlockItem[] } | null;
}

const NAV_GROUPS: Array<{
  heading: string;
  items: Array<{ id: CoreFourSection; label: string; hotkey: string; icon: typeof Sliders }>;
}> = [
  {
    heading: 'ESSENTIALS',
    items: [{ id: 'agent', label: 'Agent settings', hotkey: 'S', icon: Bot }],
  },
  {
    heading: 'CORE FOUR',
    items: [
      { id: 'context', label: 'Context', hotkey: 'C', icon: Layers },
      { id: 'model', label: 'Model', hotkey: 'M', icon: Cpu },
      { id: 'prompt', label: 'Prompt', hotkey: 'P', icon: FileText },
      { id: 'tools', label: 'Tools', hotkey: 'T', icon: Wrench },
    ],
  },
  {
    heading: 'ADVANCED',
    items: [
      { id: 'cron', label: 'Cron / Dream', hotkey: 'R', icon: Clock },
      { id: 'traces', label: 'Traces', hotkey: 'O', icon: Activity },
      { id: 'harness', label: 'Harness', hotkey: 'E', icon: Shield },
      { id: 'hotkeys', label: 'Hotkeys', hotkey: '?', icon: Keyboard },
    ],
  },
];

const HOTKEY_MAP: Record<string, CoreFourSection> = {
  s: 'agent',
  c: 'context',
  m: 'model',
  p: 'prompt',
  t: 'tools',
  r: 'cron',
  o: 'traces',
  e: 'harness',
  '?': 'hotkeys',
};

function fmtK(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}k`;
  return String(tokens);
}

export function CoreFourModal({
  open,
  onClose,
  initialSection = 'agent',
  onOpenHarnessView,
  initialOverview = null,
  initialStatus = null,
  initialPromptBlocks = null,
}: CoreFourModalProps) {
  const [section, setSection] = useState<CoreFourSection>(initialSection);
  const [overview, setOverview] = useState<HarnessOverviewPayload | null>(initialOverview);
  const [status, setStatus] = useState<RouterStatusLite | null>(initialStatus);
  const [promptBlocks, setPromptBlocks] = useState<{ totalTokens: number; blocks: PromptBlockItem[] } | null>(
    initialPromptBlocks,
  );
  const [busyMode, setBusyMode] = useState<'queue' | 'steer'>('queue');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSection(initialSection);
  }, [open, initialSection]);

  useEffect(() => {
    if (!open) return;
    if (initialOverview && initialStatus && initialPromptBlocks) return;
    let cancelled = false;
    setLoading(true);
    Promise.all([
      fetch('/api/aletheia/harness/overview').then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch('/api/aletheia/status').then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch('/api/aletheia/harness/prompt-blocks').then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]).then(([ov, st, pb]) => {
      if (cancelled) return;
      if (ov?.ok) setOverview(ov);
      if (st) setStatus(st);
      if (pb?.ok) setPromptBlocks({ totalTokens: pb.totalTokens ?? 0, blocks: pb.blocks ?? [] });
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [open, initialOverview, initialStatus, initialPromptBlocks]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.metaKey || e.ctrlKey || e.altKey) {
        return;
      }
      const mapped = HOTKEY_MAP[e.key.toLowerCase()] ?? HOTKEY_MAP[e.key];
      if (mapped) {
        e.preventDefault();
        setSection(mapped);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const tools = status?.toolsEnabled ?? [];
  const totalTokens = promptBlocks?.totalTokens ?? 0;
  const primaryBlock = promptBlocks?.blocks?.[0];
  const ctxPct = Math.min(100, Math.max(0, Math.round(status?.contextGauge?.utilizationPct ?? 0)));

  return (
    <div
      data-testid="core-four-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-2 sm:p-6 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="THEIA Core Four Controls"
    >
      <div className="flex h-[92vh] sm:h-[82vh] w-full max-w-5xl flex-col sm:flex-row overflow-hidden rounded-xl border border-cyan-400/30 bg-[#050b12] text-slate-100 shadow-[0_0_40px_rgba(34,211,238,0.12)]">
        {/* Left Sidebar (Desktop) / Top Bar (Mobile) */}
        <aside className="flex shrink-0 flex-col border-b sm:border-b-0 sm:border-r border-cyan-500/20 bg-[#040910] sm:w-56">
          <div className="flex items-center justify-between border-b border-cyan-500/15 px-4 py-3">
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-cyan-400 shadow-[0_0_8px_rgba(34,211,238,0.8)]" />
              <span className="font-mono text-xs font-semibold tracking-[0.16em] text-cyan-200 uppercase">
                Core Four
              </span>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Core Four controls"
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border border-cyan-500/20 text-slate-400 hover:border-cyan-400/50 hover:text-cyan-200"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <nav className="flex flex-row sm:flex-col gap-1 overflow-x-auto sm:overflow-y-auto p-2.5 sm:space-y-3">
            {NAV_GROUPS.map((group) => (
              <div key={group.heading} className="flex sm:flex-col items-center sm:items-stretch gap-1 shrink-0">
                <div className="hidden sm:block px-2 pb-1 font-mono text-[0.62rem] tracking-[0.18em] text-cyan-500/65 uppercase">
                  {group.heading}
                </div>
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const active = section === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-testid={`c4-nav-${item.id}`}
                      onClick={() => setSection(item.id)}
                      className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs transition-all ${
                        active
                          ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-100 shadow-[0_0_12px_rgba(34,211,238,0.14)]'
                          : 'border-transparent text-slate-400 hover:border-cyan-500/20 hover:bg-cyan-950/30 hover:text-slate-200'
                      }`}
                    >
                      <span className="flex items-center gap-2 whitespace-nowrap">
                        <Icon className="h-3.5 w-3.5 text-cyan-400/80" />
                        <span>{item.label}</span>
                      </span>
                      <kbd className="hidden sm:inline-flex h-5 min-w-5 items-center justify-center rounded border border-cyan-500/20 bg-[#07111c] px-1 font-mono text-[0.62rem] text-cyan-300/80">
                        {item.hotkey}
                      </kbd>
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>
        </aside>

        {/* Main Panel */}
        <main className="flex-1 overflow-y-auto bg-[#060d15] p-4 sm:p-6">
          {loading && !overview && !status ? (
            <div className="py-12 text-center font-mono text-xs text-cyan-300/70">
              Loading live Core Four telemetry...
            </div>
          ) : null}

          {section === 'agent' && (
            <div className="space-y-4" data-testid="c4-panel-agent">
              {/* Live Prompt Preview Card (IndyDevDan Screenshot 4) */}
              <section className="rounded-xl border border-cyan-500/20 bg-[#08121d] p-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <FileText className="h-4 w-4 text-cyan-400" />
                    <span className="font-mono text-xs font-semibold text-cyan-100">Prompt</span>
                    <span className="font-mono text-[0.7rem] text-cyan-400/75">
                      {fmtK(totalTokens)} tokens
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSection('prompt')}
                    className="cursor-pointer rounded-md border border-cyan-400/35 bg-cyan-500/10 px-2.5 py-1 font-mono text-[0.7rem] text-cyan-200 hover:bg-cyan-500/20"
                  >
                    Open Prompt
                  </button>
                </div>
                <pre className="mt-3 max-h-44 overflow-y-auto whitespace-pre-wrap rounded-lg border border-cyan-500/15 bg-[#040910] p-3 font-mono text-[0.72rem] leading-relaxed text-slate-300">
                  {primaryBlock?.content
                    ? primaryBlock.content.slice(0, 900)
                    : 'Unified THEIA constitution, persona, policy, and working memory blocks.'}
                </pre>
              </section>

              {/* Tools Pill Grid (IndyDevDan Screenshot 4) */}
              <section className="rounded-xl border border-cyan-500/20 bg-[#08121d] p-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Wrench className="h-4 w-4 text-cyan-400" />
                    <span className="font-mono text-xs font-semibold text-cyan-100">Tools</span>
                  </div>
                  <span className="rounded-md border border-cyan-400/30 bg-cyan-500/10 px-2 py-0.5 font-mono text-[0.68rem] text-cyan-200">
                    {tools.length} tools on
                  </span>
                </div>
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {tools.length === 0 ? (
                    <span className="font-mono text-xs text-slate-400">No advertised tools loaded.</span>
                  ) : (
                    tools.map((t) => (
                      <span
                        key={t}
                        className="rounded-md border border-cyan-500/25 bg-[#040910] px-2 py-1 font-mono text-[0.68rem] text-cyan-200/90"
                      >
                        {t}
                      </span>
                    ))
                  )}
                </div>
              </section>

              {/* Execution Controls (When busy + Workspace) */}
              <section className="rounded-xl border border-cyan-500/20 bg-[#08121d] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-xs text-slate-400">When busy</span>
                  <div className="inline-flex rounded-lg border border-cyan-500/25 bg-[#040910] p-0.5">
                    <button
                      type="button"
                      onClick={() => setBusyMode('queue')}
                      className={`cursor-pointer rounded-md px-2.5 py-1 font-mono text-[0.7rem] ${
                        busyMode === 'queue'
                          ? 'bg-cyan-500/25 text-cyan-100'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Queue after the run
                    </button>
                    <button
                      type="button"
                      onClick={() => setBusyMode('steer')}
                      className={`cursor-pointer rounded-md px-2.5 py-1 font-mono text-[0.7rem] ${
                        busyMode === 'steer'
                          ? 'bg-cyan-500/25 text-cyan-100'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Steer the run
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-cyan-500/15 pt-3">
                  <span className="font-mono text-xs text-slate-400">Workspace &amp; Security</span>
                  <div className="flex items-center gap-2 font-mono text-[0.7rem]">
                    <span className="rounded-md border border-cyan-400/35 bg-cyan-500/15 px-2 py-0.5 text-cyan-100">
                      {status?.securityLevel ?? 'L3_DEV'}
                    </span>
                    <span className="text-slate-400">
                      {status?.shellEnabled ? 'Owned roots + shell' : 'Read-only / no-bash'}
                    </span>
                  </div>
                </div>
              </section>
            </div>
          )}

          {section === 'context' && (
            <div className="space-y-4" data-testid="c4-panel-context">
              <h3 className="font-mono text-sm font-semibold text-cyan-100">Context Window &amp; Hygiene</h3>
              <div className="rounded-xl border border-cyan-500/20 bg-[#08121d] p-4 space-y-3">
                <div className="flex items-center justify-between font-mono text-xs">
                  <span className="text-slate-300">Main Session Utilization</span>
                  <span className="text-cyan-300">{ctxPct}% · {status?.contextGauge?.stage ?? 'normal'}</span>
                </div>
                <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#040910] border border-cyan-500/20">
                  <div
                    className={`h-full transition-all ${ctxPct >= 80 ? 'bg-rose-500' : ctxPct >= 60 ? 'bg-amber-400' : 'bg-cyan-400'}`}
                    style={{ width: `${ctxPct}%` }}
                  />
                </div>
                <div className="font-mono text-[0.7rem] text-slate-400">
                  {fmtK(status?.contextGauge?.estimatedTokens ?? 0)} / {fmtK(status?.contextGauge?.maxContextTokens ?? 128000)} tokens
                </div>
              </div>
              {overview?.rules?.bootReceipt && (
                <div className="rounded-xl border border-cyan-500/20 bg-[#08121d] p-4 font-mono text-xs space-y-1.5">
                  <div className="text-cyan-200 font-semibold">Boot Snapshot Receipt</div>
                  <pre className="whitespace-pre-wrap text-[0.68rem] text-slate-400">{JSON.stringify(overview.rules.bootReceipt, null, 2)}</pre>
                </div>
              )}
            </div>
          )}

          {section === 'model' && (
            <div className="space-y-4" data-testid="c4-panel-model">
              <div className="flex items-center justify-between">
                <h3 className="font-mono text-sm font-semibold text-cyan-100">Model Stack &amp; JEV Router</h3>
                <span className="rounded border border-emerald-400/35 bg-emerald-500/10 px-2 py-0.5 font-mono text-[0.68rem] text-emerald-300">
                  ZERO Grok/xAI Policy Active
                </span>
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {[
                  { tier: 'Active Mode', val: status?.activeMode ?? 'auto' },
                  { tier: 'Active Model', val: status?.activeModel ?? '—' },
                  { tier: 'JEV System-1 Router', val: status?.jevModel ?? '—' },
                  { tier: 'Talk Tier', val: status?.pricing?.talk?.model ?? '—' },
                  { tier: 'Value / Coding Tier', val: status?.pricing?.value?.model ?? '—' },
                  { tier: 'Deep / Coordinator Tier', val: status?.pricing?.deep?.model ?? '—' },
                  { tier: 'Worker Tier', val: status?.pricing?.worker?.model ?? '—' },
                ].map((row) => (
                  <div key={row.tier} className="rounded-xl border border-cyan-500/20 bg-[#08121d] p-3">
                    <div className="font-mono text-[0.65rem] uppercase tracking-wider text-cyan-400/75">
                      {row.tier}
                    </div>
                    <div className="mt-1 truncate font-mono text-xs text-slate-100">{row.val}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {section === 'prompt' && (
            <div className="space-y-3" data-testid="c4-panel-prompt">
              <div className="flex items-center justify-between">
                <h3 className="font-mono text-sm font-semibold text-cyan-100">
                  Composed Prompt Blocks ({fmtK(totalTokens)} tokens)
                </h3>
                <span className="font-mono text-[0.68rem] text-cyan-400/80">Read-only live inspection</span>
              </div>
              {(promptBlocks?.blocks ?? []).map((blk) => (
                <section
                  key={blk.id}
                  data-testid={`prompt-block-${blk.id}`}
                  className="rounded-xl border border-cyan-500/20 bg-[#08121d] p-3.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-cyan-500/15 pb-2">
                    <div className="flex items-center gap-2">
                      <span className="rounded border border-cyan-400/30 bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[0.62rem] uppercase text-cyan-200">
                        {blk.category}
                      </span>
                      <span className="font-mono text-xs font-semibold text-slate-100">{blk.label}</span>
                      <span className="hidden sm:inline font-mono text-[0.66rem] text-slate-500">{blk.path}</span>
                    </div>
                    <span className="font-mono text-[0.68rem] text-cyan-300">{blk.estimatedTokens} tokens</span>
                  </div>
                  <pre className="mt-2.5 max-h-48 overflow-y-auto whitespace-pre-wrap font-mono text-[0.72rem] leading-relaxed text-slate-300">
                    {blk.content}
                  </pre>
                </section>
              ))}
            </div>
          )}

          {section === 'tools' && (
            <div className="space-y-4" data-testid="c4-panel-tools">
              <div className="flex items-center justify-between">
                <h3 className="font-mono text-sm font-semibold text-cyan-100">Advertised Tool Inventory</h3>
                <span className="font-mono text-xs text-cyan-300">{tools.length} active</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {tools.map((t) => (
                  <span
                    key={t}
                    className="rounded-lg border border-cyan-400/30 bg-[#08121d] px-2.5 py-1.5 font-mono text-xs text-cyan-100"
                  >
                    {t}
                  </span>
                ))}
              </div>
            </div>
          )}

          {section === 'cron' && (
            <div className="space-y-4" data-testid="c4-panel-cron">
              <h3 className="font-mono text-sm font-semibold text-cyan-100">Dream Factory &amp; Scheduled Runs</h3>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="rounded-xl border border-cyan-500/20 bg-[#08121d] p-3.5">
                  <div className="font-mono text-[0.65rem] uppercase text-cyan-400/75">Autonomy Level</div>
                  <div className="mt-1 font-mono text-base font-semibold text-slate-100">
                    {overview?.dreamFactory?.autonomy_level ?? 'L0'}
                  </div>
                </div>
                <div className="rounded-xl border border-cyan-500/20 bg-[#08121d] p-3.5">
                  <div className="font-mono text-[0.65rem] uppercase text-cyan-400/75">Nightly Spend / Cap</div>
                  <div className="mt-1 font-mono text-base font-semibold text-slate-100">
                    ${(overview?.dreamFactory?.nightly_spend_usd ?? 0).toFixed(2)} / ${(overview?.dreamFactory?.nightly_budget_cap_usd ?? 0).toFixed(2)}
                  </div>
                </div>
                <div className="rounded-xl border border-cyan-500/20 bg-[#08121d] p-3.5">
                  <div className="font-mono text-[0.65rem] uppercase text-cyan-400/75">24h Runs</div>
                  <div className="mt-1 font-mono text-base font-semibold text-slate-100">
                    {overview?.dreamFactory?.runs_24h ?? 0}
                  </div>
                </div>
              </div>
              {overview?.dreamFactory?.last_run && (
                <div className="rounded-xl border border-cyan-500/20 bg-[#08121d] p-4 font-mono text-xs text-slate-300 space-y-1">
                  <div className="text-cyan-200 font-semibold">Last Run: {overview.dreamFactory.last_run.run_id}</div>
                  <div>Status: {overview.dreamFactory.last_run.status} · Verdict: {overview.dreamFactory.last_run.verdict}</div>
                  <div className="text-slate-400">{overview.dreamFactory.last_run.summary}</div>
                </div>
              )}
            </div>
          )}

          {section === 'traces' && (
            <div className="space-y-4" data-testid="c4-panel-traces">
              <h3 className="font-mono text-sm font-semibold text-cyan-100">Level 3 Factory Telemetry &amp; Traces</h3>
              <HarnessTelemetryStrip telemetry={overview?.telemetry} />
            </div>
          )}

          {section === 'harness' && (
            <div className="space-y-4" data-testid="c4-panel-harness">
              <div className="flex items-center justify-between">
                <h3 className="font-mono text-sm font-semibold text-cyan-100">Harness &amp; Specialists Roster</h3>
                {onOpenHarnessView && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenHarnessView();
                    }}
                    className="cursor-pointer rounded-md border border-cyan-400/40 bg-cyan-500/15 px-3 py-1 font-mono text-xs text-cyan-100 hover:bg-cyan-500/25"
                  >
                    Open Full Harness
                  </button>
                )}
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {(overview?.specialists?.templates ?? []).map((tpl) => (
                  <div key={tpl.id} className="rounded-xl border border-cyan-500/20 bg-[#08121d] p-3">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-xs font-semibold text-cyan-100">{tpl.id}</span>
                      <span className="rounded border border-cyan-500/25 bg-[#040910] px-1.5 py-0.5 font-mono text-[0.64rem] text-cyan-300">
                        {tpl.model_tier}
                      </span>
                    </div>
                    <div className="mt-1 font-mono text-[0.68rem] text-slate-400">
                      {tpl.resolvedModel} · {tpl.allowed_tools.length} tools
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {section === 'hotkeys' && (
            <div className="space-y-3" data-testid="c4-panel-hotkeys">
              <h3 className="font-mono text-sm font-semibold text-cyan-100">Keyboard Shortcuts</h3>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {NAV_GROUPS.flatMap((g) => g.items).map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between rounded-lg border border-cyan-500/20 bg-[#08121d] px-3 py-2 font-mono text-xs"
                  >
                    <span className="text-slate-300">{item.label}</span>
                    <kbd className="rounded border border-cyan-400/35 bg-[#040910] px-2 py-0.5 text-cyan-200">
                      {item.hotkey}
                    </kbd>
                  </div>
                ))}
                <div className="flex items-center justify-between rounded-lg border border-cyan-500/20 bg-[#08121d] px-3 py-2 font-mono text-xs">
                  <span className="text-slate-300">Toggle Core Four Modal</span>
                  <kbd className="rounded border border-cyan-400/35 bg-[#040910] px-2 py-0.5 text-cyan-200">
                    Ctrl + ,
                  </kbd>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
