'use client';

import { useEffect, useState } from 'react';

interface UnifiedTaskItem {
  id: string;
  title: string;
  status: string;
  source: 'factory' | 'agent' | 'pod';
  updatedAt?: string | number;
}

export function BackgroundTasksTab() {
  const [tasks, setTasks] = useState<UnifiedTaskItem[]>([]);
  const [loading, setLoading] = useState(true);

  const loadAll = async () => {
    try {
      const [facRes, agRes, podRes] = await Promise.allSettled([
        fetch('/api/aletheia/factory', { cache: 'no-store' }).then((r) => r.json()),
        fetch('/api/agent/tasks', { cache: 'no-store' }).then((r) => r.json()),
        fetch('/api/aletheia/pods/plan', { cache: 'no-store' }).then((r) => r.json()),
      ]);
      const combined: UnifiedTaskItem[] = [];
      if (facRes.status === 'fulfilled' && Array.isArray(facRes.value?.items)) {
        for (const t of facRes.value.items.slice(0, 40)) {
          combined.push({
            id: String(t.id || ''),
            title: String(t.title || t.id || 'Factory task'),
            status: String(t.status || 'unknown'),
            source: 'factory',
            updatedAt: t.updatedAt,
          });
        }
      }
      if (agRes.status === 'fulfilled' && Array.isArray(agRes.value?.tasks)) {
        for (const t of agRes.value.tasks.slice(0, 30)) {
          combined.push({
            id: String(t.id || ''),
            title: String(t.title || t.prompt || 'Desktop task').slice(0, 90),
            status: String(t.status || 'unknown'),
            source: 'agent',
            updatedAt: t.updatedAt,
          });
        }
      }
      if (podRes.status === 'fulfilled' && Array.isArray(podRes.value?.plans)) {
        for (const p of podRes.value.plans.slice(0, 20)) {
          combined.push({
            id: String(p.podId || ''),
            title: String(p.missionTitle || p.podId || 'Pod'),
            status: String(p.status || 'active'),
            source: 'pod',
            updatedAt: p.updatedAt,
          });
        }
      }
      setTasks(combined);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
    const id = window.setInterval(() => void loadAll(), 10_000);
    return () => window.clearInterval(id);
  }, []);

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#080b10]">
      <div className="flex items-center justify-between border-b border-white/10 px-3 py-2">
        <span className="text-[12px] font-medium text-neutral-300">
          Background Tasks ({tasks.length})
        </span>
        <button
          type="button"
          onClick={() => void loadAll()}
          className="cursor-pointer rounded border border-white/10 px-2.5 py-1 text-[11px] text-neutral-300 hover:bg-white/[0.06]"
        >
          Refresh
        </button>
      </div>
      <div className="jv-scroll min-h-0 flex-1 space-y-1.5 overflow-y-auto p-3">
        {loading && <div className="text-[12px] text-neutral-400">Loading background tasks...</div>}
        {!loading && tasks.length === 0 && (
          <div className="py-10 text-center text-[12px] text-neutral-500">No background tasks recorded.</div>
        )}
        {tasks.map((t) => {
          const isRunning = /running|active|queued|in_progress/i.test(t.status);
          const isFail = /fail|error|block|cancel/i.test(t.status);
          return (
            <div
              key={`${t.source}-${t.id}`}
              className="flex items-center justify-between gap-3 rounded-lg border border-white/[0.07] bg-white/[0.02] px-3 py-2"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${
                    isFail
                      ? 'bg-red-400'
                      : isRunning
                        ? 'animate-pulse bg-cyan-400'
                        : 'bg-emerald-400'
                  }`}
                />
                <span className="truncate text-[12px] text-neutral-200">{t.title}</span>
              </div>
              <span className="shrink-0 rounded border border-white/10 px-1.5 py-0.5 font-mono text-[10px] text-neutral-400">
                {t.source} · {t.status}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
