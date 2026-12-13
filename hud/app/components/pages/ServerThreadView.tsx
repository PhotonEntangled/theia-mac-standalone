'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { subscribeAgentActivity } from '../../lib/agentActivity';
import { sfx } from '../../lib/sfx';

export interface ServerThreadSummary {
  id: string;
  title: string;
  sessionKey?: string;
  updatedAt?: string;
  isSubagent?: boolean;
  status?: string;
}

interface PlanStepItem {
  title: string;
  status: 'pending' | 'in_progress' | 'done' | 'failed' | 'skipped';
}

interface ServerChatMessage {
  id: string;
  role: string;
  text: string;
  timestamp: number;
  model?: string;
  tierBadge?: string;
  cost?: number;
  latencyMs?: number;
  toolsCalled?: string[];
}

interface ContextGauge {
  utilizationPct?: number;
  stage?: string;
  estimatedTokens?: number;
  maxContextTokens?: number;
}

type TalkMode = 'auto' | 'talk' | 'deep';

export function ServerThreadView({
  thread,
  gutter,
}: {
  thread: ServerThreadSummary;
  gutter: string;
}) {
  const sessionKey = thread.sessionKey || 'agent:main:main';
  const isSubagent = Boolean(thread.isSubagent) || sessionKey.includes(':subagent:');
  const [messages, setMessages] = useState<ServerChatMessage[]>([]);
  const [planSteps, setPlanSteps] = useState<PlanStepItem[]>([]);
  const [checklistCollapsed, setChecklistCollapsed] = useState(false);
  const [gauge, setGauge] = useState<ContextGauge | null>(null);
  const [mode, setMode] = useState<TalkMode>('auto');
  const [draft, setDraft] = useState('');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const loadHistory = useCallback(async () => {
    try {
      const res = await fetch(`/api/aletheia/talk?sessionKey=${encodeURIComponent(sessionKey)}`, {
        cache: 'no-store',
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        messages?: ServerChatMessage[];
        contextGauge?: ContextGauge;
        planSteps?: { steps?: PlanStepItem[] } | null;
      } | null;
      if (data?.ok && Array.isArray(data.messages)) {
        setMessages(data.messages);
        if (data.contextGauge) setGauge(data.contextGauge);
        if (data.planSteps && Array.isArray(data.planSteps.steps)) {
          setPlanSteps(data.planSteps.steps);
        } else {
          setPlanSteps([]);
        }
      }
    } catch {
      // Keep last known messages if temporarily offline
    } finally {
      setLoading(false);
    }
  }, [sessionKey]);

  useEffect(() => {
    setLoading(true);
    void loadHistory();
    const unsub = subscribeAgentActivity((ev) => {
      if (ev.kind === 'thread-update') void loadHistory();
    });
    return () => unsub();
  }, [loadHistory]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, sending]);

  const handleSend = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    sfx('click', 0.45);
    setDraft('');
    setSending(true);
    setNotice(null);

    const optimistic: ServerChatMessage = {
      id: `local-${Date.now()}`,
      role: 'user',
      text,
      timestamp: Date.now(),
    };
    setMessages((prev) => [...prev, optimistic]);

    try {
      const res = await fetch('/api/aletheia/talk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'talk', message: text, mode, sessionKey }),
      });
      const data = (await res.json().catch(() => null)) as {
        reply?: string;
        model?: string;
        tierBadge?: string;
        cost?: number;
        latencyMs?: number;
        toolsCalled?: string[];
        error?: string;
      } | null;
      if (!res.ok || data?.error) {
        setNotice(data?.error || `Server returned ${res.status}`);
      } else {
        await loadHistory();
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed to reach THEIA server');
    } finally {
      setSending(false);
    }
  };

  const handleCompact = async () => {
    sfx('select', 0.4);
    setNotice('Compacting context...');
    try {
      const res = await fetch('/api/aletheia/talk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'compact', sessionKey }),
      });
      setNotice(res.ok ? 'Context compacted.' : 'Compaction failed.');
      await loadHistory();
    } catch {
      setNotice('Compaction failed.');
    }
  };

  const handleSaveMemory = async () => {
    sfx('select', 0.4);
    const lastText = messages.slice(-4).map((m) => `${m.role}: ${m.text}`).join('\n');
    setNotice('Distilling to Obsidian memory...');
    try {
      const res = await fetch('/api/aletheia/talk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'distill', sessionKey, title: thread.title, text: lastText }),
      });
      setNotice(res.ok ? 'Saved to Obsidian memory.' : 'Memory save failed.');
    } catch {
      setNotice('Memory save failed.');
    }
  };

  const pct = Math.min(100, Math.max(0, Math.round(gauge?.utilizationPct ?? 0)));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Slim Jarvis-styled THEIA Harness Power Bar */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-6 py-2.5"
        style={{ borderColor: 'rgba(var(--accent-rgb), 0.16)', background: 'rgba(var(--accent-rgb), 0.03)' }}
      >
        <div className="flex items-center gap-2">
          <span
            className="h-2 w-2 rounded-full"
            style={{ background: '#34d399', boxShadow: '0 0 8px rgba(52,211,153,0.75)' }}
          />
          <span className="font-mono text-[11px] uppercase tracking-[0.16em]" style={{ color: 'var(--jv-ink)' }}>
            {thread.title}
          </span>
          {isSubagent && (
            <span
              className="rounded border px-1.5 py-0.5 font-mono text-[9.5px] uppercase tracking-wider"
              style={{ borderColor: 'rgba(var(--accent-rgb), 0.35)', background: 'rgba(var(--accent-rgb), 0.14)', color: 'rgb(var(--accent-rgb))' }}
            >
              Subagent Thread
            </span>
          )}
          <span className="font-mono text-[10px] uppercase tracking-wider" style={{ color: 'var(--jv-ghost)' }}>
            Synced Mobile ↔ Desktop
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Mode Pill: Auto (JEV) | Talk | Deep */}
          <div
            className="inline-flex rounded-md border p-0.5"
            style={{ borderColor: 'rgba(var(--accent-rgb), 0.22)', background: 'rgba(0,0,0,0.45)' }}
          >
            {(
              [
                { id: 'auto', label: 'Auto (JEV)' },
                { id: 'talk', label: 'Talk' },
                { id: 'deep', label: 'Deep' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => { sfx('select', 0.35); setMode(opt.id); }}
                className="cursor-pointer rounded px-2 py-0.5 font-mono text-[10.5px] transition-colors"
                style={
                  mode === opt.id
                    ? { background: 'rgba(var(--accent-rgb), 0.25)', color: 'var(--jv-ink)' }
                    : { color: 'var(--jv-ghost)' }
                }
              >
                {opt.label}
              </button>
            ))}
          </div>

          <span
            className="rounded border px-2 py-0.5 font-mono text-[10.5px]"
            style={{ borderColor: 'rgba(var(--accent-rgb), 0.2)', color: 'var(--jv-mist)' }}
            title="Live context window utilization"
          >
            {pct}% · {gauge?.stage || 'normal'}
          </span>

          <button type="button" className="jv-btn sm" onClick={() => void handleCompact()}>
            Compact
          </button>
          <button type="button" className="jv-btn sm" onClick={() => void handleSaveMemory()}>
            Save Memory
          </button>
        </div>
      </div>

      {/* Messages Stream */}
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5" style={{ paddingRight: gutter }}>
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
          {loading ? (
            <div className="py-12 text-center font-mono text-xs" style={{ color: 'var(--jv-ghost)' }}>
              Loading synced thread from aletheia-server...
            </div>
          ) : messages.length === 0 ? (
            <div className="py-16 text-center font-mono text-xs" style={{ color: 'var(--jv-ghost)' }}>
              No messages in this thread yet. Send a message below to sync across Desktop &amp; Mobile.
            </div>
          ) : (
            messages.map((m) => {
              const isUser = m.role === 'user';
              return (
                <div key={m.id} className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}>
                  <div
                    className="max-w-[85%] rounded-xl border px-4 py-3 text-[13.5px] leading-relaxed whitespace-pre-wrap break-words"
                    style={
                      isUser
                        ? {
                            borderColor: 'rgba(var(--accent-rgb), 0.4)',
                            background: 'rgba(var(--accent-rgb), 0.1)',
                            color: 'var(--jv-ink)',
                          }
                        : {
                            borderColor: 'rgba(var(--accent-rgb), 0.16)',
                            background: 'rgba(6, 14, 22, 0.82)',
                            color: 'var(--jv-mist)',
                          }
                    }
                  >
                    {m.text}
                  </div>
                  {!isUser && (m.tierBadge || m.model || typeof m.cost === 'number' || (m.toolsCalled && m.toolsCalled.length > 0)) && (
                    <div className="mt-1 flex flex-wrap items-center gap-2 px-1 font-mono text-[10.5px]" style={{ color: 'var(--jv-ghost)' }}>
                      {m.tierBadge && <span>{m.tierBadge}</span>}
                      {m.toolsCalled && m.toolsCalled.length > 0 && (
                        <span style={{ color: 'rgb(var(--accent-rgb))' }}>
                          {m.toolsCalled.join(', ')}
                        </span>
                      )}
                      {typeof m.cost === 'number' && m.cost > 0 && <span>${m.cost.toFixed(4)}</span>}
                      {typeof m.latencyMs === 'number' && m.latencyMs > 0 && (
                        <span>{(m.latencyMs / 1000).toFixed(1)}s</span>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
          {sending && (
            <div className="font-mono text-xs animate-pulse" style={{ color: 'rgb(var(--accent-rgb))' }}>
              THEIA is thinking ({mode.toUpperCase()})...
            </div>
          )}
          <div ref={bottomRef} />
        </div>
      </div>

      {/* Antigravity-Style Inline Live Checklist + Bidirectional Composer */}
      <div className="px-6 pb-5 pt-2" style={{ paddingRight: gutter }}>
        <div className="mx-auto w-full max-w-4xl">
          {planSteps.length > 0 && (
            <div
              className="mb-2.5 rounded-xl border px-3.5 py-2.5"
              style={{
                borderColor: 'rgba(var(--accent-rgb), 0.3)',
                background: 'rgba(6, 16, 26, 0.92)',
                boxShadow: '0 0 18px rgba(var(--accent-rgb), 0.08)',
              }}
            >
              <button
                type="button"
                onClick={() => setChecklistCollapsed((c) => !c)}
                className="flex w-full cursor-pointer items-center justify-between gap-2 text-left font-mono text-[11px]"
                style={{ color: 'var(--jv-ink)' }}
              >
                <span className="truncate">
                  {planSteps.find((s) => s.status === 'in_progress')?.title ||
                    `Task Checklist (${planSteps.filter((s) => s.status === 'done').length}/${planSteps.length})`}
                </span>
                <span className="shrink-0" style={{ color: 'rgb(var(--accent-rgb))' }}>
                  {planSteps.filter((s) => s.status === 'done').length}/{planSteps.length}{' '}
                  {checklistCollapsed ? '▲' : '▼'}
                </span>
              </button>
              {!checklistCollapsed && (
                <ul className="mt-2 space-y-1.5 border-t pt-2" style={{ borderColor: 'rgba(var(--accent-rgb), 0.16)' }}>
                  {planSteps.map((st, idx) => (
                    <li key={`${idx}-${st.title}`} className="flex items-center gap-2 text-[12.5px]">
                      <span
                        className="font-mono text-[11px]"
                        style={{
                          color:
                            st.status === 'done'
                              ? '#34d399'
                              : st.status === 'in_progress'
                                ? 'rgb(var(--accent-rgb))'
                                : st.status === 'failed'
                                  ? '#ef4444'
                                  : 'var(--jv-faint)',
                        }}
                      >
                        {st.status === 'done'
                          ? '✓'
                          : st.status === 'in_progress'
                            ? '◈'
                            : st.status === 'failed'
                              ? '✕'
                              : st.status === 'skipped'
                                ? '—'
                                : '○'}
                      </span>
                      <span
                        style={{
                          color:
                            st.status === 'in_progress'
                              ? 'var(--jv-ink)'
                              : st.status === 'done'
                                ? 'var(--jv-faint)'
                                : st.status === 'failed'
                                  ? '#fca5a5'
                                  : 'var(--jv-mist)',
                          textDecoration: st.status === 'skipped' ? 'line-through' : undefined,
                        }}
                      >
                        {st.title}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {notice && (
            <div className="mb-2 font-mono text-[11px]" style={{ color: 'rgb(var(--accent-rgb))' }}>
              {notice}
            </div>
          )}
          <div
            className="flex items-end gap-2 rounded-lg border px-3 py-2"
            style={{
              borderColor: 'rgba(var(--accent-rgb), 0.35)',
              background: 'rgba(4, 10, 16, 0.9)',
              boxShadow: '0 0 18px rgba(var(--accent-rgb), 0.08)',
            }}
          >
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              rows={1}
              placeholder={`Message THEIA (${thread.title}) — synced with Mobile...`}
              className="max-h-36 flex-1 resize-none bg-transparent py-1 text-[13.5px] outline-none"
              style={{ color: 'var(--jv-ink)' }}
            />
            <button
              type="button"
              disabled={sending || !draft.trim()}
              onClick={() => void handleSend()}
              className="jv-btn primary sm shrink-0"
            >
              {sending ? 'Sending...' : 'Send'}
            </button>
          </div>
          <div className="mt-1.5 text-center font-mono text-[10px] tracking-[0.16em] uppercase" style={{ color: 'var(--jv-faint)' }}>
            Enter to send · Shift + Enter for new line · Live Mobile Sync
          </div>
        </div>
      </div>
    </div>
  );
}
