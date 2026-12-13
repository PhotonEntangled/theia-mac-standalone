import { useState } from 'react';
import { Bell, RefreshCw, ShieldAlert, X } from 'lucide-react';
import type { DecideBriefingPayload, StopBriefingRecord } from './types';
import { StopBriefingCard } from './StopBriefingCard';

interface BriefingsDrawerProps {
  open: boolean;
  onClose: () => void;
  briefings: StopBriefingRecord[];
  pendingCount: number;
  loading: boolean;
  error: string | null;
  decidingId: string | null;
  onRefresh: () => Promise<void>;
  onDecide: (id: string, payload: DecideBriefingPayload) => Promise<unknown>;
}

export function BriefingsDrawer({
  open,
  onClose,
  briefings,
  pendingCount,
  loading,
  error,
  decidingId,
  onRefresh,
  onDecide,
}: BriefingsDrawerProps) {
  const [tab, setTab] = useState<'pending' | 'deferred' | 'all'>('pending');

  if (!open) return null;

  const deferredCount = briefings.filter((b) => b.lifecycle === 'deferred').length;
  const visible =
    tab === 'pending'
      ? briefings.filter((b) => b.lifecycle === 'pending')
      : tab === 'deferred'
        ? briefings.filter((b) => b.lifecycle === 'deferred')
        : briefings;

  return (
    <>
      <button
        type="button"
        aria-label="Close Stop-Briefing Approval Sheet"
        onClick={onClose}
        className="fixed inset-0 z-40 bg-black/75 backdrop-blur-[2px]"
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Stop-Briefing Approval Sheet"
        data-testid="briefings-drawer"
        className="fixed inset-x-0 bottom-0 z-50 flex max-h-[92dvh] w-full flex-col rounded-t-2xl border-t border-[#cbd5e1]/20 bg-[#0b0c10] shadow-2xl sm:inset-y-0 sm:left-auto sm:right-0 sm:max-h-none sm:max-w-[640px] sm:rounded-none sm:border-l sm:border-t-0"
      >
        {/* Top Holographic Header */}
        <div className="relative shrink-0 border-b border-[#cbd5e1]/15 bg-[#0f1117] px-4 pt-[max(env(safe-area-inset-top),0.85rem)] pb-3">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-[#dc2626]/70 to-transparent"
          />

          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <ShieldAlert className="h-4 w-4 shrink-0 text-[#dc2626]" />
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="truncate text-[0.92rem] font-semibold tracking-wide text-[#f8fafc]">
                    Approval Sheet
                  </h2>
                  {pendingCount > 0 && (
                    <span
                      data-testid="approval-sheet-pending-badge"
                      className="rounded-full bg-[#dc2626] px-2 py-0.5 font-mono text-[0.66rem] font-semibold text-white shadow-[0_0_10px_rgba(220,38,38,0.5)]"
                    >
                      {pendingCount} PENDING
                    </span>
                  )}
                </div>
                <p className="font-mono text-[0.62rem] uppercase tracking-[0.1em] text-[#cbd5e1]/60">
                  Default-Deny · Click-Only · Synced with ntfy
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => void onRefresh()}
                aria-label="Refresh briefings"
                title="Refresh"
                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md border border-[#cbd5e1]/15 bg-[#0b0c10] text-[#cbd5e1] hover:border-[#cbd5e1]/35 hover:text-white"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                onClick={onClose}
                aria-label="Close approval sheet"
                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md border border-[#cbd5e1]/15 bg-[#0b0c10] text-[#cbd5e1] hover:border-[#dc2626]/50 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Filter Tabs */}
          <div className="mt-2.5 grid grid-cols-3 gap-1 rounded-lg border border-[#cbd5e1]/15 bg-[#0b0c10] p-1 text-[0.72rem]">
            <button
              type="button"
              onClick={() => setTab('pending')}
              className={`cursor-pointer rounded-md px-2 py-1.5 font-medium transition-colors ${
                tab === 'pending'
                  ? 'bg-[#dc2626] text-white'
                  : 'text-[#cbd5e1]/75 hover:text-white'
              }`}
            >
              Pending ({pendingCount})
            </button>
            <button
              type="button"
              onClick={() => setTab('deferred')}
              className={`cursor-pointer rounded-md px-2 py-1.5 font-medium transition-colors ${
                tab === 'deferred'
                  ? 'bg-amber-500/25 text-amber-200 border border-amber-500/40'
                  : 'text-[#cbd5e1]/75 hover:text-white'
              }`}
            >
              Deferred ({deferredCount})
            </button>
            <button
              type="button"
              onClick={() => setTab('all')}
              className={`cursor-pointer rounded-md px-2 py-1.5 font-medium transition-colors ${
                tab === 'all'
                  ? 'bg-[#1a1d28] text-[#f8fafc]'
                  : 'text-[#cbd5e1]/75 hover:text-white'
              }`}
            >
              All ({briefings.length})
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-3.5 py-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:px-4">
          {error && (
            <div className="mb-3 rounded-lg border border-[#ef4444]/45 bg-[#dc2626]/15 px-3 py-2 text-[0.78rem] text-[#fca5a5]">
              {error}
            </div>
          )}

          {loading ? (
            <div className="py-12 text-center text-[0.82rem] text-[#cbd5e1]/70">
              Loading Stop-Briefings…
            </div>
          ) : visible.length === 0 ? (
            <div className="rounded-xl border border-[#cbd5e1]/15 bg-[#0f1117] px-4 py-10 text-center">
              <Bell className="mx-auto mb-2 h-5 w-5 text-[#cbd5e1]/45" />
              <p className="text-[0.86rem] font-medium text-[#e2e8f0]">
                {tab === 'pending'
                  ? 'No pending Stop-Briefings.'
                  : tab === 'deferred'
                    ? 'No deferred Stop-Briefings.'
                    : 'No Stop-Briefings staged yet.'}
              </p>
              <p className="mt-1 text-[0.75rem] text-[#cbd5e1]/60">
                Validated worker envelopes (AI_PROPOSED) pause here under default-deny until explicit Gate A approval.
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              {visible.map((b) => (
                <StopBriefingCard
                  key={b.id}
                  briefing={b}
                  busy={decidingId === b.id}
                  onDecide={onDecide}
                />
              ))}
            </div>
          )}
        </div>
      </aside>
    </>
  );
}
