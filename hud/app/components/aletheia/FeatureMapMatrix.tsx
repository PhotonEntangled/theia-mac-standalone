'use client';

/**
 * Interactive IndyDevDan UI-04 5x5 Effort-vs-Value Feature Map Matrix
 * + Factory Level progress bar in the Jarvis Aletheia dark HUD theme.
 * Used both inside per-business workspaces (launches specialist pods + plan.md)
 * and inside Settings -> Core Four -> Feature Map for live harness tracking.
 */

import React, { useMemo, useState } from 'react';
import type { FeatureMapItem, FeatureMapStatus } from '../../lib/server/featureMapStore';
import { sfx } from '../../lib/sfx';

interface FeatureMapMatrixProps {
  title: string;
  subtitle?: string;
  items: FeatureMapItem[];
  levelCurrent: number;
  levelTotal?: number;
  busy?: boolean;
  readOnly?: boolean;
  onDispatchFeature?: (item: FeatureMapItem) => void;
  onSetStatus?: (item: FeatureMapItem, status: FeatureMapStatus) => void;
  onAddFeature?: (input: { title: string; summary: string; effort: 1 | 2 | 3 | 4 | 5; value: 1 | 2 | 3 | 4 | 5; goalPrompt: string }) => void;
}

const EFFORT_LEVELS = [1, 2, 3, 4, 5] as const;
const VALUE_LEVELS = [5, 4, 3, 2, 1] as const;

function statusColor(status: FeatureMapStatus): string {
  if (status === 'unlocked') return 'var(--jv-ok)';
  if (status === 'in_progress') return 'var(--jv-warn)';
  if (status === 'planned') return 'rgb(var(--accent-rgb))';
  return 'var(--jv-faint)';
}

export function FeatureMapMatrix({
  title,
  subtitle,
  items,
  levelCurrent,
  levelTotal = 4,
  busy = false,
  readOnly = false,
  onDispatchFeature,
  onSetStatus,
  onAddFeature,
}: FeatureMapMatrixProps) {
  const [selectedId, setSelectedId] = useState<string | null>(items[0]?.id ?? null);
  const [showAdd, setShowAdd] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newSummary, setNewSummary] = useState('');
  const [newEffort, setNewEffort] = useState<1 | 2 | 3 | 4 | 5>(2);
  const [newValue, setNewValue] = useState<1 | 2 | 3 | 4 | 5>(5);

  const unlockedCount = useMemo(() => items.filter((i) => i.status === 'unlocked').length, [items]);
  const selected = useMemo(
    () => items.find((i) => i.id === selectedId) ?? items[0] ?? null,
    [items, selectedId],
  );

  function submitAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!onAddFeature || !newTitle.trim()) return;
    sfx('select_confirm', 0.5);
    onAddFeature({
      title: newTitle.trim(),
      summary: newSummary.trim() || newTitle.trim(),
      effort: newEffort,
      value: newValue,
      goalPrompt: newSummary.trim() || newTitle.trim(),
    });
    setNewTitle('');
    setNewSummary('');
    setShowAdd(false);
  }

  return (
    <div className="space-y-3 text-[12px] text-[var(--jv-ink)]">
      {/* Header: Title + Factory Level + Unlocked Meter */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/30 px-3.5 py-2.5">
        <div>
          <p className="jv-title text-[15px] font-semibold tracking-[0.03em]">{title}</p>
          {subtitle && <p className="text-[11px] text-[var(--jv-faint)]">{subtitle}</p>}
        </div>

        <div className="flex flex-wrap items-center gap-4 font-mono text-[10px]">
          <div className="flex items-center gap-2">
            <span className="text-[var(--jv-mist)]">
              {String(levelCurrent).padStart(2, '0')} / {String(levelTotal).padStart(2, '0')} FACTORY LEVEL
            </span>
            <div className="flex gap-1">
              {Array.from({ length: levelTotal }, (_, idx) => (
                <span
                  key={idx}
                  className="h-3.5 w-6 rounded border border-white/15"
                  style={{
                    background: idx < levelCurrent ? 'var(--jv-ok)' : 'rgba(255,255,255,0.05)',
                    opacity: idx < levelCurrent ? 0.9 : 0.5,
                  }}
                />
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-[var(--jv-mist)]">
              {String(unlockedCount).padStart(2, '0')} / {String(items.length).padStart(2, '0')} UNLOCKED
            </span>
            <div className="h-2 w-24 overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full"
                style={{
                  width: `${items.length > 0 ? Math.round((unlockedCount / items.length) * 100) : 0}%`,
                  background: 'var(--jv-ok)',
                }}
              />
            </div>
          </div>

          {onAddFeature && !readOnly && (
            <button
              type="button"
              className="jv-btn sm"
              onClick={() => { sfx('click_sfx', 0.4); setShowAdd((v) => !v); }}
            >
              {showAdd ? 'Cancel' : '+ Feature'}
            </button>
          )}
        </div>
      </div>

      {showAdd && onAddFeature && (
        <form onSubmit={submitAdd} className="grid gap-2 rounded-xl border border-white/15 bg-black/35 p-3 sm:grid-cols-12">
          <input
            type="text"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            placeholder="Feature title…"
            className="jv-input text-[12px] sm:col-span-4"
          />
          <input
            type="text"
            value={newSummary}
            onChange={(e) => setNewSummary(e.target.value)}
            placeholder="What it delivers / pod goal…"
            className="jv-input text-[12px] sm:col-span-4"
          />
          <div className="flex items-center gap-1.5 font-mono text-[10px] sm:col-span-2">
            <label className="text-[var(--jv-faint)]">E</label>
            <select
              value={newEffort}
              onChange={(e) => setNewEffort(Number(e.target.value) as 1 | 2 | 3 | 4 | 5)}
              className="jv-input px-1.5 py-1 text-[11px]"
            >
              {EFFORT_LEVELS.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
            <label className="text-[var(--jv-faint)]">V</label>
            <select
              value={newValue}
              onChange={(e) => setNewValue(Number(e.target.value) as 1 | 2 | 3 | 4 | 5)}
              className="jv-input px-1.5 py-1 text-[11px]"
            >
              {EFFORT_LEVELS.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </div>
          <button type="submit" className="jv-btn sm primary sm:col-span-2" disabled={!newTitle.trim() || busy}>
            Add Tile
          </button>
        </form>
      )}

      {/* 5x5 Effort-vs-Value Grid */}
      <div className="overflow-x-auto rounded-xl border border-white/10 bg-[#050912]/90 p-3">
        <div className="min-w-[540px] space-y-1.5">
          {VALUE_LEVELS.map((val) => (
            <div key={val} className="grid grid-cols-[64px_repeat(5,minmax(0,1fr))] items-stretch gap-1.5">
              <div className="flex items-center justify-end pr-2 font-mono text-[9.5px] text-[var(--jv-faint)]">
                VALUE {val}
              </div>
              {EFFORT_LEVELS.map((eff) => {
                const cellItems = items.filter((it) => it.value === val && it.effort === eff);
                const cellBg =
                  val >= 4 && eff <= 2
                    ? 'rgba(var(--accent-rgb), 0.08)'
                    : val >= 4
                      ? 'rgba(255, 255, 255, 0.035)'
                      : 'rgba(255, 255, 255, 0.02)';
                return (
                  <div
                    key={`${val}-${eff}`}
                    className="flex min-h-[54px] flex-col justify-center gap-1 rounded-lg border border-white/10 p-1.5"
                    style={{ background: cellBg }}
                  >
                    {cellItems.map((it) => {
                      const isSel = selected?.id === it.id;
                      const col = statusColor(it.status);
                      return (
                        <button
                          key={it.id}
                          type="button"
                          onClick={() => {
                            sfx('click_sfx', 0.35);
                            setSelectedId(it.id);
                          }}
                          className="w-full rounded border px-1.5 py-1 text-left transition"
                          style={{
                            borderColor: isSel ? col : 'rgba(255,255,255,0.14)',
                            background: isSel ? 'rgba(var(--accent-rgb), 0.16)' : 'rgba(0,0,0,0.45)',
                            boxShadow: isSel ? `0 0 0 1px ${col}` : undefined,
                          }}
                        >
                          <div className="flex items-center justify-between gap-1 font-mono text-[9.5px]">
                            <span style={{ color: col }} className="font-semibold">{it.code}</span>
                            <span className="truncate text-[8.5px] uppercase text-[var(--jv-faint)]">{it.status.replace('_', ' ')}</span>
                          </div>
                          <p className="truncate text-[10.5px] font-medium text-[var(--jv-ink)]">{it.title}</p>
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          ))}
          <div className="grid grid-cols-[64px_repeat(5,minmax(0,1fr))] gap-1.5 pt-1">
            <div />
            {EFFORT_LEVELS.map((eff) => (
              <div key={eff} className="text-center font-mono text-[9.5px] text-[var(--jv-faint)]">
                EFFORT {eff}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Selected Feature Tile Inspector */}
      {selected && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/15 bg-black/35 px-3.5 py-2.5">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="jv-pill font-mono text-[10px]" style={{ color: statusColor(selected.status) }}>
                {selected.code} · {selected.status.replace('_', ' ').toUpperCase()}
              </span>
              <span className="font-mono text-[10px] text-[var(--jv-faint)]">
                Value {selected.value}/5 · Effort {selected.effort}/5
              </span>
            </div>
            <p className="mt-1 text-[13px] font-semibold text-[var(--jv-ink)]">{selected.title}</p>
            <p className="mt-0.5 text-[11.5px] text-[var(--jv-faint)]">{selected.summary}</p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {onSetStatus && !readOnly && (
              (['unlocked', 'in_progress', 'planned', 'locked'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  disabled={busy || selected.status === st}
                  onClick={() => { sfx('click_sfx', 0.35); onSetStatus(selected, st); }}
                  className="rounded border px-2 py-1 font-mono text-[10px] uppercase disabled:opacity-40"
                  style={{
                    borderColor: selected.status === st ? statusColor(st) : 'rgba(255,255,255,0.12)',
                    color: selected.status === st ? statusColor(st) : 'var(--jv-faint)',
                    background: selected.status === st ? 'rgba(255,255,255,0.08)' : 'transparent',
                  }}
                >
                  {st.replace('_', ' ')}
                </button>
              ))
            )}
            {onDispatchFeature && (
              <button
                type="button"
                className="jv-btn sm primary"
                disabled={busy}
                onClick={() => { sfx('select_confirm', 0.5); onDispatchFeature(selected); }}
              >
                {busy ? 'Launching…' : 'Dispatch Pod (+ plan.md)'}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
