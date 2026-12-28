'use client';

import { useEffect, useState } from 'react';
import { PlanMarkdownRenderer } from '../../aletheia/PlanMarkdownRenderer';

interface ArtifactEntry {
  podId: string;
  stage: string;
  name: string;
  path: string;
  mtimeMs: number;
  size: number;
}

export function ArtifactsTab() {
  const [items, setItems] = useState<ArtifactEntry[]>([]);
  const [selectedPath, setSelectedPath] = useState<string>('');
  const [content, setContent] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [reading, setReading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void fetch('/api/workbench/artifacts', { cache: 'no-store' })
      .then((r) => r.json())
      .then((data: { ok?: boolean; items?: ArtifactEntry[] }) => {
        if (cancelled) return;
        const list = Array.isArray(data.items) ? data.items : [];
        setItems(list);
        if (list.length > 0) {
          setSelectedPath(list[0].path);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!selectedPath) return;
    let cancelled = false;
    setReading(true);
    void fetch(`/api/workbench/artifacts?path=${encodeURIComponent(selectedPath)}`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((data: { ok?: boolean; content?: string }) => {
        if (!cancelled && data.ok && typeof data.content === 'string') {
          setContent(data.content);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setReading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedPath]);

  return (
    <div className="flex h-full min-h-0 bg-[#080b10]">
      <aside className="jv-scroll w-56 shrink-0 overflow-y-auto border-r border-white/10 p-2">
        <div className="px-2 py-1 text-[11px] font-medium text-neutral-400">
          Artifacts ({items.length})
        </div>
        {loading && <div className="px-2 py-2 text-[11px] text-neutral-500">Loading...</div>}
        <div className="mt-1 space-y-1">
          {items.map((item) => {
            const active = item.path === selectedPath;
            return (
              <button
                key={item.path}
                type="button"
                onClick={() => setSelectedPath(item.path)}
                className={`w-full cursor-pointer rounded-md px-2 py-1.5 text-left transition-colors ${
                  active ? 'bg-white/[0.08] text-white' : 'text-neutral-400 hover:bg-white/[0.04] hover:text-neutral-200'
                }`}
              >
                <div className="truncate text-[11.5px] font-medium">{item.name}</div>
                <div className="truncate font-mono text-[10px] text-neutral-500">
                  {item.podId.slice(-10)} · {item.stage}
                </div>
              </button>
            );
          })}
        </div>
      </aside>
      <div className="jv-scroll min-w-0 flex-1 overflow-y-auto p-4">
        {reading ? (
          <div className="text-[12px] text-neutral-400">Loading artifact...</div>
        ) : content ? (
          <PlanMarkdownRenderer content={content} />
        ) : (
          <div className="text-[12px] text-neutral-500">Select an artifact to inspect.</div>
        )}
      </div>
    </div>
  );
}
