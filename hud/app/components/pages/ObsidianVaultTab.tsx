'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { subscribeAgentActivity } from '@/app/lib/agentActivity';

interface VaultItem {
  path: string;
  title?: string;
  snippet?: string;
  score?: number;
  folder?: string;
}

function normalizeVaultList(raw: unknown): VaultItem[] {
  if (!raw || typeof raw !== 'object') return [];
  const obj = raw as Record<string, unknown>;
  const candidates =
    (Array.isArray(obj.files) && obj.files) ||
    (Array.isArray(obj.notes) && obj.notes) ||
    (Array.isArray(obj.results) && obj.results) ||
    (Array.isArray(obj.items) && obj.items) ||
    [];

  return candidates
    .map((entry): VaultItem | null => {
      if (typeof entry === 'string') {
        const parts = entry.split('/');
        return {
          path: entry,
          title: parts[parts.length - 1]?.replace(/\.md$/i, '') || entry,
          folder: parts.length > 1 ? parts[0] : 'root',
        };
      }
      if (!entry || typeof entry !== 'object') return null;
      const rec = entry as Record<string, unknown>;
      const p = String(rec.path ?? rec.relPath ?? rec.file ?? rec.id ?? '').trim();
      if (!p) return null;
      const parts = p.split('/');
      return {
        path: p,
        title: String(rec.title ?? parts[parts.length - 1]?.replace(/\.md$/i, '') ?? p),
        snippet: typeof rec.snippet === 'string' ? rec.snippet : typeof rec.excerpt === 'string' ? rec.excerpt : undefined,
        score: typeof rec.score === 'number' ? rec.score : undefined,
        folder: parts.length > 1 ? parts[0] : 'root',
      };
    })
    .filter((v): v is VaultItem => v !== null);
}

export function ObsidianVaultTab({ query }: { query: string }) {
  const [items, setItems] = useState<VaultItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [noteContent, setNoteContent] = useState<string | null>(null);
  const [loadingNote, setLoadingNote] = useState(false);

  const loadVault = useCallback(async (q: string) => {
    try {
      setError(null);
      const url = q.trim()
        ? `/api/aletheia/memory?q=${encodeURIComponent(q.trim())}`
        : '/api/aletheia/memory';
      const res = await fetch(url, { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setError((data as { error?: string } | null)?.error || `Vault returned HTTP ${res.status}`);
        setItems([]);
        return;
      }
      setItems(normalizeVaultList(data));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reach aletheia-server vault.');
      setItems([]);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadVault(query);
    }, query.trim() ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [query, loadVault]);

  useEffect(() => subscribeAgentActivity((event) => {
    if (event.kind === 'memory-sync') {
      void loadVault(query);
    }
  }), [loadVault, query]);

  const openNote = async (relPath: string) => {
    setSelectedPath(relPath);
    setLoadingNote(true);
    setNoteContent(null);
    try {
      const res = await fetch(`/api/aletheia/memory?path=${encodeURIComponent(relPath)}`, { cache: 'no-store' });
      const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      const text =
        typeof data?.content === 'string'
          ? data.content
          : typeof (data?.note as Record<string, unknown> | undefined)?.content === 'string'
            ? String((data?.note as Record<string, unknown>).content)
            : JSON.stringify(data, null, 2);
      setNoteContent(text);
    } catch (err) {
      setNoteContent(`Failed to load note: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoadingNote(false);
    }
  };

  if (items === null) {
    return <p className="jv-readout py-16 text-center">Syncing ALETHEIORAMA vault from aletheia-server…</p>;
  }

  if (error) {
    return (
      <div className="jv-glass mx-auto max-w-lg p-6 text-center">
        <p className="text-sm font-medium text-amber-300">Obsidian Vault Unreachable</p>
        <p className="mt-1 text-xs text-white/60">{error}</p>
        <button type="button" className="jv-btn mt-4" onClick={() => void loadVault(query)}>Retry</button>
      </div>
    );
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(280px,380px)_1fr]">
      <div className="jv-glass max-h-[68vh] overflow-y-auto p-3">
        <div className="mb-2 flex items-center justify-between px-2 text-[11px] uppercase tracking-wider text-white/50">
          <span>ALETHEIORAMA ({items.length})</span>
          <button type="button" className="text-white/70 hover:text-white" onClick={() => void loadVault(query)}>
            Refresh
          </button>
        </div>
        {items.length === 0 ? (
          <p className="px-2 py-8 text-center text-xs text-white/50">No matching vault notes.</p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {items.slice(0, 120).map((item) => {
              const active = selectedPath === item.path;
              return (
                <button
                  key={item.path}
                  type="button"
                  onClick={() => void openNote(item.path)}
                  className={`rounded-lg border px-3 py-2 text-left transition ${
                    active
                      ? 'border-cyan-400/50 bg-cyan-500/10 text-white'
                      : 'border-white/5 bg-white/[0.02] text-white/80 hover:border-white/15 hover:bg-white/[0.05]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-medium">{item.title}</span>
                    {item.folder && (
                      <span className="shrink-0 rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-white/60">
                        {item.folder}
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 truncate text-[10px] text-white/45">{item.path}</div>
                  {item.snippet && (
                    <div className="mt-1 line-clamp-2 text-[11px] text-white/65">{item.snippet}</div>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="jv-glass max-h-[68vh] overflow-y-auto p-5">
        {!selectedPath ? (
          <div className="py-20 text-center text-xs text-white/50">
            Select any note from ALETHEIORAMA (`_theia-memory/`, `Papers/`, `Debby Research/`, `Journal/`) to read it here.
          </div>
        ) : loadingNote ? (
          <p className="jv-readout py-16 text-center">Loading {selectedPath}…</p>
        ) : (
          <div>
            <div className="mb-3 flex items-center justify-between border-b border-white/10 pb-2">
              <span className="truncate text-xs font-semibold text-white/90">{selectedPath}</span>
              <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-[10px] text-emerald-300">Obsidian Sync</span>
            </div>
            <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed text-white/85">
              {noteContent}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}
