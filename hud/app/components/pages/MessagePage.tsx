'use client';

/**
 * Message: type to Jarvis instead of talking.
 *
 * No microphone and no voice here. The words go to the same Jarvis, who can do
 * everything he does by voice; each thing he does shows up in the conversation
 * as a live step, and coding sessions run inside it. Conversations are kept
 * down the left, named by a short summary once they get going.
 */

import { AnimatePresence, motion } from 'framer-motion';
import { Group, Panel, Separator } from 'react-resizable-panels';
import { useAssistant } from '../../lib/useAssistant';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Composer, Thread, useMessages } from '../message/Thread';
import { sfx } from '../../lib/sfx';
import { subscribeAgentActivity } from '../../lib/agentActivity';
import { ServerThreadView, type ServerThreadSummary } from './ServerThreadView';
import { WorkbenchProvider, useWorkbench } from '../workbench/WorkbenchContext';
import { WorkbenchRightPane } from '../workbench/WorkbenchRightPane';
import {
  conversationList, createConversation, deleteConversation, getConversation, isBusy, isListLoaded,
  loadConversation, loadList, OPEN_CONVERSATION_EVENT, OPEN_KEY, pinConversation, renameConversation, rollbackConversation, send, stop,
  type ConversationSummary,
} from '../../lib/message/store';

const STARTERS = [
  'What is on my calendar today?',
  'How are my printers doing?',
  'Find and fix a bug in one of my projects',
  'Research a part for me and put what you find on the home screen',
];

function groupOf(s: ConversationSummary, now: number): string {
  if (s.pinned) return 'Pinned';
  const day = (t: number) => new Date(t).setHours(0, 0, 0, 0);
  const days = Math.round((day(now) - day(s.updatedAt)) / 86_400_000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return 'This week';
  if (days < 31) return 'This month';
  return 'Earlier';
}
const GROUP_ORDER = ['Pinned', 'Today', 'Yesterday', 'This week', 'This month', 'Earlier'];

function ListRow({ s, active, working, onOpen }: { s: ConversationSummary; active: boolean; working: boolean; onOpen: () => void }) {
  const [mode, setMode] = useState<'idle' | 'rename' | 'delete'>('idle');
  const [draft, setDraft] = useState(s.title);

  // "Delete?" quietly goes back to normal if it is not confirmed.
  useEffect(() => {
    if (mode !== 'delete') return;
    const t = window.setTimeout(() => setMode('idle'), 3500);
    return () => window.clearTimeout(t);
  }, [mode]);

  const icon = (d: React.ReactNode, label: string, onClick: () => void, on = false) => (
    <button
      type="button" title={label} aria-label={label}
      onClick={(e) => { e.stopPropagation(); sfx('select', 0.35); onClick(); }}
      className="grid h-7 w-7 place-items-center transition-colors hover:text-[var(--jv-ink)]"
      style={{ color: on ? 'rgb(var(--accent-rgb))' : 'var(--jv-faint)' }}
    >
      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{d}</svg>
    </button>
  );

  return (
    <motion.div
      layout="position"
      initial={{ opacity: 0, x: -10 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: -10, height: 0 }}
      transition={{ duration: 0.2 }}
      role="button" tabIndex={0} aria-current={active}
      onClick={() => { if (mode === 'idle') onOpen(); }}
      onKeyDown={(e) => { if (e.key === 'Enter' && mode === 'idle') onOpen(); }}
      className="group relative cursor-pointer py-2 pl-4 pr-1.5 outline-none transition-colors"
      style={{ background: active ? 'linear-gradient(90deg, rgba(var(--accent-rgb),0.2), transparent 85%)' : undefined }}
    >
      {active && (
        <motion.span layoutId="message-active" className="absolute bottom-1.5 left-0 top-1.5 w-[2px]" style={{ background: 'rgb(var(--accent-rgb))', boxShadow: '0 0 10px rgb(var(--accent-rgb))' }} />
      )}
      {mode === 'rename' ? (
        <input
          autoFocus value={draft} maxLength={80}
          onChange={(e) => setDraft(e.target.value)}
          onClick={(e) => e.stopPropagation()}
          onBlur={() => { renameConversation(s.id, draft); setMode('idle'); }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            if (e.key === 'Escape') { setDraft(s.title); setMode('idle'); }
          }}
          className="jv-input" style={{ height: 30, fontSize: 13 }} aria-label="Conversation name"
        />
      ) : (
        <div className="flex items-center gap-1">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              {working && <span className="jv-dot live shrink-0" style={{ background: 'rgb(var(--accent-rgb))', color: 'rgb(var(--accent-rgb))' }} />}
              <span className="truncate text-[13.5px]" style={{ color: active ? 'var(--jv-ink)' : 'var(--jv-mist)' }}>{s.title}</span>
            </div>
            {s.preview && <div className="truncate text-[11.5px]" style={{ color: 'var(--jv-ghost)' }}>{s.preview}</div>}
          </div>
          {mode === 'delete' ? (
            <button
              type="button" className="jv-btn sm danger shrink-0"
              onClick={(e) => { e.stopPropagation(); sfx('denied', 0.5); deleteConversation(s.id); }}
            >
              Delete?
            </button>
          ) : (
            <div className="flex shrink-0 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100" style={s.pinned ? { opacity: 1 } : undefined}>
              {icon(<path d="M9 4h6l-1 6 3 3H7l3-3zM12 13v7" />, s.pinned ? 'Unpin' : 'Pin', () => pinConversation(s.id, !s.pinned), !!s.pinned)}
              <span className={s.pinned ? 'hidden group-hover:flex group-focus-within:flex' : 'flex'}>
                {icon(<path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4" />, 'Rename', () => { setDraft(s.title); setMode('rename'); })}
                {icon(<path d="M5 7h14M10 7V4.5h4V7M7 7l1 12.5h8L17 7M10.5 11v5M13.5 11v5" />, 'Delete', () => setMode('delete'))}
              </span>
            </div>
          )}
        </div>
      )}
    </motion.div>
  );
}

export function MessagePage({ onNavigateHome }: { onNavigateHome: () => void }) {
  return (
    <WorkbenchProvider>
      <MessageWorkbench onNavigateHome={onNavigateHome} />
    </WorkbenchProvider>
  );
}

function relativeAgeShort(updatedAt?: string): string {
  if (!updatedAt) return '';
  const ts = Date.parse(updatedAt);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const m = Math.floor(diffSec / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

function MessageWorkbench({ onNavigateHome }: { onNavigateHome: () => void }) {
  const assistant = useAssistant();
  const { rightPaneOpen, setRightPaneOpen, openTab, setOnOpenSubagentThread } = useWorkbench();
  useMessages();
  const [openId, setOpenId] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [railOpen, setRailOpen] = useState(true);
  const [serverThreads, setServerThreads] = useState<ServerThreadSummary[]>([]);
  const [subagents, setSubagents] = useState<Array<{ sessionKey: string; label: string; status: string; messageCount: number }>>([]);
  const [activeServerThread, setActiveServerThread] = useState<ServerThreadSummary | null>(null);
  const [restoreDraft, setRestoreDraft] = useState<{ seq: number; text: string } | null>(null);
  const restored = useRef(false);
  // "Today" and "Yesterday" are worked out from when the page opened.
  const [now] = useState(() => Date.now());

  useEffect(() => { void loadList(); }, []);

  useEffect(() => {
    let active = true;
    const loadServerThreads = async () => {
      try {
        const [thRes, subRes] = await Promise.all([
          fetch('/api/aletheia/threads', { cache: 'no-store' }),
          fetch('/api/aletheia/subagents', { cache: 'no-store' }),
        ]);
        const data = (await thRes.json().catch(() => null)) as { threads?: ServerThreadSummary[] } | null;
        const subData = (await subRes.json().catch(() => null)) as {
          subagents?: Array<{ sessionKey: string; label: string; status: string; messageCount: number }>;
        } | null;
        if (active && Array.isArray(data?.threads)) {
          setServerThreads(data.threads);
        }
        if (active && Array.isArray(subData?.subagents)) {
          setSubagents(subData.subagents);
        }
      } catch {
        // Offline fallback: keep existing list.
      }
    };
    void loadServerThreads();
    const unsub = subscribeAgentActivity((ev) => {
      if (ev.kind === 'thread-update' || ev.kind === 'server-agent') void loadServerThreads();
    });
    return () => { active = false; unsub(); };
  }, []);

  useEffect(() => {
    setOnOpenSubagentThread((subKey: string) => {
      const found = subagents.find((s) => s.sessionKey === subKey);
      setActiveServerThread({
        id: subKey,
        title: found?.label || subKey,
        sessionKey: subKey,
        isSubagent: true,
        status: found?.status,
      });
    });
    return () => setOnOpenSubagentThread(undefined);
  }, [setOnOpenSubagentThread, subagents]);

  // Default to Main server thread on initial mount if none selected
  useEffect(() => {
    if (!activeServerThread && !openId && serverThreads.length > 0) {
      const main = serverThreads.find((t) => (t.sessionKey || 'agent:main:main') === 'agent:main:main') || serverThreads[0];
      if (main) setActiveServerThread(main);
    }
  }, [activeServerThread, openId, serverThreads]);

  // Come back to the conversation that was open last.
  useEffect(() => {
    if (restored.current || !isListLoaded()) return;
    restored.current = true;
    let id: string | null = null;
    try { id = sessionStorage.getItem(OPEN_KEY) || localStorage.getItem(OPEN_KEY); } catch { /* start fresh */ }
    if (id && (getConversation(id) || conversationList().some((s) => s.id === id))) {
      void loadConversation(id).then((c) => { if (c) setOpenId((current) => current ?? c.id); });
    }
  });

  // The box on the core hands a conversation over with "Open in Message".
  useEffect(() => {
    const onOpen = (e: Event) => {
      const id = (e as CustomEvent<{ id?: string }>).detail?.id;
      if (id) void loadConversation(id).then((c) => { if (c) setOpenId(c.id); });
    };
    window.addEventListener(OPEN_CONVERSATION_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_CONVERSATION_EVENT, onOpen);
  }, []);

  useEffect(() => {
    try {
      if (openId) { sessionStorage.setItem(OPEN_KEY, openId); localStorage.setItem(OPEN_KEY, openId); }
    } catch { /* not remembered */ }
  }, [openId]);

  const conversation = getConversation(openId);
  const busy = isBusy(openId);
  const list = conversationList();

  const groups = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const map = new Map<string, ConversationSummary[]>();
    for (const s of list) {
      if (q && !`${s.title} ${s.preview}`.toLowerCase().includes(q)) continue;
      const g = groupOf(s, now);
      map.set(g, [...(map.get(g) ?? []), s]);
    }
    return GROUP_ORDER.filter((g) => map.has(g)).map((g) => [g, map.get(g)!] as const);
  }, [list, filter, now]);

  const openConversation = (id: string) => {
    sfx('select', 0.4);
    setActiveServerThread(null);
    void loadConversation(id).then((c) => { if (c) setOpenId(c.id); });
  };

  const startNew = () => {
    sfx('click', 0.45);
    setActiveServerThread(null);
    setOpenId(null);
  };

  const sendText = (text: string, payload?: import('../../lib/multimodalFormat').ComposerSendPayload) => {
    let c = conversation;
    if (!c) {
      c = createConversation();
      setOpenId(c.id);
    }
    send(c.id, text, payload);
  };

  const empty = !conversation || conversation.items.length === 0;
  const runningServerThreads = serverThreads.filter((t) => t.status === 'running');
  const idleServerThreads = serverThreads.filter((t) => t.status !== 'running');

  return (
    <motion.div
      className="fixed inset-0 z-[50] flex flex-col bg-[#080b10] text-neutral-100"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.22 }}
    >
      {/* Slim Antigravity-Style Top Workbench Bar (h-10) */}
      <header className="flex h-10 shrink-0 items-center justify-between border-b border-white/[0.08] bg-[#0b0e14] px-3">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => { sfx('click', 0.35); onNavigateHome(); }}
            className="cursor-pointer rounded px-2 py-1 text-[12px] text-neutral-400 transition-colors hover:bg-white/[0.06] hover:text-white"
            title="Home"
          >
            ‹ Home
          </button>
          <button
            type="button"
            onClick={() => { sfx('click', 0.35); setRailOpen((v) => !v); }}
            aria-pressed={railOpen}
            title="Toggle conversation rail"
            className="cursor-pointer rounded px-2 py-1 text-[12px] text-neutral-400 transition-colors hover:bg-white/[0.06] hover:text-white"
          >
            ☰
          </button>
          <span className="ml-1 text-[12.5px] font-medium text-neutral-200">
            THEIA Workbench
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              sfx('select', 0.35);
              window.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { page: 'cockpit' } }));
            }}
            className="cursor-pointer rounded px-2.5 py-1 text-[11.5px] text-neutral-400 transition-colors hover:bg-white/[0.06] hover:text-white"
          >
            Cockpit
          </button>
          <button
            type="button"
            onClick={() => {
              sfx('click', 0.35);
              openTab({ kind: 'swarm', title: 'Swarm' });
            }}
            className="cursor-pointer rounded px-2.5 py-1 text-[11.5px] text-neutral-400 transition-colors hover:bg-white/[0.06] hover:text-white"
          >
            Swarm
          </button>
          <button
            type="button"
            onClick={() => setRightPaneOpen(!rightPaneOpen)}
            className={`cursor-pointer rounded px-2.5 py-1 text-[11.5px] transition-colors ${
              rightPaneOpen
                ? 'bg-white/[0.08] text-white'
                : 'text-neutral-400 hover:bg-white/[0.06] hover:text-white'
            }`}
          >
            {rightPaneOpen ? 'Pane On' : 'Open Pane'}
          </button>
        </div>
      </header>

      {/* 3-Pane Resizable Workbench (react-resizable-panels v4) */}
      <Group orientation="horizontal" className="min-h-0 flex-1">
        {railOpen && (
          <>
            <Panel defaultSize="18%" minSize="13%" maxSize="28%">
              <aside className="flex h-full flex-col border-r border-white/[0.08] bg-[#0a0d13]">
                <div className="space-y-2 p-2.5">
                  <button
                    type="button"
                    onClick={startNew}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg border border-white/[0.08] bg-white/[0.03] px-3 py-1.5 text-left text-[12.5px] font-medium text-neutral-200 transition-colors hover:bg-white/[0.07]"
                  >
                    <span>+</span>
                    <span>New Conversation</span>
                  </button>
                  {list.length > 6 && (
                    <input
                      className="w-full rounded-md border border-white/10 bg-black/40 px-2.5 py-1 text-[12px] text-neutral-200 outline-none placeholder:text-neutral-500"
                      placeholder="Filter threads..."
                      aria-label="Search conversations"
                      value={filter}
                      onChange={(e) => setFilter(e.target.value)}
                    />
                  )}
                </div>

                <div className="jv-scroll min-h-0 flex-1 space-y-3 overflow-y-auto px-2 pb-3">
                  {runningServerThreads.length > 0 && (
                    <div>
                      <div className="px-2 pb-1 text-[10.5px] font-medium text-neutral-500">
                        Running
                      </div>
                      {runningServerThreads.map((t) => {
                        const isSelected = activeServerThread?.sessionKey
                          ? activeServerThread.sessionKey === (t.sessionKey || 'agent:main:main')
                          : activeServerThread?.id === t.id;
                        return (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() => { sfx('select', 0.35); setActiveServerThread(t); }}
                            className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-[12.5px] transition-colors ${
                              isSelected ? 'bg-white/[0.09] text-white' : 'text-neutral-300 hover:bg-white/[0.04]'
                            }`}
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-emerald-400" />
                              <span className="truncate">{t.title || t.id}</span>
                            </span>
                            <span className="shrink-0 font-mono text-[10px] text-neutral-500">
                              {relativeAgeShort(t.updatedAt)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {idleServerThreads.length > 0 && (
                    <div>
                      <div className="px-2 pb-1 text-[10.5px] font-medium text-neutral-500">
                        Idle
                      </div>
                      {idleServerThreads.slice(0, 14).map((t) => {
                        const isSelected = activeServerThread?.sessionKey
                          ? activeServerThread.sessionKey === (t.sessionKey || 'agent:main:main')
                          : activeServerThread?.id === t.id;
                        return (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() => { sfx('select', 0.35); setActiveServerThread(t); }}
                            className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-[12.5px] transition-colors ${
                              isSelected ? 'bg-white/[0.09] text-white' : 'text-neutral-400 hover:bg-white/[0.04] hover:text-neutral-200'
                            }`}
                          >
                            <span className="truncate">{t.title || t.id}</span>
                            <span className="shrink-0 font-mono text-[10px] text-neutral-500">
                              {relativeAgeShort(t.updatedAt)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {groups.map(([name, rows]) => (
                    <div key={name}>
                      <div className="px-2 pb-1 text-[10.5px] font-medium text-neutral-500">{name}</div>
                      <AnimatePresence initial={false}>
                        {rows.map((s) => (
                          <ListRow key={s.id} s={s} active={!activeServerThread && s.id === openId} working={isBusy(s.id)} onOpen={() => openConversation(s.id)} />
                        ))}
                      </AnimatePresence>
                    </div>
                  ))}
                </div>

                {/* Clean Rail Footer: Subagents + Settings */}
                <div className="flex items-center justify-between border-t border-white/[0.08] px-3 py-2 text-[11.5px] text-neutral-400">
                  <button
                    type="button"
                    onClick={() => openTab({ kind: 'subagents', title: 'Subagents' })}
                    className="cursor-pointer rounded px-2 py-1 hover:bg-white/[0.05] hover:text-white"
                  >
                    Subagents ({subagents.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => window.dispatchEvent(new CustomEvent('jarvis:open-settings'))}
                    className="cursor-pointer rounded px-2 py-1 hover:bg-white/[0.05] hover:text-white"
                  >
                    Settings
                  </button>
                </div>
              </aside>
            </Panel>
            <Separator className="w-[1px] bg-white/[0.06] transition-colors hover:bg-cyan-400/50" />
          </>
        )}

        {/* Center Chat Pane */}
        <Panel defaultSize={rightPaneOpen ? '44%' : '82%'} minSize="28%">
          <section className="relative flex h-full min-w-0 flex-col bg-[#0a0d12]">
            {activeServerThread ? (
              <ServerThreadView
                thread={activeServerThread}
                onOpenThread={(next) => setActiveServerThread(next)}
              />
            ) : (
              <>
                {empty ? (
                  <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 pb-10">
                    <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25 }} className="w-full max-w-[580px] text-center">
                      <h2 className="text-[22px] font-semibold text-neutral-100">
                        What do you need?
                      </h2>
                      <p className="mx-auto mt-2 max-w-[440px] text-[13.5px] leading-relaxed text-neutral-400">
                        Type anything. {assistant.name} streams live thoughts, tools, and files here.
                      </p>
                      <div className="mt-6 flex flex-wrap justify-center gap-2">
                        {STARTERS.map((s) => (
                          <button
                            key={s}
                            type="button"
                            className="cursor-pointer rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2 text-[12.5px] text-neutral-300 transition-colors hover:bg-white/[0.07] hover:text-white"
                            onClick={() => sendText(s)}
                          >
                            {s}
                          </button>
                        ))}
                      </div>
                    </motion.div>
                  </div>
                ) : (
                  <Thread
                    conversation={conversation}
                    busy={busy}
                    gutter="24px"
                    onRollback={(itemId) => {
                      const restored = rollbackConversation(conversation.id, itemId);
                      if (restored !== null) {
                        setRestoreDraft({ seq: Date.now(), text: restored });
                      }
                    }}
                  />
                )}

                <div className="shrink-0 px-5 pb-4 pt-1">
                  <div className="mx-auto w-full max-w-3xl">
                    <Composer
                      busy={busy}
                      onSend={sendText}
                      onStop={() => { if (openId) stop(openId); }}
                      restoreDraft={restoreDraft}
                      key={openId ?? 'new'}
                    />
                  </div>
                </div>
              </>
            )}
          </section>
        </Panel>

        {rightPaneOpen && (
          <>
            <Separator className="w-[1px] bg-white/[0.06] transition-colors hover:bg-cyan-400/50" />
            <Panel defaultSize="38%" minSize="22%">
              <WorkbenchRightPane />
            </Panel>
          </>
        )}
      </Group>
    </motion.div>
  );
}
