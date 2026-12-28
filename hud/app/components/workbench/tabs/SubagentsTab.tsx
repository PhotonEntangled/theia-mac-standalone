'use client';

import { useEffect, useState } from 'react';
import { useWorkbench } from '../WorkbenchContext';

export interface SubagentSummary {
  sessionKey: string;
  label: string;
  model?: string;
  status?: string;
  busy?: boolean;
  updatedAt?: number;
  lastMessagePreview?: string;
  lastRole?: string;
}

function relAge(ts?: number): string {
  if (!ts) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const m = Math.floor(diffSec / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

export function SubagentsTab() {
  const { onOpenSubagentThread } = useWorkbench();
  const [items, setItems] = useState<SubagentSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('');

  const refresh = async () => {
    try {
      const res = await fetch('/api/aletheia/subagents', { cache: 'no-store' });
      const data = (await res.json()) as { subagents?: SubagentSummary[] };
      if (Array.isArray(data.subagents)) {
        setItems(data.subagents);
      }
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refresh();
    const id = window.setInterval(() => void refresh(), 8000);
    return () => window.clearInterval(id);
  }, []);

  const visible = items.filter((s) =>
    !filter.trim() || `${s.label} ${s.sessionKey} ${s.lastMessagePreview || ''}`.toLowerCase().includes(filter.toLowerCase()),
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#080b10]">
      <div className="flex items-center gap-2 border-b border-white/10 px-3 py-2">
        <input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter subagents..."
          className="min-w-0 flex-1 rounded border border-white/10 bg-black/40 px-2.5 py-1 text-[12px] text-neutral-200 outline-none focus:border-cyan-400/40"
        />
        <button
          type="button"
          onClick={() => void refresh()}
          className="cursor-pointer rounded border border-white/10 px-2.5 py-1 text-[11px] text-neutral-300 hover:bg-white/[0.06]"
        >
          Refresh
        </button>
      </div>

      <div className="jv-scroll min-h-0 flex-1 space-y-1.5 overflow-y-auto p-3">
        {loading && <div className="text-[12px] text-neutral-400">Loading subagents...</div>}
        {!loading && visible.length === 0 && (
          <div className="py-10 text-center text-[12px] text-neutral-500">No subagent runs found.</div>
        )}
        {visible.map((s) => {
          const running = Boolean(s.busy || s.status === 'running');
          return (
            <button
              key={s.sessionKey}
              type="button"
              onClick={() => onOpenSubagentThread?.(s.sessionKey)}
              className="flex w-full cursor-pointer items-start justify-between gap-3 rounded-lg border border-white/[0.08] bg-white/[0.02] px-3 py-2.5 text-left transition-colors hover:border-white/20 hover:bg-white/[0.05]"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      running ? 'animate-pulse bg-emerald-400' : 'bg-neutral-500'
                    }`}
                  />
                  <span className="truncate text-[12.5px] font-medium text-neutral-100">
                    {s.label || s.sessionKey}
                  </span>
                </div>
                {s.lastMessagePreview && (
                  <p className="mt-1 truncate text-[11px] text-neutral-400">{s.lastMessagePreview}</p>
                )}
              </div>
              <span className="shrink-0 font-mono text-[10.5px] text-neutral-500">
                {relAge(s.updatedAt)}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
