import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  MessageSquarePlus,
  Pencil,
  Pin,
  Search,
  Trash2,
  X,
  Bot,
} from 'lucide-react';
import type { TalkThread } from './types';

export interface SubagentThreadItem {
  sessionKey: string;
  label: string;
  parentSessionKey?: string;
  status: string;
  model: string;
  messageCount: number;
  updatedAt: number;
  lastPreview: string;
}

interface ThreadSidebarProps {
  threads: TalkThread[];
  activeSessionKey: string;
  generatingSessionKeys: Set<string>;
  loading?: boolean;
  onSelectThread: (sessionKey: string) => void;
  onCreateThread: () => void | Promise<void>;
  onRenameThread: (id: string, title: string) => void | Promise<void>;
  onTogglePinThread: (id: string, pinned: boolean) => void | Promise<void>;
  onDeleteThread: (id: string) => void | Promise<void>;
  /** Desktop collapsible sidebar vs mobile slide-over drawer */
  variant: 'desktop' | 'mobile';
  open: boolean;
  onClose: () => void;
  onSelectSubagent?: (sessionKey: string) => void;
}

const GROUP_ORDER = ['Pinned', 'Today', 'Yesterday', 'This week', 'This month', 'Earlier'] as const;

function getThreadGroup(thread: TalkThread, nowMs: number): (typeof GROUP_ORDER)[number] {
  if (thread.pinned) return 'Pinned';
  const updatedMs = Date.parse(thread.updatedAt);
  if (!Number.isFinite(updatedMs)) return 'Earlier';
  const startOfDay = (t: number) => new Date(t).setHours(0, 0, 0, 0);
  const days = Math.round((startOfDay(nowMs) - startOfDay(updatedMs)) / 86_400_000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return 'This week';
  if (days < 31) return 'This month';
  return 'Earlier';
}

function formatRelativeTime(iso: string, nowMs: number): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 45) return 'now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d`;
  const d = new Date(ts);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

interface ThreadRowProps {
  thread: TalkThread;
  active: boolean;
  generating: boolean;
  nowMs: number;
  onSelect: () => void;
  onRename: (title: string) => void | Promise<void>;
  onTogglePin: () => void | Promise<void>;
  onDelete: () => void | Promise<void>;
}

function ThreadRow({
  thread,
  active,
  generating,
  nowMs,
  onSelect,
  onRename,
  onTogglePin,
  onDelete,
}: ThreadRowProps) {
  const [rowMode, setRowMode] = useState<'idle' | 'rename' | 'delete'>('idle');
  const [draft, setDraft] = useState(thread.title);

  useEffect(() => {
    setDraft(thread.title);
  }, [thread.title]);

  // Auto-reset 2-tap delete confirmation after 3.5s
  useEffect(() => {
    if (rowMode !== 'delete') return;
    const timer = window.setTimeout(() => setRowMode('idle'), 3500);
    return () => window.clearTimeout(timer);
  }, [rowMode]);

  const commitRename = () => {
    const trimmed = draft.trim();
    setRowMode('idle');
    if (trimmed && trimmed !== thread.title) {
      void onRename(trimmed);
    } else {
      setDraft(thread.title);
    }
  };

  return (
    <div
      role="button"
      tabIndex={0}
      aria-current={active ? 'true' : undefined}
      data-testid={`thread-row-${thread.id}`}
      onClick={() => {
        if (rowMode === 'idle') onSelect();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && rowMode === 'idle') onSelect();
      }}
      className={`group relative cursor-pointer rounded-md px-3 py-2 outline-none transition-colors ${
        active
          ? 'bg-gradient-to-r from-cyan-500/20 via-cyan-500/8 to-transparent text-[#f8fafc]'
          : 'text-[#cbd5e1] hover:bg-[#14161e] hover:text-[#f8fafc]'
      }`}
    >
      {/* Active 2px crimson accent bar */}
      {active && (
        <span
          aria-hidden="true"
          className="absolute bottom-1.5 left-0 top-1.5 w-[2px] rounded-full bg-cyan-400 shadow-[0_0_10px_rgba(34,211,238,0.85)]"
        />
      )}

      {rowMode === 'rename' ? (
        <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
          <input
            autoFocus
            type="text"
            value={draft}
            maxLength={120}
            aria-label="Rename thread"
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') commitRename();
              if (e.key === 'Escape') {
                setDraft(thread.title);
                setRowMode('idle');
              }
            }}
            className="min-w-0 flex-1 rounded border border-cyan-400/50 bg-[#050b12] px-2 py-1 text-[0.78rem] text-[#f8fafc] outline-none focus:border-cyan-400"
          />
          <button
            type="button"
            title="Save title"
            onMouseDown={(e) => e.preventDefault()}
            onClick={commitRename}
            className="grid h-6 w-6 shrink-0 cursor-pointer place-items-center rounded text-[#cbd5e1] hover:bg-[#1e212d] hover:text-white"
          >
            <Check className="h-3.5 w-3.5 text-emerald-400" />
          </button>
          <button
            type="button"
            title="Cancel rename"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setDraft(thread.title);
              setRowMode('idle');
            }}
            className="grid h-6 w-6 shrink-0 cursor-pointer place-items-center rounded text-[#94a3b8] hover:bg-[#1e212d] hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : (
        <div className="flex items-start gap-1.5">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              {generating && (
                <span
                  data-testid={`thread-generating-${thread.id}`}
                  title="Generating reply"
                  className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-cyan-400 shadow-[0_0_8px_rgba(34,211,238,0.9)]"
                />
              )}
              <span
                className={`truncate text-[0.8rem] font-medium leading-tight ${
                  active ? 'text-[#f8fafc]' : 'text-[#cbd5e1]'
                }`}
              >
                {thread.title}
              </span>
            </div>
            <div className="mt-0.5 flex items-center gap-1.5 text-[0.68rem] text-[#94a3b8]">
              <span className="min-w-0 flex-1 truncate">
                {thread.lastPreview || 'No messages yet'}
              </span>
              <span className="shrink-0 font-mono text-[0.64rem] text-[#64748b]">
                {formatRelativeTime(thread.updatedAt, nowMs)}
              </span>
            </div>
          </div>

          {rowMode === 'delete' ? (
            <button
              type="button"
              data-testid={`thread-delete-confirm-${thread.id}`}
              onClick={(e) => {
                e.stopPropagation();
                setRowMode('idle');
                void onDelete();
              }}
              className="shrink-0 cursor-pointer rounded border border-[#dc2626]/70 bg-[#dc2626]/20 px-1.5 py-0.5 text-[0.66rem] font-medium text-[#fca5a5] transition-colors hover:bg-[#dc2626] hover:text-white"
            >
              {thread.sessionKey === 'agent:main:main' ? 'Clear?' : 'Delete?'}
            </button>
          ) : (
            <div
              className={`flex shrink-0 items-center gap-0.5 transition-opacity ${
                thread.pinned
                  ? 'opacity-100'
                  : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
              }`}
            >
              <button
                type="button"
                title={thread.pinned ? 'Unpin thread' : 'Pin thread'}
                aria-label={thread.pinned ? 'Unpin thread' : 'Pin thread'}
                onClick={(e) => {
                  e.stopPropagation();
                  void onTogglePin();
                }}
                className={`grid h-6 w-6 cursor-pointer place-items-center rounded transition-colors hover:bg-[#1e212d] ${
                  thread.pinned ? 'text-cyan-400' : 'text-[#94a3b8] hover:text-[#f8fafc]'
                }`}
              >
                <Pin className="h-3 w-3" />
              </button>
              <span
                className={
                  thread.pinned
                    ? 'hidden items-center gap-0.5 group-hover:flex group-focus-within:flex'
                    : 'flex items-center gap-0.5'
                }
              >
                <button
                  type="button"
                  title="Rename thread"
                  aria-label="Rename thread"
                  onClick={(e) => {
                    e.stopPropagation();
                    setDraft(thread.title);
                    setRowMode('rename');
                  }}
                  className="grid h-6 w-6 cursor-pointer place-items-center rounded text-[#94a3b8] transition-colors hover:bg-[#1e212d] hover:text-[#f8fafc]"
                >
                  <Pencil className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  title={thread.sessionKey === 'agent:main:main' ? 'Clear Main history' : 'Delete thread'}
                  aria-label={thread.sessionKey === 'agent:main:main' ? 'Clear Main history' : 'Delete thread'}
                  onClick={(e) => {
                    e.stopPropagation();
                    setRowMode('delete');
                  }}
                  className="grid h-6 w-6 cursor-pointer place-items-center rounded text-[#94a3b8] transition-colors hover:bg-[#2a1216] hover:text-[#fca5a5]"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function ThreadSidebar({
  threads,
  activeSessionKey,
  generatingSessionKeys,
  loading = false,
  onSelectThread,
  onCreateThread,
  onRenameThread,
  onTogglePinThread,
  onDeleteThread,
  variant,
  open,
  onClose,
  onSelectSubagent,
}: ThreadSidebarProps) {
  const [filter, setFilter] = useState('');
  const [subagents, setSubagents] = useState<SubagentThreadItem[]>([]);

  useEffect(() => {
    if (!open && variant === 'mobile') return;
    let active = true;
    const loadSubs = async () => {
      try {
        const res = await fetch('/api/aletheia/subagents', { cache: 'no-store' });
        const data = (await res.json().catch(() => null)) as { ok?: boolean; subagents?: SubagentThreadItem[] } | null;
        if (active && data?.ok && Array.isArray(data.subagents)) {
          setSubagents(data.subagents);
        }
      } catch {
        // non-fatal offline fallback
      }
    };
    void loadSubs();
    const t = window.setInterval(() => void loadSubs(), 10_000);
    return () => {
      active = false;
      window.clearInterval(t);
    };
  }, [open, variant]);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  const grouped = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const filtered = q
      ? threads.filter(
          (t) =>
            t.title.toLowerCase().includes(q) ||
            t.lastPreview.toLowerCase().includes(q),
        )
      : threads;

    const map = new Map<string, TalkThread[]>();
    for (const label of GROUP_ORDER) {
      map.set(label, []);
    }
    for (const thread of filtered) {
      const bucket = getThreadGroup(thread, nowMs);
      map.get(bucket)?.push(thread);
    }
    return GROUP_ORDER.map((label) => ({
      label,
      items: map.get(label) || [],
    })).filter((g) => g.items.length > 0);
  }, [threads, filter, nowMs]);

  if (!open) return null;

  const panelContent = (
    <div className="flex h-full min-h-0 flex-col bg-[#040910] text-[#f1f5f9]">
      {/* Top Bar: + New Thread & optional Close (mobile) */}
      <div className="flex shrink-0 items-center gap-2 border-b border-cyan-500/20 px-3 py-2.5">
        <button
          type="button"
          data-testid="new-thread-btn"
          onClick={() => {
            void onCreateThread();
            if (variant === 'mobile') onClose();
          }}
          className="flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-md border border-cyan-400/50 bg-cyan-500/20 px-3 py-1.5 text-[0.78rem] font-medium text-cyan-100 transition-colors hover:border-cyan-300 hover:bg-cyan-500/35"
        >
          <MessageSquarePlus className="h-3.5 w-3.5" />
          <span>New Thread</span>
        </button>
        {variant === 'mobile' && (
          <button
            type="button"
            aria-label="Close threads drawer"
            onClick={onClose}
            className="grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded-md border border-[#cbd5e1]/15 bg-[#111216] text-[#cbd5e1] hover:border-[#cbd5e1]/30 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Quick Filter */}
      <div className="shrink-0 border-b border-[#cbd5e1]/10 px-3 py-2">
        <div className="relative flex items-center">
          <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[#64748b]" />
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter threads…"
            aria-label="Filter threads"
            className="w-full rounded-md border border-cyan-500/20 bg-[#111216] py-1 pl-8 pr-7 text-[0.75rem] text-[#f1f5f9] placeholder:text-[#64748b] outline-none transition-colors focus:border-[#cbd5e1]/30"
          />
          {filter && (
            <button
              type="button"
              aria-label="Clear filter"
              onClick={() => setFilter('')}
              className="absolute right-2 cursor-pointer text-[#64748b] hover:text-[#cbd5e1]"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {/* Scrollable Grouped Thread List */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {loading && threads.length === 0 ? (
          <div className="px-3 py-6 text-center text-[0.76rem] text-[#64748b]">
            Loading threads…
          </div>
        ) : grouped.length === 0 ? (
          <div className="px-3 py-6 text-center text-[0.76rem] text-[#64748b]">
            {filter.trim() ? 'No matching threads' : 'No threads yet'}
          </div>
        ) : (
          <div className="space-y-3">
            {grouped.map((group) => (
              <div key={group.label}>
                <div className="mb-1 px-2 text-[0.65rem] font-semibold uppercase tracking-[0.12em] text-[#64748b]">
                  {group.label}
                </div>
                <div className="space-y-0.5">
                  {group.items.map((thread) => (
                    <ThreadRow
                      key={thread.id}
                      thread={thread}
                      active={thread.sessionKey === activeSessionKey}
                      generating={generatingSessionKeys.has(thread.sessionKey)}
                      nowMs={nowMs}
                      onSelect={() => {
                        onSelectThread(thread.sessionKey);
                        if (variant === 'mobile') onClose();
                      }}
                      onRename={(title) => onRenameThread(thread.id, title)}
                      onTogglePin={() => onTogglePinThread(thread.id, !thread.pinned)}
                      onDelete={() => onDeleteThread(thread.id)}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
        {subagents.length > 0 && (
          <div className="mt-4 border-t border-cyan-500/20 pt-3">
            <div className="mb-1.5 flex items-center justify-between px-2 text-[0.65rem] font-semibold uppercase tracking-[0.12em] text-cyan-300/80">
              <span>Subagents ({subagents.length})</span>
              <Bot className="h-3 w-3 text-cyan-400" />
            </div>
            <div className="space-y-1">
              {subagents.slice(0, 12).map((sub) => {
                const isSubActive = sub.sessionKey === activeSessionKey;
                const handleOpenSub = onSelectSubagent ?? onSelectThread;
                return (
                  <button
                    key={sub.sessionKey}
                    type="button"
                    data-testid={`subagent-row-${sub.sessionKey}`}
                    onClick={() => {
                      handleOpenSub(sub.sessionKey);
                      if (variant === 'mobile') onClose();
                    }}
                    className={`flex w-full cursor-pointer flex-col gap-0.5 rounded-lg border px-2.5 py-1.5 text-left transition-colors ${
                      isSubActive
                        ? 'border-cyan-400/50 bg-cyan-500/18 text-cyan-100'
                        : 'border-cyan-500/15 bg-[#07111c] text-slate-300 hover:border-cyan-400/35 hover:text-cyan-100'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                            sub.status === 'running' ? 'animate-pulse bg-cyan-400' : 'bg-emerald-400'
                          }`}
                        />
                        <span className="truncate font-mono text-[0.72rem] font-medium">
                          {sub.label}
                        </span>
                      </span>
                      <span className="shrink-0 font-mono text-[0.6rem] text-slate-400">
                        {sub.messageCount}m
                      </span>
                    </div>
                    {sub.lastPreview && (
                      <div className="truncate text-[0.66rem] text-slate-500">
                        {sub.lastPreview}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Subtle Footer Count */}
      <div className="shrink-0 border-t border-[#cbd5e1]/10 px-3 py-1.5 font-mono text-[0.66rem] text-[#64748b]">
        {threads.length} {threads.length === 1 ? 'thread' : 'threads'}
        {generatingSessionKeys.size > 0 && (
          <span className="ml-2 text-[#f87171]">
            · {generatingSessionKeys.size} active
          </span>
        )}
      </div>
    </div>
  );

  if (variant === 'desktop') {
    return (
      <aside
        data-testid="thread-sidebar-desktop"
        aria-label="Conversation threads"
        className="hidden h-full w-[264px] shrink-0 border-r border-cyan-500/20 bg-[#040910] lg:flex lg:flex-col"
      >
        {panelContent}
      </aside>
    );
  }

  return (
    <div
      data-testid="thread-drawer-mobile"
      className="fixed inset-0 z-50 flex lg:hidden"
      role="dialog"
      aria-modal="true"
      aria-label="Conversation threads"
    >
      <div
        className="fixed inset-0 bg-black/65 backdrop-blur-xs transition-opacity"
        onClick={onClose}
      />
      <div className="relative z-10 flex h-full w-[min(84vw,300px)] flex-col border-r border-cyan-500/25 bg-[#040910] shadow-[12px_0_40px_rgba(0,0,0,0.75)]">
        {panelContent}
      </div>
    </div>
  );
}
