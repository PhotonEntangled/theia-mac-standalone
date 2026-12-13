import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronLeft,
  Clock,
  Loader2,
  Mic,
  Plus,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import { ContinuousWaveformEditor } from './ContinuousWaveformEditor';
import { SceneCuesStudio } from './SceneCuesStudio';
import type { VoiceoverItem, VoiceoverScene } from './types';

export type { VoiceoverItem, VoiceoverScene };

interface VoiceoverStudioModalProps {
  open: boolean;
  onClose: () => void;
  onQueueUpdated?: (pendingCount: number) => void;
}

export function VoiceoverStudioModal({
  open,
  onClose,
  onQueueUpdated,
}: VoiceoverStudioModalProps) {
  const [items, setItems] = useState<VoiceoverItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'scenes' | 'continuous'>('scenes');
  const [batchCompleteMsg, setBatchCompleteMsg] = useState<string | null>(null);

  // Add script form
  const [showAddForm, setShowAddForm] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newScript, setNewScript] = useState('');
  const [adding, setAdding] = useState(false);

  const pendingItems = useMemo(() => items.filter((i) => i.status === 'pending'), [items]);
  const recordedItems = useMemo(() => items.filter((i) => i.status === 'recorded'), [items]);
  const activeItem = useMemo(
    () => (activeId ? items.find((i) => i.id === activeId) || null : null),
    [activeId, items],
  );

  const loadQueue = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/aletheia/voiceovers');
      if (!res.ok) throw new Error(`Failed to load queue (${res.status})`);
      const data = (await res.json()) as {
        ok?: boolean;
        items?: VoiceoverItem[];
        pendingCount?: number;
      };
      const list = Array.isArray(data.items) ? data.items : [];
      setItems(list);
      onQueueUpdated?.(data.pendingCount ?? list.filter((i) => i.status === 'pending').length);
      return list;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load voiceover queue');
      return [];
    } finally {
      setLoading(false);
    }
  }, [onQueueUpdated]);

  useEffect(() => {
    if (!open) return;
    setBatchCompleteMsg(null);
    void loadQueue();
  }, [open, loadQueue]);

  const startBatchSession = useCallback(() => {
    setBatchCompleteMsg(null);
    setError(null);
    const next = pendingItems[0] || items[0] || null;
    if (next) {
      setActiveId(next.id);
      setViewMode(next.scenes.length > 0 ? 'scenes' : 'continuous');
    }
  }, [items, pendingItems]);

  const openScript = useCallback((item: VoiceoverItem) => {
    setBatchCompleteMsg(null);
    setError(null);
    setActiveId(item.id);
    setViewMode(item.scenes.length > 0 ? 'scenes' : 'continuous');
  }, []);

  const handleItemUpdatedInPlace = useCallback((updated: VoiceoverItem) => {
    setItems((prev) => prev.map((it) => (it.id === updated.id ? updated : it)));
  }, []);

  const handleCompletedSubmission = useCallback(
    async (submitted: VoiceoverItem) => {
      const refreshed = await loadQueue();
      const nextPending = refreshed.find((i) => i.status === 'pending' && i.id !== submitted.id);
      if (nextPending) {
        setActiveId(nextPending.id);
        setViewMode(nextPending.scenes.length > 0 ? 'scenes' : 'continuous');
      } else {
        setActiveId(null);
        setBatchCompleteMsg(`Saved "${submitted.title}" — all queued voiceovers are recorded!`);
      }
    },
    [loadQueue],
  );

  const handleDelete = useCallback(
    async (id: string) => {
      setError(null);
      try {
        const res = await fetch(`/api/aletheia/voiceovers/${encodeURIComponent(id)}`, {
          method: 'DELETE',
        });
        if (!res.ok) throw new Error(`Delete failed (${res.status})`);
        if (activeId === id) {
          setActiveId(null);
        }
        await loadQueue();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to delete item');
      }
    },
    [activeId, loadQueue],
  );

  const handleAddScript = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (!newTitle.trim() || !newScript.trim() || adding) return;
      setAdding(true);
      setError(null);
      try {
        const res = await fetch('/api/aletheia/voiceovers', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: newTitle.trim(),
            script: newScript.trim(),
          }),
        });
        if (!res.ok) throw new Error(`Failed to enqueue (${res.status})`);
        setNewTitle('');
        setNewScript('');
        setShowAddForm(false);
        await loadQueue();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to add script');
      } finally {
        setAdding(false);
      }
    },
    [adding, loadQueue, newScript, newTitle],
  );

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-[#0b0c10] text-[#f1f5f9]"
      role="dialog"
      aria-modal="true"
      aria-label="Voiceover Studio"
      data-testid="voiceover-studio-modal"
    >
      {/* Top Studio Header */}
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-[#cbd5e1]/15 bg-[#0f1117] px-4 pt-[max(env(safe-area-inset-top),0.75rem)] pb-3">
        <div className="flex min-w-0 items-center gap-2.5">
          {activeItem ? (
            <button
              type="button"
              onClick={() => {
                setError(null);
                setActiveId(null);
              }}
              className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md border border-[#cbd5e1]/15 bg-[#0b0c10] text-[#cbd5e1] hover:border-[#cbd5e1]/35 hover:text-white"
              aria-label="Back to queue"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
          ) : (
            <span className="h-4 w-1 shrink-0 rounded-full bg-[#dc2626] shadow-[0_0_8px_rgba(220,38,38,0.7)]" />
          )}
          <div className="min-w-0">
            <h2 className="truncate font-display text-[0.95rem] font-semibold tracking-[0.12em] text-[#f8fafc]">
              {activeItem ? activeItem.title : 'VOICEOVER STUDIO'}
            </h2>
            <p className="font-mono text-[0.65rem] text-[#cbd5e1]/60">
              {activeItem
                ? `~${activeItem.estimatedSeconds}s target · ${pendingItems.length} pending in queue`
                : `${pendingItems.length} pending · ${recordedItems.length} recorded`}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Close Voiceover Studio"
          className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md border border-[#cbd5e1]/15 bg-[#0b0c10] text-[#cbd5e1] hover:border-[#cbd5e1]/35 hover:text-white"
        >
          <X className="h-4 w-4" />
        </button>
      </header>

      {/* Natural Pace Banner */}
      <div className="shrink-0 border-b border-[#cbd5e1]/10 bg-[#12141c] px-4 py-1.5 text-center text-[0.74rem] text-[#cbd5e1]">
        Read naturally at your own pace. Video timing and captions automatically sync to your voice.
      </div>

      {error && (
        <div className="mx-4 mt-2.5 rounded-lg border border-[#dc2626]/50 bg-[#dc2626]/15 px-3 py-2 text-[0.78rem] text-[#fca5a5]">
          {error}
        </div>
      )}

      {batchCompleteMsg && !activeItem && (
        <div className="mx-4 mt-2.5 flex items-center gap-2 rounded-lg border border-[#10b981]/45 bg-[#10b981]/15 px-3 py-2 text-[0.8rem] text-[#6ee7b7]">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{batchCompleteMsg}</span>
        </div>
      )}

      {/* Main Content */}
      {!activeItem ? (
        /* QUEUE LIST VIEW */
        <div className="flex-1 overflow-y-auto px-4 py-4">
          <div className="mx-auto flex w-full max-w-2xl flex-col gap-3 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={startBatchSession}
                disabled={items.length === 0}
                data-testid="start-batch-session-btn"
                className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-[#dc2626]/60 bg-[#dc2626] px-4 py-2.5 text-[0.84rem] font-semibold text-white shadow-[0_0_18px_rgba(220,38,38,0.35)] transition-colors hover:bg-[#b91c1c] disabled:opacity-40"
              >
                <Mic className="h-4 w-4" />
                <span>
                  {pendingItems.length > 0
                    ? `Start Batch Session (${pendingItems.length} Pending)`
                    : 'Open Recorder'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setShowAddForm((v) => !v)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#cbd5e1]/20 bg-[#12141c] px-3 py-2 text-[0.78rem] font-medium text-[#cbd5e1] hover:border-[#cbd5e1]/40 hover:text-white"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add Script</span>
              </button>
            </div>

            {showAddForm && (
              <form
                onSubmit={(e) => void handleAddScript(e)}
                className="space-y-2.5 rounded-xl border border-[#cbd5e1]/15 bg-[#101218] p-3.5"
              >
                <input
                  type="text"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="Script title (e.g. Kurzgesagt Short v4)"
                  className="w-full rounded-md border border-[#cbd5e1]/20 bg-[#0b0c10] px-3 py-2 text-[0.85rem] text-[#f8fafc] placeholder-[#cbd5e1]/40 focus:border-[#dc2626] focus:outline-none"
                />
                <textarea
                  value={newScript}
                  onChange={(e) => setNewScript(e.target.value)}
                  rows={4}
                  placeholder="Paste clean teleprompter script..."
                  className="w-full rounded-md border border-[#cbd5e1]/20 bg-[#0b0c10] px-3 py-2 text-[0.85rem] text-[#f8fafc] placeholder-[#cbd5e1]/40 focus:border-[#dc2626] focus:outline-none"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowAddForm(false)}
                    className="cursor-pointer rounded-md border border-[#cbd5e1]/20 px-3 py-1.5 text-[0.76rem] text-[#cbd5e1]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={adding || !newTitle.trim() || !newScript.trim()}
                    className="cursor-pointer rounded-md bg-[#dc2626] px-3.5 py-1.5 text-[0.76rem] font-medium text-white hover:bg-[#b91c1c] disabled:opacity-50"
                  >
                    {adding ? 'Adding…' : 'Enqueue Script'}
                  </button>
                </div>
              </form>
            )}

            {loading && items.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-12 text-[0.85rem] text-[#cbd5e1]/60">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Loading voiceover queue…</span>
              </div>
            ) : items.length === 0 ? (
              <div className="rounded-xl border border-[#cbd5e1]/15 bg-[#101218] p-8 text-center text-[0.85rem] text-[#cbd5e1]/60">
                No scripts in the voiceover queue yet.
              </div>
            ) : (
              <div className="space-y-2.5">
                {items.map((item) => {
                  const isRecorded = item.status === 'recorded';
                  const scenesRecorded = item.scenes.filter((s) => Boolean(s.recording)).length;
                  return (
                    <div
                      key={item.id}
                      className="rounded-xl border border-[#cbd5e1]/15 bg-[#101218] p-3.5 transition-colors hover:border-[#cbd5e1]/30"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <button
                          type="button"
                          onClick={() => openScript(item)}
                          className="min-w-0 flex-1 cursor-pointer text-left"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`inline-flex items-center rounded-full px-2 py-0.5 font-mono text-[0.64rem] font-semibold uppercase tracking-[0.08em] ${
                                isRecorded
                                  ? 'border border-[#10b981]/40 bg-[#10b981]/15 text-[#6ee7b7]'
                                  : 'border border-[#dc2626]/50 bg-[#dc2626]/15 text-[#fca5a5]'
                              }`}
                            >
                              {isRecorded ? 'Recorded' : 'Pending'}
                            </span>
                            <span className="inline-flex items-center gap-1 font-mono text-[0.68rem] text-[#cbd5e1]/60">
                              <Clock className="h-3 w-3" />~{item.estimatedSeconds}s
                            </span>
                            {item.scenes.length > 0 && (
                              <span className="font-mono text-[0.68rem] text-[#cbd5e1]/55">
                                {scenesRecorded > 0
                                  ? `${scenesRecorded}/${item.scenes.length} scenes`
                                  : `${item.scenes.length} scenes`}
                              </span>
                            )}
                          </div>
                          <h3 className="mt-1.5 text-[0.95rem] font-semibold text-[#f8fafc]">
                            {item.title}
                          </h3>
                          <p className="mt-1 line-clamp-2 text-[0.78rem] text-[#cbd5e1]/65">
                            {item.script}
                          </p>
                        </button>

                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openScript(item)}
                            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#dc2626]/50 bg-[#dc2626]/15 px-2.5 py-1.5 text-[0.74rem] font-medium text-[#fca5a5] hover:bg-[#dc2626] hover:text-white"
                          >
                            <Mic className="h-3.5 w-3.5" />
                            <span>{isRecorded ? 'Retake' : 'Record'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDelete(item.id)}
                            aria-label={`Delete ${item.title}`}
                            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md border border-[#cbd5e1]/15 text-[#cbd5e1]/60 hover:border-[#dc2626]/50 hover:text-[#fca5a5]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      {isRecorded && (
                        <div className="mt-2.5 flex items-center gap-2 border-t border-[#cbd5e1]/10 pt-2.5">
                          <Volume2 className="h-3.5 w-3.5 shrink-0 text-[#6ee7b7]" />
                          <audio
                            controls
                            preload="none"
                            src={`/api/aletheia/voiceovers/${encodeURIComponent(item.id)}/audio`}
                            className="h-8 w-full max-w-sm"
                          />
                          {item.durationSeconds && (
                            <span className="shrink-0 font-mono text-[0.68rem] text-[#cbd5e1]/60">
                              {item.durationSeconds.toFixed(1)}s
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : (
        /* ACTIVE SCRIPT STUDIO VIEW */
        <div className="flex flex-1 flex-col overflow-hidden">
          {/* Meta & Mode Toggle Sub-bar */}
          <div className="shrink-0 border-b border-[#cbd5e1]/10 bg-[#0d0f15] px-4 py-2.5">
            <div className="mx-auto flex w-full max-w-2xl flex-wrap items-center justify-between gap-2">
              {activeItem.pronunciationNote ? (
                <div className="rounded-md border border-[#cbd5e1]/20 bg-[#141720] px-3 py-1 text-[0.75rem] text-[#e2e8f0]">
                  <span className="font-semibold text-[#fca5a5]">Note:</span>{' '}
                  {activeItem.pronunciationNote}
                </div>
              ) : (
                <div />
              )}

              {activeItem.scenes.length > 0 && (
                <div className="inline-flex rounded-lg border border-[#cbd5e1]/15 bg-[#101218] p-0.5 text-[0.72rem]">
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setViewMode('scenes');
                    }}
                    className={`cursor-pointer rounded-md px-2.5 py-1 font-medium ${
                      viewMode === 'scenes'
                        ? 'bg-[#dc2626] text-white'
                        : 'text-[#cbd5e1]/70 hover:text-white'
                    }`}
                  >
                    Scene Cues
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setViewMode('continuous');
                    }}
                    className={`cursor-pointer rounded-md px-2.5 py-1 font-medium ${
                      viewMode === 'continuous'
                        ? 'bg-[#dc2626] text-white'
                        : 'text-[#cbd5e1]/70 hover:text-white'
                    }`}
                  >
                    Continuous
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Mode Body */}
          {viewMode === 'scenes' && activeItem.scenes.length > 0 ? (
            <SceneCuesStudio
              item={activeItem}
              onItemUpdated={handleItemUpdatedInPlace}
              onStitchSubmitted={handleCompletedSubmission}
              onError={setError}
            />
          ) : (
            <ContinuousWaveformEditor
              item={activeItem}
              onSubmitted={handleCompletedSubmission}
              onError={setError}
            />
          )}
        </div>
      )}
    </div>
  );
}
