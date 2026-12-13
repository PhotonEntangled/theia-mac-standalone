import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  DollarSign,
  FileCode2,
  GitCompare,
  Layers,
  PauseCircle,
  ShieldAlert,
  ShieldCheck,
  Table2,
  XCircle,
} from 'lucide-react';
import type {
  DecideBriefingPayload,
  StopBriefingRecord,
  WorkerEnvelopeVisualArtifact,
} from './types';

interface StopBriefingCardProps {
  briefing: StopBriefingRecord;
  busy?: boolean;
  onDecide: (id: string, payload: DecideBriefingPayload) => Promise<unknown>;
}

type ArmedDecision =
  | { action: 'approve'; label: string }
  | { action: 'reject'; label: string }
  | { action: 'defer'; label: string }
  | { action: 'option'; decisionCode: string; optionCode: string; label: string };

const REVIEW_WINDOW_SEC = 15 * 60;

function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0s';
  if (sec < 60) return `${Math.round(sec)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}m ${s}s`;
}

function formatCountdown(createdAt: number, nowMs: number): { text: string; overdue: boolean } {
  const elapsedSec = Math.max(0, Math.floor((nowMs - createdAt) / 1000));
  const remainingSec = REVIEW_WINDOW_SEC - elapsedSec;
  if (remainingSec > 0) {
    const m = Math.floor(remainingSec / 60);
    const s = remainingSec % 60;
    return {
      text: `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')} SLA`,
      overdue: false,
    };
  }
  const overMin = Math.floor(Math.abs(remainingSec) / 60);
  return {
    text: overMin < 60 ? `+${overMin}m WAITING` : `+${Math.floor(overMin / 60)}h WAITING`,
    overdue: true,
  };
}

function formatUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return '$0.00';
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

function formatBytes(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

function parseMarkdownTable(content: string): { headers: string[]; rows: string[][] } | null {
  const lines = content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2 || !lines[0].includes('|')) return null;

  const splitRow = (line: string) =>
    line
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((cell) => cell.trim());

  const headers = splitRow(lines[0]);
  const isSeparator = (line: string) => /^\|?[\s:-]+\|/.test(line);
  const dataLines = isSeparator(lines[1]) ? lines.slice(2) : lines.slice(1);
  const rows = dataLines.filter((l) => l.includes('|')).map(splitRow);
  if (headers.length === 0) return null;
  return { headers, rows };
}

function VisualArtifactPreview({ visual }: { visual: WorkerEnvelopeVisualArtifact }) {
  if (visual.kind === 'image') {
    const safeSrc =
      visual.content.startsWith('https://') ||
      visual.content.startsWith('http://') ||
      visual.content.startsWith('/') ||
      visual.content.startsWith('data:image/')
        ? visual.content
        : null;
    if (safeSrc) {
      return (
        <div className="overflow-hidden rounded-md border border-[#cbd5e1]/15 bg-[#0b0c10] p-2">
          <img
            src={safeSrc}
            alt="Stop-Briefing visual artifact"
            className="max-h-56 w-full rounded object-contain"
          />
        </div>
      );
    }
  }

  if (visual.kind === 'table') {
    const parsed = parseMarkdownTable(visual.content);
    if (parsed) {
      return (
        <div className="overflow-x-auto rounded-md border border-[#cbd5e1]/15 bg-[#0b0c10]">
          <table className="w-full border-collapse text-left text-[0.76rem]">
            <thead>
              <tr className="border-b border-[#cbd5e1]/15 bg-[#12141c] text-[#cbd5e1]">
                {parsed.headers.map((h, i) => (
                  <th key={i} className="px-2.5 py-1.5 font-medium whitespace-nowrap">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {parsed.rows.map((row, rIdx) => (
                <tr key={rIdx} className="border-b border-white/5 last:border-b-0">
                  {row.map((cell, cIdx) => (
                    <td key={cIdx} className="px-2.5 py-1.5 text-[#94a3b8]">
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
  }

  if (visual.kind === 'diff') {
    const lines = visual.content.split(/\r?\n/).slice(0, 40);
    return (
      <div className="overflow-x-auto rounded-md border border-[#cbd5e1]/15 bg-[#0b0c10] p-2.5 font-mono text-[0.72rem] leading-relaxed">
        {lines.map((line, idx) => {
          const tone = line.startsWith('+')
            ? 'text-emerald-400 bg-emerald-500/10'
            : line.startsWith('-')
              ? 'text-[#fca5a5] bg-[#dc2626]/15'
              : line.startsWith('@@')
                ? 'text-[#cbd5e1]'
                : 'text-[#94a3b8]';
          return (
            <div key={idx} className={`whitespace-pre px-1 ${tone}`}>
              {line || ' '}
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className="overflow-x-auto rounded-md border border-[#cbd5e1]/15 bg-[#0b0c10] p-2.5">
      <div className="mb-1.5 flex items-center gap-1.5 text-[0.68rem] uppercase tracking-[0.12em] text-[#94a3b8]">
        <Layers className="h-3 w-3 text-[#cbd5e1]" />
        <span>{visual.kind}</span>
      </div>
      <pre className="whitespace-pre-wrap break-words font-mono text-[0.72rem] leading-relaxed text-[#cbd5e1]">
        {visual.content}
      </pre>
    </div>
  );
}

export function StopBriefingCard({ briefing, busy = false, onDecide }: StopBriefingCardProps) {
  const { envelope, lifecycle, decision } = briefing;
  const isPending = lifecycle === 'pending';
  const isDeferred = lifecycle === 'deferred';
  const isActionable = isPending || isDeferred;

  const [showAllBullets, setShowAllBullets] = useState(false);
  const [armed, setArmed] = useState<ArmedDecision | null>(null);
  const [note, setNote] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!isPending) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [isPending]);

  const countdown = formatCountdown(briefing.createdAt, nowMs);

  const combinedBullets: Array<{ kind: 'finding' | 'risk'; code: string; text: string }> = [
    ...envelope.findings.map((f) => ({ kind: 'finding' as const, code: f.code, text: f.text })),
    ...envelope.risks.map((r) => ({ kind: 'risk' as const, code: r.code, text: r.text })),
  ];
  const visibleBullets = showAllBullets ? combinedBullets : combinedBullets.slice(0, 6);
  const hiddenCount = Math.max(0, combinedBullets.length - visibleBullets.length);

  const statusBadgeClass = isDeferred
    ? 'border-amber-500/45 bg-amber-500/15 text-amber-200'
    : !isPending
      ? lifecycle === 'rejected'
        ? 'border-[#cbd5e1]/20 bg-[#171923] text-[#cbd5e1]'
        : 'border-emerald-500/40 bg-emerald-500/12 text-emerald-300'
      : envelope.status === 'BLOCKED'
        ? 'border-[#ef4444]/60 bg-[#dc2626]/20 text-[#fca5a5]'
        : envelope.status === 'NEEDS_DECISION'
          ? 'border-amber-500/50 bg-amber-500/15 text-amber-200'
          : 'border-[#dc2626]/55 bg-[#dc2626]/18 text-[#fca5a5]';

  const statusBadgeLabel = isPending
    ? envelope.status
    : isDeferred
      ? 'DEFERRED'
      : lifecycle === 'approved'
        ? 'APPROVED'
        : lifecycle === 'rejected'
          ? 'REJECTED'
          : `DECIDED ${decision?.optionCode || ''}`.trim();

  const testsAllPass =
    envelope.receipts.testsTotal > 0 &&
    envelope.receipts.testsPassed === envelope.receipts.testsTotal;

  const commitArmedDecision = async () => {
    if (!armed || busy) return;
    const trimmedNote = note.trim() || undefined;
    try {
      if (armed.action === 'option') {
        await onDecide(briefing.id, {
          action: 'option',
          decisionCode: armed.decisionCode,
          optionCode: armed.optionCode,
          note: trimmedNote,
        });
      } else {
        await onDecide(briefing.id, {
          action: armed.action,
          note: trimmedNote,
        });
      }
      setArmed(null);
      setNote('');
    } catch {
      // error surfaced by parent hook
    }
  };

  return (
    <article
      data-testid={`stop-briefing-card-${briefing.id}`}
      className={`min-w-0 rounded-xl border bg-[#0b0c10] text-[#f1f5f9] shadow-xl ${
        isPending
          ? 'border-[#dc2626]/45 shadow-[0_0_24px_rgba(220,38,38,0.12)]'
          : isDeferred
            ? 'border-amber-500/35'
            : 'border-[#cbd5e1]/15'
      }`}
    >
      {/* Header */}
      <header className="flex flex-wrap items-start justify-between gap-2 rounded-t-xl border-b border-[#cbd5e1]/15 bg-[#11131a] px-3.5 py-3 sm:px-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5 text-[0.66rem] font-mono uppercase tracking-[0.12em] text-[#cbd5e1]/75">
            <span
              className={`inline-block h-2 w-2 rounded-full ${
                isPending ? 'bg-[#dc2626] animate-pulse' : isDeferred ? 'bg-amber-400' : 'bg-[#cbd5e1]/50'
              }`}
              aria-hidden="true"
            />
            <span>STOP-BRIEFING</span>
            <span className="text-white/25">·</span>
            <span className="truncate text-[#e2e8f0]">{envelope.runId}</span>
          </div>
          <h3 className="mt-1 break-words text-[0.95rem] font-semibold leading-snug text-[#f8fafc]">
            {envelope.taskTitle}
          </h3>
        </div>

        <div className="flex shrink-0 flex-col items-end gap-1">
          <span
            className={`rounded-md border px-2 py-0.5 font-mono text-[0.66rem] font-semibold tracking-[0.08em] ${statusBadgeClass}`}
          >
            {statusBadgeLabel}
          </span>
          {isPending && (
            <span
              data-testid={`briefing-countdown-${briefing.id}`}
              className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[0.62rem] tabular-nums ${
                countdown.overdue
                  ? 'border-[#dc2626]/55 bg-[#dc2626]/15 text-[#fca5a5]'
                  : 'border-[#cbd5e1]/20 bg-[#0b0c10] text-[#cbd5e1]'
              }`}
            >
              <Clock className="h-2.5 w-2.5" />
              <span>{countdown.text}</span>
            </span>
          )}
        </div>
      </header>

      {/* Top Spatial Artifact + Receipts Split */}
      <div className="grid min-w-0 grid-cols-1 gap-3 border-b border-[#cbd5e1]/12 p-3.5 sm:p-4 lg:grid-cols-[1.6fr_1fr]">
        {/* Left: Visual Artifact + Summary + Verified Artifacts */}
        <div className="flex min-w-0 flex-col gap-2.5">
          <p className="break-words text-[0.82rem] leading-relaxed text-[#cbd5e1]">
            {envelope.summary}
          </p>

          {envelope.visualArtifact ? (
            <VisualArtifactPreview visual={envelope.visualArtifact} />
          ) : (
            <div className="flex items-center gap-2 rounded-md border border-[#cbd5e1]/12 bg-[#0f1117] px-3 py-2 text-[0.75rem] text-[#94a3b8]">
              {envelope.artifacts[0]?.kind === 'diff' ? (
                <GitCompare className="h-3.5 w-3.5 text-[#cbd5e1]" />
              ) : (
                <Table2 className="h-3.5 w-3.5 text-[#cbd5e1]" />
              )}
              <span>No inline visual diagram attached. See verified artifacts below.</span>
            </div>
          )}

          {/* Verified Artifact Chips */}
          <div className="flex flex-wrap gap-1.5">
            {envelope.artifacts.map((art, idx) => {
              const shortName = art.path.split('/').pop() || art.path;
              const sizeStr = formatBytes(art.bytes);
              return (
                <span
                  key={`${art.path}-${idx}`}
                  title={art.path}
                  className="inline-flex max-w-full items-center gap-1.5 rounded border border-[#cbd5e1]/15 bg-[#11131a] px-2 py-0.5 font-mono text-[0.7rem] text-[#cbd5e1]"
                >
                  <FileCode2 className="h-3 w-3 shrink-0 text-[#94a3b8]" />
                  <span className="truncate">{shortName}</span>
                  {sizeStr && <span className="text-[#94a3b8]">{sizeStr}</span>}
                  {art.verified && <Check className="h-3 w-3 shrink-0 text-emerald-400" />}
                </span>
              );
            })}
          </div>
        </div>

        {/* Right: Receipts & Telemetry */}
        <div className="flex min-w-0 flex-col justify-between gap-2.5 rounded-lg border border-[#cbd5e1]/12 bg-[#11131a] p-3">
          <div className="text-[0.66rem] font-mono uppercase tracking-[0.12em] text-[#cbd5e1]/70">
            Receipts & Telemetry
          </div>

          <div className="flex flex-wrap gap-1.5">
            {envelope.receipts.phases.map((phase, idx) => (
              <span
                key={`${phase}-${idx}`}
                className="inline-flex items-center gap-1 rounded border border-[#cbd5e1]/15 bg-[#0b0c10] px-2 py-0.5 text-[0.72rem] text-[#cbd5e1]"
              >
                <Check className="h-3 w-3 text-emerald-400" />
                <span>{phase}</span>
              </span>
            ))}
          </div>

          <dl className="grid grid-cols-3 gap-2 border-t border-[#cbd5e1]/12 pt-2.5 text-[0.74rem]">
            <div className="min-w-0">
              <dt className="text-[0.64rem] uppercase tracking-wider text-[#94a3b8]">Tests</dt>
              <dd
                className={`mt-0.5 font-mono font-semibold tabular-nums ${
                  testsAllPass ? 'text-emerald-400' : 'text-[#cbd5e1]'
                }`}
              >
                {envelope.receipts.testsPassed}/{envelope.receipts.testsTotal}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="flex items-center gap-0.5 text-[0.64rem] uppercase tracking-wider text-[#94a3b8]">
                <DollarSign className="h-2.5 w-2.5" />
                <span>Spend</span>
              </dt>
              <dd className="mt-0.5 font-mono font-semibold tabular-nums text-[#cbd5e1]">
                {formatUsd(envelope.receipts.spendUsd)}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="flex items-center gap-0.5 text-[0.64rem] uppercase tracking-wider text-[#94a3b8]">
                <Clock className="h-2.5 w-2.5" />
                <span>Time</span>
              </dt>
              <dd className="mt-0.5 font-mono font-semibold tabular-nums text-[#cbd5e1]">
                {formatDuration(envelope.receipts.durationSec)}
              </dd>
            </div>
          </dl>
        </div>
      </div>

      {/* Findings & Risks (F1..Fn, R1..Rn) */}
      {combinedBullets.length > 0 && (
        <div className="border-b border-[#cbd5e1]/12 px-3.5 py-3 sm:px-4">
          <div className="mb-2 text-[0.66rem] font-mono uppercase tracking-[0.12em] text-[#cbd5e1]/70">
            Key Findings & Risks
          </div>
          <ul className="space-y-1.5">
            {visibleBullets.map((item, idx) => (
              <li
                key={`${item.code}-${idx}`}
                className="flex items-start gap-2 text-[0.8rem] leading-snug"
              >
                <span
                  className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 font-mono text-[0.66rem] font-semibold ${
                    item.kind === 'risk'
                      ? 'bg-[#dc2626]/20 text-[#fca5a5] border border-[#dc2626]/40'
                      : 'bg-white/5 text-[#cbd5e1] border border-[#cbd5e1]/20'
                  }`}
                >
                  {item.code}
                </span>
                <span className="min-w-0 break-words text-[#cbd5e1]">{item.text}</span>
              </li>
            ))}
          </ul>
          {hiddenCount > 0 && (
            <button
              type="button"
              onClick={() => setShowAllBullets(true)}
              className="mt-2 cursor-pointer text-[0.74rem] text-[#cbd5e1]/75 underline hover:text-white"
            >
              Show {hiddenCount} more
            </button>
          )}
        </div>
      )}

      {/* High-Contrast Click-Only Default-Deny Decision Footer */}
      <footer className="px-3.5 py-3 sm:px-4">
        {!isActionable && decision ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#cbd5e1]/15 bg-[#11131a] px-3 py-2 text-[0.78rem]">
            <div className="flex items-center gap-2 text-[#cbd5e1]">
              {lifecycle === 'rejected' ? (
                <XCircle className="h-4 w-4 shrink-0 text-[#fca5a5]" />
              ) : (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
              )}
              <span>
                {lifecycle === 'approved' && 'Approved (Gate A)'}
                {lifecycle === 'rejected' && 'Rejected (Gate A)'}
                {lifecycle === 'option_selected' &&
                  `Selected ${decision.decisionCode ? `${decision.decisionCode} / ` : ''}${decision.optionCode || ''}`}
              </span>
              {decision.note && <span className="text-[#94a3b8]">· {decision.note}</span>}
            </div>
            <span className="font-mono text-[0.68rem] text-[#94a3b8]">
              {new Date(decision.decidedAt).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              })}
            </span>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {isDeferred && decision && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[0.75rem] text-amber-200">
                <span className="flex items-center gap-1.5">
                  <PauseCircle className="h-3.5 w-3.5 shrink-0" />
                  <span>Deferred (worker remains paused — default-deny)</span>
                </span>
                <span className="font-mono text-[0.66rem]">
                  {new Date(decision.decidedAt).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              </div>
            )}

            {envelope.decisions.length > 0 && (
              <div className="space-y-2.5">
                {envelope.decisions.map((dec) => (
                  <div
                    key={dec.code}
                    className="rounded-lg border border-[#cbd5e1]/15 bg-[#11131a] p-2.5"
                  >
                    <div className="mb-2 flex items-start gap-2 text-[0.8rem] text-[#f8fafc]">
                      <span className="shrink-0 rounded border border-[#dc2626]/45 bg-[#dc2626]/18 px-1.5 py-0.5 font-mono text-[0.66rem] font-semibold text-[#fca5a5]">
                        {dec.code}
                      </span>
                      <span className="min-w-0 break-words font-medium">{dec.prompt}</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {dec.options.map((opt) => (
                        <button
                          key={opt.code}
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            setArmed({
                              action: 'option',
                              decisionCode: dec.code,
                              optionCode: opt.code,
                              label: `${dec.code} / ${opt.code}: ${opt.label}`,
                            })
                          }
                          className={`touch-manipulation cursor-pointer rounded-md border px-2.5 py-1.5 text-[0.76rem] font-medium transition-colors disabled:opacity-50 ${
                            opt.recommended
                              ? 'border-[#dc2626]/65 bg-[#dc2626]/20 text-[#f8fafc] hover:bg-[#dc2626]/35'
                              : 'border-[#cbd5e1]/20 bg-[#0b0c10] text-[#cbd5e1] hover:border-[#cbd5e1]/40 hover:text-white'
                          }`}
                        >
                          <span className="mr-1.5 font-mono text-[0.7rem] text-[#94a3b8]">
                            {opt.code}
                          </span>
                          <span>{opt.label}</span>
                          {opt.recommended && (
                            <span className="ml-1.5 text-[0.66rem] uppercase tracking-wider text-[#fca5a5]">
                              Rec
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Two-Step Explicit Confirmation Strip (Zero Accidental Tap Triggers) */}
            {armed ? (
              <div
                data-testid={`briefing-confirm-strip-${briefing.id}`}
                className="flex flex-col gap-2.5 rounded-lg border border-[#dc2626]/70 bg-[#180d11] p-3 shadow-[0_0_18px_rgba(220,38,38,0.2)]"
              >
                <div className="flex items-center gap-2 text-[0.78rem] font-semibold text-[#f8fafc]">
                  <ShieldCheck className="h-4 w-4 shrink-0 text-[#ef4444]" />
                  <span>Confirm click-only Gate A action: {armed.label}</span>
                </div>
                <input
                  type="text"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  onKeyDown={(e) => {
                    // Explicit click-only: never submit approval on Enter key
                    if (e.key === 'Enter') e.preventDefault();
                  }}
                  placeholder="Optional founder note (logged to decision receipt)…"
                  className="w-full rounded-md border border-[#cbd5e1]/20 bg-[#0b0c10] px-2.5 py-1.5 text-[0.78rem] text-[#f8fafc] placeholder:text-[#cbd5e1]/40 focus:border-[#dc2626] focus:outline-none"
                />
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setArmed(null);
                      setNote('');
                    }}
                    className="touch-manipulation cursor-pointer rounded-md border border-[#cbd5e1]/20 bg-[#0b0c10] px-3 py-2 text-[0.76rem] font-medium text-[#cbd5e1] hover:border-[#cbd5e1]/40 hover:text-white disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    data-testid={`briefing-confirm-${armed.action}-${briefing.id}`}
                    onClick={() => void commitArmedDecision()}
                    className={`touch-manipulation cursor-pointer rounded-md border px-3.5 py-2 text-[0.78rem] font-semibold text-white transition-colors disabled:opacity-50 ${
                      armed.action === 'approve' || armed.action === 'option'
                        ? 'border-emerald-500 bg-emerald-600 hover:bg-emerald-500'
                        : armed.action === 'defer'
                          ? 'border-amber-500 bg-amber-600 hover:bg-amber-500'
                          : 'border-[#dc2626] bg-[#dc2626] hover:bg-[#b91c1c]'
                    }`}
                  >
                    {busy ? 'Submitting…' : `Confirm ${armed.label}`}
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-2.5">
                <div className="flex items-center justify-between gap-2 text-[0.7rem] text-[#cbd5e1]/75">
                  <div className="flex items-center gap-1.5">
                    {envelope.status === 'BLOCKED' ? (
                      <ShieldAlert className="h-3.5 w-3.5 text-[#ef4444]" />
                    ) : (
                      <AlertTriangle className="h-3.5 w-3.5 text-[#cbd5e1]" />
                    )}
                    <span className="font-mono uppercase tracking-[0.08em]">
                      Default-Deny · Explicit Click Required
                    </span>
                  </div>
                </div>

                {/* High-Contrast Explicit Action Buttons: Approve / Reject / Defer */}
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    data-testid={`briefing-reject-${briefing.id}`}
                    onClick={() => setArmed({ action: 'reject', label: 'Reject' })}
                    className="touch-manipulation cursor-pointer rounded-lg border border-[#dc2626]/65 bg-[#1a0d11] px-2.5 py-2.5 text-[0.78rem] font-semibold text-[#fca5a5] transition-colors hover:bg-[#dc2626] hover:text-white disabled:opacity-50"
                  >
                    Reject
                  </button>

                  <button
                    type="button"
                    disabled={busy}
                    data-testid={`briefing-defer-${briefing.id}`}
                    onClick={() => setArmed({ action: 'defer', label: 'Defer' })}
                    className="touch-manipulation cursor-pointer rounded-lg border border-[#cbd5e1]/25 bg-[#12151f] px-2.5 py-2.5 text-[0.78rem] font-semibold text-[#e2e8f0] transition-colors hover:border-amber-400/60 hover:bg-amber-500/15 hover:text-amber-200 disabled:opacity-50"
                  >
                    Defer
                  </button>

                  <button
                    type="button"
                    disabled={busy}
                    data-testid={`briefing-approve-${briefing.id}`}
                    onClick={() => setArmed({ action: 'approve', label: 'Approve' })}
                    className="touch-manipulation cursor-pointer rounded-lg border border-emerald-500/75 bg-emerald-600/90 px-2.5 py-2.5 text-[0.78rem] font-semibold text-white shadow-[0_0_12px_rgba(16,185,129,0.22)] transition-colors hover:bg-emerald-500 disabled:opacity-50"
                  >
                    Approve
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </footer>
    </article>
  );
}
