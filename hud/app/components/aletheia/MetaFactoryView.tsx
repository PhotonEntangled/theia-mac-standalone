'use client';

/**
 * Meta-Factory Archive-and-Specialize Visualization.
 *
 * Displays the live Meta-Factory pipeline (Archive Lookup -> Stage 0 Recon ->
 * Fork & Specialize vN -> Working Pod -> Outcome Gate) alongside searchable,
 * versioned factory lineage cards and G06 changelogs.
 */

import React, { useMemo, useState } from 'react';
import { sfx } from '../../lib/sfx';

export interface MetaFactoryStage {
  stage_id: string;
  stage_order: number;
  depends_on: string[];
  specialist_id: string;
  task_type: string;
  title: string;
  objective: string;
  deliverables: string[];
}

export interface MetaFactoryChangelog {
  timestamp: string;
  cause: string;
  decision: string;
  deltaSummary: string;
  podId?: string;
}

export interface MetaFactoryTemplate {
  id: string;
  version: number;
  parentId: string | null;
  mode: string;
  archetype: string;
  teamId: string;
  keywords: string[];
  status: 'verified' | 'candidate' | 'failed';
  runsCount: number;
  passCount: number;
  updatedAt: string;
  objectiveSummary: string;
  stages: MetaFactoryStage[];
  verificationCommands: string[];
  knownPitfalls: string[];
  changelog: MetaFactoryChangelog[];
}

export interface MetaFactoryLibraryResponse {
  ok: boolean;
  offline?: boolean;
  error?: string;
  updatedAt?: string;
  count: number;
  templates: MetaFactoryTemplate[];
}

interface MetaFactoryViewProps {
  library: MetaFactoryLibraryResponse | null;
  loading?: boolean;
  modeFilter?: string;
  compact?: boolean;
  onRefresh: () => void;
  onOpenModal?: () => void;
}

function statusPillStyle(status: MetaFactoryTemplate['status']): React.CSSProperties {
  if (status === 'verified') {
    return { background: 'rgba(16,185,129,0.16)', color: '#6ee7b7', border: '1px solid rgba(16,185,129,0.4)' };
  }
  if (status === 'candidate') {
    return { background: 'rgba(245,158,11,0.16)', color: '#fcd34d', border: '1px solid rgba(245,158,11,0.4)' };
  }
  return { background: 'rgba(239,68,68,0.16)', color: '#fca5a5', border: '1px solid rgba(239,68,68,0.4)' };
}

export function MetaFactoryView({
  library,
  loading = false,
  modeFilter = 'all',
  compact = false,
  onRefresh,
  onOpenModal,
}: MetaFactoryViewProps) {
  const [statusFilter, setStatusFilter] = useState<'all' | 'verified' | 'candidate' | 'failed'>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const templates = useMemo(() => library?.templates ?? [], [library?.templates]);

  const filtered = useMemo(() => {
    return templates
      .filter((t) => (modeFilter === 'all' ? true : t.mode === modeFilter))
      .filter((t) => (statusFilter === 'all' ? true : t.status === statusFilter))
      .sort((a, b) => b.version - a.version || b.passCount - a.passCount || a.id.localeCompare(b.id));
  }, [templates, modeFilter, statusFilter]);

  const counts = useMemo(() => {
    const verified = templates.filter((t) => t.status === 'verified').length;
    const candidate = templates.filter((t) => t.status === 'candidate').length;
    const failed = templates.filter((t) => t.status === 'failed').length;
    return { total: templates.length, verified, candidate, failed };
  }, [templates]);

  if (!library) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 py-6 text-center text-[11.5px] text-[var(--jv-faint)]">
        <p>{loading ? 'Loading Meta-Factory archive…' : 'Meta-Factory library not loaded yet.'}</p>
        <button type="button" className="jv-btn sm" onClick={onRefresh}>
          Load Archive
        </button>
      </div>
    );
  }

  return (
    <div className="min-w-0 max-w-full space-y-2.5 overflow-hidden">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 px-0.5">
        <div className="flex min-w-0 items-center gap-1.5 font-mono text-[10px] text-[var(--jv-faint)]">
          <span
            className="h-1.5 w-1.5 shrink-0 rounded-full"
            style={{ background: library.ok ? 'var(--jv-ok)' : 'var(--jv-warn)' }}
          />
          <span className="truncate">
            META-FACTORY · {counts.total} TEMPLATES ({counts.verified} VERIFIED · {counts.candidate} FORKS)
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            className="jv-btn sm"
            disabled={loading}
            onClick={() => {
              sfx('click_sfx', 0.35);
              onRefresh();
            }}
          >
            {loading ? '…' : 'Refresh'}
          </button>
          {compact && onOpenModal && (
            <button
              type="button"
              className="jv-btn sm"
              onClick={() => {
                sfx('click_sfx', 0.4);
                onOpenModal();
              }}
            >
              Expand
            </button>
          )}
        </div>
      </div>

      {/* Visual Meta-Factory Pipeline Loop */}
      <div className="rounded-lg border border-white/10 bg-black/30 p-2">
        <p className="mb-1.5 font-mono text-[9.5px] uppercase tracking-wider text-[var(--jv-faint)]">
          Archive-and-Specialize Loop (Zero Context Bloat)
        </p>
        <svg
          viewBox="0 0 680 76"
          className="h-auto w-full"
          role="img"
          aria-label="Meta-Factory archive, Stage 0 recon, fork, and outcome promotion pipeline"
        >
          {[
            { x: 6, label: '1. Archive Lookup', sub: `${counts.verified} verified` },
            { x: 142, label: '2. Stage 0 Recon', sub: 'ARCHITECTURE.md' },
            { x: 278, label: '3. Fork & Specialize', sub: 'v1 -> vN + changelog' },
            { x: 414, label: '4. Working Pod', sub: 'Bespoke specialists' },
            { x: 550, label: '5. Outcome Gate', sub: 'Verified / Failed' },
          ].map((box, idx, arr) => (
            <g key={box.label}>
              <rect
                x={box.x}
                y={10}
                width={122}
                height={52}
                rx={8}
                fill={idx === 2 ? 'rgba(34,211,238,0.12)' : 'rgba(255,255,255,0.04)'}
                stroke={idx === 2 ? 'rgba(34,211,238,0.55)' : 'rgba(255,255,255,0.16)'}
                strokeWidth={1}
              />
              <text x={box.x + 61} y={32} textAnchor="middle" fill="#e2e8f0" fontSize="10.5" fontWeight="600">
                {box.label}
              </text>
              <text x={box.x + 61} y={49} textAnchor="middle" fill="#94a3b8" fontSize="9">
                {box.sub}
              </text>
              {idx < arr.length - 1 && (
                <path
                  d={`M ${box.x + 123} 36 L ${box.x + 140} 36`}
                  stroke="rgba(34,211,238,0.65)"
                  strokeWidth={1.5}
                  markerEnd="url(#mf-arrow)"
                />
              )}
            </g>
          ))}
          <defs>
            <marker id="mf-arrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
              <path d="M0,0 L6,3 L0,6 Z" fill="rgba(34,211,238,0.8)" />
            </marker>
          </defs>
        </svg>
      </div>

      {/* Status filter pills */}
      <div className="flex flex-wrap gap-1 px-0.5">
        {(['all', 'verified', 'candidate', 'failed'] as const).map((st) => {
          const active = statusFilter === st;
          return (
            <button
              key={st}
              type="button"
              onClick={() => {
                sfx('click_sfx', 0.35);
                setStatusFilter(st);
              }}
              className="rounded px-1.5 py-0.5 font-mono text-[9.5px] uppercase transition"
              style={{
                background: active ? 'rgba(var(--accent-rgb), 0.24)' : 'rgba(255,255,255,0.05)',
                color: active ? 'rgb(var(--accent-rgb))' : 'var(--jv-faint)',
                border: `1px solid ${active ? 'rgba(var(--accent-rgb), 0.45)' : 'rgba(255,255,255,0.08)'}`,
              }}
            >
              {st}
            </button>
          );
        })}
      </div>

      {library.error && (
        <p className="px-1 font-mono text-[10px]" style={{ color: 'var(--jv-warn)' }}>
          {library.error}
        </p>
      )}

      {/* Factory Lineage Cards */}
      <div className={compact ? 'space-y-1.5' : 'grid grid-cols-1 gap-2.5 md:grid-cols-2'}>
        {filtered.length === 0 ? (
          <p className="py-4 text-center text-[11px] text-[var(--jv-faint)]">
            No factory templates match this filter.
          </p>
        ) : (
          filtered.map((tpl) => {
            const expanded = selectedId === tpl.id;
            return (
              <div
                key={tpl.id}
                className="min-w-0 rounded-lg border border-white/10 bg-black/30 p-2.5 transition hover:border-white/20"
              >
                <button
                  type="button"
                  onClick={() => {
                    sfx('click_sfx', 0.3);
                    setSelectedId(expanded ? null : tpl.id);
                  }}
                  className="w-full min-w-0 text-left"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate font-mono text-[11px] font-semibold text-[var(--jv-ink)]">
                        {tpl.id}
                      </span>
                      <span className="shrink-0 rounded bg-white/5 px-1 font-mono text-[9px] text-[var(--jv-faint)]">
                        v{tpl.version}
                      </span>
                    </div>
                    <span
                      className="shrink-0 rounded px-1.5 py-0.5 font-mono text-[8.5px] uppercase"
                      style={statusPillStyle(tpl.status)}
                    >
                      {tpl.status} · {tpl.passCount}/{tpl.runsCount}
                    </span>
                  </div>

                  <div className="mt-1 flex flex-wrap items-center gap-1.5 font-mono text-[9.5px] text-[var(--jv-faint)]">
                    <span>{tpl.mode}</span>
                    <span>· {tpl.archetype}</span>
                    {tpl.parentId && (
                      <span className="truncate text-cyan-300/80">← {tpl.parentId}</span>
                    )}
                  </div>

                  {/* Specialist Stage Chain */}
                  <div className="mt-1.5 flex flex-wrap items-center gap-1">
                    {tpl.stages.map((st, idx) => (
                      <React.Fragment key={st.stage_id}>
                        <span className="rounded bg-white/5 px-1.5 py-0.5 font-mono text-[9px] text-[var(--jv-mist)]">
                          {st.specialist_id}
                        </span>
                        {idx < tpl.stages.length - 1 && (
                          <span className="font-mono text-[9px] text-cyan-300/60">→</span>
                        )}
                      </React.Fragment>
                    ))}
                  </div>
                </button>

                {expanded && (
                  <div className="mt-2 space-y-1.5 border-t border-white/10 pt-2 text-[10.5px]">
                    <p className="text-[var(--jv-mist)]">{tpl.objectiveSummary}</p>
                    {tpl.verificationCommands.length > 0 && (
                      <div>
                        <p className="font-mono text-[9px] uppercase text-[var(--jv-faint)]">Verification Gates</p>
                        <ul className="mt-0.5 list-disc pl-4 font-mono text-[9.5px] text-emerald-200/85">
                          {tpl.verificationCommands.map((cmd) => (
                            <li key={cmd} className="break-words">{cmd}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {tpl.changelog.length > 0 && (
                      <div>
                        <p className="font-mono text-[9px] uppercase text-[var(--jv-faint)]">G06 Changelog</p>
                        <div className="mt-0.5 space-y-1">
                          {tpl.changelog.slice(-3).map((ch, i) => (
                            <div key={`${ch.timestamp}-${i}`} className="rounded bg-black/35 px-2 py-1 font-mono text-[9px] text-[var(--jv-faint)]">
                              <span className="text-cyan-200">{ch.decision}</span> — {ch.deltaSummary}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
