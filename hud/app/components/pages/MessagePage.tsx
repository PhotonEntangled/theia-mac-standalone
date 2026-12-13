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
import { useAssistant } from '../../lib/useAssistant';
import { useEffect, useMemo, useRef, useState } from 'react';
import { PageHeader } from '../PageHeader';
import { Composer, Thread, useMessages } from '../message/Thread';
import { sfx } from '../../lib/sfx';
import { subscribeAgentActivity } from '../../lib/agentActivity';
import { ServerThreadView, type ServerThreadSummary } from './ServerThreadView';
import {
  conversationList, createConversation, deleteConversation, getConversation, isBusy, isListLoaded,
  loadConversation, loadList, OPEN_CONVERSATION_EVENT, OPEN_KEY, pinConversation, renameConversation, send, stop,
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
  const assistant = useAssistant();
  useMessages();
  const [openId, setOpenId] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [railOpen, setRailOpen] = useState(true);
  const [serverThreads, setServerThreads] = useState<ServerThreadSummary[]>([]);
  const [subagents, setSubagents] = useState<Array<{ sessionKey: string; label: string; status: string; messageCount: number }>>([]);
  const [activeServerThread, setActiveServerThread] = useState<ServerThreadSummary | null>(null);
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

  const sendText = (text: string) => {
    let c = conversation;
    if (!c) {
      c = createConversation();
      setOpenId(c.id);
    }
    send(c.id, text);
  };

  const empty = !conversation || conversation.items.length === 0;
  // Room on the right for the core, which sits in the corner on every page:
  // only needed once the window is too narrow for the column to clear it.
  const gutter = `clamp(24px, calc((1200px - (100vw - ${railOpen ? 292 : 0}px)) * 1000), 196px)`;

  return (
    <motion.div
      className="jv-page fixed inset-0 z-[50] flex flex-col"
      initial={{ opacity: 0, scale: 1.02, filter: 'blur(14px)' }}
      animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
      exit={{ opacity: 0, scale: 0.98, filter: 'blur(14px)' }}
      transition={{ duration: 0.45, ease: [0.4, 0, 0.2, 1] }}
    >
      <PageHeader
        title="Message"
        subtitle={conversation && conversation.items.length ? conversation.title : `Type to ${assistant.name} instead of talking`}
        onNavigateHome={onNavigateHome}
        right={
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="jv-btn sm"
              onClick={() => {
                sfx('select', 0.4);
                window.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { page: 'cockpit' } }));
              }}
            >
              Cockpit
            </button>
            <button type="button" className="jv-btn sm" onClick={() => { sfx('click', 0.4); setRailOpen((v) => !v); }} aria-pressed={railOpen}>
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden><path d="M4 6h16M4 12h10M4 18h16" /></svg>
              Conversations
            </button>
          </div>
        }
      />

      <div className="flex min-h-0 flex-1">
        {/* ── Conversations ─────────────────────────────────────────── */}
        <AnimatePresence initial={false}>
          {railOpen && (
            <motion.aside
              key="rail"
              initial={{ width: 0, opacity: 0 }}
              animate={{ width: 292, opacity: 1 }}
              exit={{ width: 0, opacity: 0 }}
              transition={{ duration: 0.28, ease: [0.4, 0, 0.2, 1] }}
              className="relative shrink-0 overflow-hidden"
              style={{ background: 'linear-gradient(180deg, rgba(4,12,24,0.6), rgba(4,12,24,0.3))', boxShadow: 'inset -1px 0 0 rgba(var(--accent-rgb),0.16)' }}
            >
              <div className="flex h-full w-[292px] flex-col">
                <div className="space-y-2.5 px-4 pb-3 pt-4">
                  <button type="button" className="jv-btn primary w-full" onClick={startNew}>
                    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden><path d="M12 5v14M5 12h14" /></svg>
                    New message
                  </button>
                  {list.length > 6 && (
                    <input
                      className="jv-input" style={{ height: 34, fontSize: 13 }}
                      placeholder="Search conversations" aria-label="Search conversations"
                      value={filter} onChange={(e) => setFilter(e.target.value)}
                    />
                  )}
                </div>
                <div className="jv-scroll min-h-0 flex-1 overflow-y-auto pb-24">
                  {serverThreads.length > 0 && (
                    <div className="mb-3 border-b border-white/10 pb-2">
                      <div className="jv-readout flex items-center justify-between px-4 pb-1 pt-2" style={{ fontSize: 9.5 }}>
                        <span>Mobile / Server Sync ({serverThreads.length})</span>
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                      </div>
                      {serverThreads.slice(0, 8).map((t) => {
                        const isSelected = activeServerThread?.sessionKey
                          ? activeServerThread.sessionKey === (t.sessionKey || 'agent:main:main')
                          : activeServerThread?.id === t.id;
                        return (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() => {
                              sfx('select', 0.4);
                              setActiveServerThread(t);
                            }}
                            className="relative flex w-full cursor-pointer items-center justify-between gap-2 px-4 py-1.5 text-left text-[12.5px] transition hover:bg-white/5 hover:text-white"
                            style={{
                              color: isSelected ? 'var(--jv-ink)' : 'rgba(255,255,255,0.75)',
                              background: isSelected ? 'linear-gradient(90deg, rgba(var(--accent-rgb),0.2), transparent 85%)' : undefined,
                            }}
                          >
                            {isSelected && (
                              <span
                                className="absolute bottom-1 left-0 top-1 w-[2px]"
                                style={{ background: 'rgb(var(--accent-rgb))', boxShadow: '0 0 10px rgb(var(--accent-rgb))' }}
                              />
                            )}
                            <span className="truncate">{t.title || t.id}</span>
                            <span className="shrink-0 font-mono text-[10px] text-cyan-300/80">Live</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {subagents.length > 0 && (
                    <div className="mb-3 border-b border-white/10 pb-2">
                      <div className="jv-readout flex items-center justify-between px-4 pb-1 pt-2" style={{ fontSize: 9.5 }}>
                        <span>Subagent Threads ({subagents.length})</span>
                        <span className="h-1.5 w-1.5 rounded-full bg-cyan-400" />
                      </div>
                      {subagents.slice(0, 10).map((sub) => {
                        const isSelected = activeServerThread?.sessionKey === sub.sessionKey;
                        return (
                          <button
                            key={sub.sessionKey}
                            type="button"
                            onClick={() => {
                              sfx('select', 0.4);
                              setActiveServerThread({
                                id: sub.sessionKey,
                                title: sub.label,
                                sessionKey: sub.sessionKey,
                                isSubagent: true,
                                status: sub.status,
                              });
                            }}
                            className="relative flex w-full cursor-pointer items-center justify-between gap-2 px-4 py-1.5 text-left text-[12px] transition hover:bg-white/5 hover:text-white"
                            style={{
                              color: isSelected ? 'var(--jv-ink)' : 'rgba(255,255,255,0.72)',
                              background: isSelected ? 'linear-gradient(90deg, rgba(var(--accent-rgb),0.2), transparent 85%)' : undefined,
                            }}
                          >
                            {isSelected && (
                              <span
                                className="absolute bottom-1 left-0 top-1 w-[2px]"
                                style={{ background: 'rgb(var(--accent-rgb))', boxShadow: '0 0 10px rgb(var(--accent-rgb))' }}
                              />
                            )}
                            <span className="flex min-w-0 items-center gap-1.5">
                              <span
                                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                  sub.status === 'running' ? 'animate-pulse bg-cyan-400' : 'bg-emerald-400'
                                }`}
                              />
                              <span className="truncate font-mono text-[11.5px]">{sub.label}</span>
                            </span>
                            <span className="shrink-0 font-mono text-[10px] text-cyan-300/75">
                              {sub.messageCount}m
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {groups.map(([name, rows]) => (
                    <div key={name} className="mb-3">
                      <div className="jv-readout px-4 pb-1 pt-2" style={{ fontSize: 9.5 }}>{name}</div>
                      <AnimatePresence initial={false}>
                        {rows.map((s) => (
                          <ListRow key={s.id} s={s} active={s.id === openId} working={isBusy(s.id)} onOpen={() => openConversation(s.id)} />
                        ))}
                      </AnimatePresence>
                    </div>
                  ))}
                  {isListLoaded() && list.length === 0 && (
                    <p className="px-4 pt-3 text-[12.5px] leading-snug" style={{ color: 'var(--jv-faint)' }}>
                      Conversations you have with {assistant.name} here are kept in this list, each named for what it was about.
                    </p>
                  )}
                  {isListLoaded() && list.length > 0 && groups.length === 0 && (
                    <p className="px-4 pt-3 text-[12.5px]" style={{ color: 'var(--jv-faint)' }}>Nothing matches “{filter.trim()}”.</p>
                  )}
                </div>
              </div>
            </motion.aside>
          )}
        </AnimatePresence>

        {/* ── The conversation ──────────────────────────────────────── */}
        <section className="relative flex min-w-0 flex-1 flex-col">
          {activeServerThread ? (
            <ServerThreadView thread={activeServerThread} gutter={gutter} />
          ) : (
            <>
              {empty ? (
                <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 pb-10">
                  <motion.div initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, delay: 0.1 }} className="w-full max-w-[640px] text-center">
                    <h2 className="jv-title text-[26px] font-semibold tracking-[0.04em]" style={{ color: 'var(--jv-ink)', textShadow: '0 0 22px rgba(var(--accent-rgb),0.5)' }}>
                      What do you need?
                    </h2>
                    <p className="mx-auto mt-2 max-w-[460px] text-[14px] leading-relaxed" style={{ color: 'var(--jv-faint)' }}>
                      Type it. {assistant.name} can do everything here that {assistant.persona.they} does by voice, and you will see each step as {assistant.persona.they} takes it.
                    </p>
                    <div className="mt-7 flex flex-wrap justify-center gap-2.5">
                      {STARTERS.map((s, n) => (
                        <motion.button
                          key={s} type="button" className="jv-btn quiet" style={{ height: 'auto', padding: '9px 14px', whiteSpace: 'normal', boxShadow: 'inset 0 0 0 1px rgba(var(--accent-rgb),0.22)' }}
                          initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.2 + n * 0.06 }}
                          onClick={() => sendText(s)}
                        >
                          {s}
                        </motion.button>
                      ))}
                    </div>
                  </motion.div>
                </div>
              ) : (
                <Thread conversation={conversation} busy={busy} gutter={gutter} />
              )}

              <div className="shrink-0 pb-5 pl-6" style={{ paddingRight: gutter }}>
                <div className="mx-auto w-full max-w-[820px]">
                  <Composer busy={busy} onSend={sendText} onStop={() => { if (openId) stop(openId); }} key={openId ?? 'new'} />
                  <p className="jv-readout mt-2 text-center" style={{ fontSize: 9, letterSpacing: '0.16em' }}>
                    Enter to send · Shift + Enter for a new line
                  </p>
                </div>
              </div>
            </>
          )}
        </section>
      </div>
    </motion.div>
  );
}
