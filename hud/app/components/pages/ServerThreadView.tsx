'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { subscribeAgentActivity } from '../../lib/agentActivity';
import { sfx } from '../../lib/sfx';
import { Markdown } from '../message/Markdown';
import {
  CompletedTraceDrawer,
  LiveAgentTurnCard,
  type ActiveTurnSnapshot,
  type PersistedExecutionTrace,
  type ToolCategory,
} from '../aletheia/LiveAgentTurnCard';
import { appendToolToTimeline } from '../../lib/aletheia/trace-timeline';
import { useWorkbench } from '../workbench/WorkbenchContext';
import { prepareFilesForChat } from '../../lib/multimodalAttachments';
import {
  buildAttachmentPromptAndImages,
  formatFileSize,
  type PreparedAttachment,
  type UserMessageAttachment,
} from '../../lib/multimodalFormat';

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

interface ServerAttachmentView {
  id?: string;
  name: string;
  mimeType?: string;
  size?: number;
  sizeBytes?: number;
  previewUrl?: string;
  imageDataUrl?: string;
}

interface ServerChatMessage {
  id: string;
  messageIndex?: number;
  role: string;
  text: string;
  attachments?: ServerAttachmentView[];
  timestamp: number;
  model?: string;
  tierBadge?: string;
  cost?: number;
  latencyMs?: number;
  toolsCalled?: string[];
  executionTrace?: PersistedExecutionTrace;
}

interface ContextGauge {
  utilizationPct?: number;
  stage?: string;
  estimatedTokens?: number;
  maxContextTokens?: number;
}

type TalkMode = 'auto' | 'talk' | 'deep';

const MODEL_OPTIONS = [
  { id: '', label: 'Model: Auto (JEV)' },
  { id: 'qwen/qwen4-max', label: 'Qwen 4 Max' },
  { id: 'z-ai/glm-5.4', label: 'GLM 5.4' },
  { id: 'xiaomi/mimo-v2.6-pro', label: 'MiMo V2.6 Pro' },
  { id: 'z-ai/glm-5.3-flash', label: 'GLM 5.3 Flash' },
  { id: 'qwen/qwen4-35b-a3b', label: 'Qwen 4 35B' },
] as const;

export function ServerThreadView({
  thread,
  gutter: _gutter,
  onOpenThread,
}: {
  thread: ServerThreadSummary;
  gutter?: string;
  onOpenThread?: (next: ServerThreadSummary) => void;
}) {
  void _gutter;
  const { openFile, openDiff, setActiveSessionKey, rightPaneOpen, setRightPaneOpen } = useWorkbench();
  const sessionKey = thread.sessionKey || 'agent:main:main';
  const isSubagent = Boolean(thread.isSubagent) || sessionKey.includes(':subagent:');
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    setActiveSessionKey(sessionKey);
  }, [sessionKey, setActiveSessionKey]);
  const [messages, setMessages] = useState<ServerChatMessage[]>([]);
  const [planSteps, setPlanSteps] = useState<PlanStepItem[]>([]);
  const [checklistCollapsed, setChecklistCollapsed] = useState(false);
  const [gauge, setGauge] = useState<ContextGauge | null>(null);
  const [mode, setMode] = useState<TalkMode>('auto');
  const [modelOverride, setModelOverride] = useState<string>('');
  const [draft, setDraft] = useState('');
  const [attachments, setAttachments] = useState<PreparedAttachment[]>([]);
  const [attaching, setAttaching] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [activeRun, setActiveRun] = useState<ActiveTurnSnapshot | null>(null);
  const [stopping, setStopping] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [turnError, setTurnError] = useState<string | null>(null);
  const [completionBanner, setCompletionBanner] = useState<{
    kind: string;
    title: string;
    body?: string;
    agent?: string;
  } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmRollbackId, setConfirmRollbackId] = useState<string | null>(null);
  const [rollingBack, setRollingBack] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const maxH = 220;
    const nextH = Math.min(Math.max(el.scrollHeight, 44), maxH);
    el.style.height = `${nextH}px`;
    el.style.overflowY = el.scrollHeight > maxH ? 'auto' : 'hidden';
  }, [draft]);

  useEffect(() => {
    if (!confirmRollbackId) return;
    const t = window.setTimeout(() => setConfirmRollbackId(null), 3500);
    return () => window.clearTimeout(t);
  }, [confirmRollbackId]);

  const loadHistory = useCallback(async () => {
    try {
      const res = await fetch(`/api/aletheia/talk?sessionKey=${encodeURIComponent(sessionKey)}`, {
        cache: 'no-store',
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        messages?: ServerChatMessage[];
        busy?: boolean;
        sessionError?: string | null;
        activeRun?: ActiveTurnSnapshot | null;
        contextGauge?: ContextGauge;
        planSteps?: { steps?: PlanStepItem[] } | null;
      } | null;
      if (data?.ok && Array.isArray(data.messages)) {
        setMessages(data.messages);
        if (data.activeRun) {
          setActiveRun(data.activeRun);
          setTurnError(null);
        } else if (!data.busy) {
          setActiveRun(null);
          setSending(false);
          if (typeof data.sessionError === 'string' && data.sessionError.trim()) {
            setTurnError(data.sessionError.trim());
          }
        }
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

  const handleRollback = useCallback(
    async (msg: ServerChatMessage) => {
      if (sending || rollingBack) return;
      if (confirmRollbackId !== msg.id) {
        sfx('select', 0.35);
        setConfirmRollbackId(msg.id);
        return;
      }
      sfx('denied', 0.45);
      setConfirmRollbackId(null);
      setRollingBack(true);
      setNotice(null);
      try {
        const res = await fetch('/api/aletheia/talk', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'rollback',
            sessionKey,
            messageId: msg.id,
            ...(typeof msg.messageIndex === 'number' ? { messageIndex: msg.messageIndex } : {}),
          }),
        });
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          removedCount?: number;
          error?: string;
        } | null;
        if (!res.ok || !data?.ok) {
          setNotice(data?.error || `Rollback failed (${res.status})`);
          return;
        }
        if (msg.role === 'user' && msg.text) {
          setDraft(msg.text);
          window.setTimeout(() => textareaRef.current?.focus(), 0);
        }
        await loadHistory();
        setNotice(`Rolled back ${data.removedCount ?? 1} message${data.removedCount === 1 ? '' : 's'}.`);
      } catch (err) {
        setNotice(err instanceof Error ? err.message : 'Rollback failed');
      } finally {
        setRollingBack(false);
      }
    },
    [confirmRollbackId, loadHistory, rollingBack, sending, sessionKey],
  );

  const handleCopyMessage = useCallback(async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopiedId(id);
    window.setTimeout(() => {
      setCopiedId((cur) => (cur === id ? null : cur));
    }, 1500);
  }, []);

  useEffect(() => {
    setLoading(true);
    void loadHistory();
    const unsub = subscribeAgentActivity((ev) => {
      if (ev.kind === 'thread-update') void loadHistory();
    });
    const onThreadUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent<Record<string, unknown>>).detail;
      if (!detail) return;
      const kind = String(detail.kind ?? '');
      if (kind === 'pod_completed' || kind === 'swarm_completed') {
        const targetSession = typeof detail.sessionKey === 'string' ? detail.sessionKey : '';
        if (!targetSession || targetSession === sessionKey || sessionKey === 'agent:main:main') {
          setCompletionBanner({
            kind,
            title: String(detail.title ?? (kind === 'swarm_completed' ? 'Swarm completed' : 'Pod completed')),
            body: typeof detail.body === 'string' ? detail.body : undefined,
            agent: typeof detail.agent === 'string' ? detail.agent : undefined,
          });
        }
      }
      void loadHistory();
    };
    window.addEventListener('aletheia:thread-updated', onThreadUpdated);

    const onStream = (ev: Event) => {
      const detail = (ev as CustomEvent<{ kind?: string; payload?: Record<string, unknown> }>).detail;
      if (!detail?.payload) return;
      const payload = detail.payload;
      if (String(payload.sessionKey || '') !== sessionKey) return;

      if (detail.kind === 'agent') {
        const stream = String(payload.stream || '');
        const runId = String(payload.runId || 'live');
        const data = (payload.data && typeof payload.data === 'object' ? payload.data : {}) as Record<string, unknown>;
        if (stream === 'lifecycle') {
          const phase = String(data.phase || '');
          if (phase === 'start') {
            setActiveRun((prev) =>
              prev && prev.runId === runId
                ? prev
                : {
                    runId,
                    sessionKey,
                    startedAt: Date.now(),
                    phase: 'thinking',
                    partialText: '',
                    thinkingPreview: '',
                    reasoningMs: 0,
                    tools: [],
                    harnessEvents: [],
                  },
            );
          } else if (phase === 'end' || phase === 'error') {
            setActiveRun(null);
            setSending(false);
            setStopping(false);
            void loadHistory();
          }
        } else if (stream === 'thinking') {
          const phase = String(data.phase || '');
          if (phase === 'delta' && typeof data.text === 'string') {
            setActiveRun((prev) => ({
              ...(prev ?? {
                runId,
                sessionKey,
                startedAt: Date.now(),
                phase: 'thinking' as const,
                partialText: '',
                thinkingPreview: '',
                reasoningMs: 0,
                tools: [],
                harnessEvents: [],
              }),
              phase: 'thinking',
              thinkingPreview: ((prev?.thinkingPreview || '') + data.text).slice(-4000),
            }));
          } else if (phase === 'done' && typeof data.reasoningMs === 'number') {
            setActiveRun((prev) => (prev ? { ...prev, reasoningMs: Math.round(data.reasoningMs as number) } : prev));
          }
        } else if (stream === 'narration') {
          const phase = String(data.phase || '');
          const text = typeof data.text === 'string' ? data.text.trim() : '';
          if (phase === 'commit' && text) {
            const narId = typeof data.id === 'string' ? data.id : `nar-${Date.now()}`;
            const round = typeof data.round === 'number' ? data.round : 0;
            const startedAt = typeof data.startedAt === 'number' ? data.startedAt : Date.now();
            setActiveRun((prev) => {
              const base: ActiveTurnSnapshot = prev ?? {
                runId,
                sessionKey,
                startedAt: Date.now(),
                phase: 'tool',
                partialText: '',
                thinkingPreview: '',
                reasoningMs: 0,
                tools: [],
                timeline: [],
                harnessEvents: [],
              };
              const timeline = [...(base.timeline || [])];
              if (!timeline.some((x) => x.kind === 'narration' && x.id === narId)) {
                timeline.push({
                  kind: 'narration',
                  id: narId,
                  round,
                  text,
                  startedAt,
                  ...(data.synthetic === true ? { synthetic: true } : {}),
                });
              }
              return { ...base, partialText: '', timeline };
            });
          }
        } else if (stream === 'tool') {
          const phase = String(data.phase || '');
          const callId = String(data.callId || '');
          const name = String(data.name || '');
          if (callId && name) {
            setActiveRun((prev) => {
              const base: ActiveTurnSnapshot = prev ?? {
                runId,
                sessionKey,
                startedAt: Date.now(),
                phase: 'tool',
                partialText: '',
                thinkingPreview: '',
                reasoningMs: 0,
                tools: [],
                timeline: [],
                harnessEvents: [],
              };
              const tools = [...base.tools];
              let timeline = [...(base.timeline || [])];
              const idx = tools.findIndex((t) => t.callId === callId);
              const category = typeof data.category === 'string' ? (data.category as ToolCategory) : undefined;
              const round = typeof data.round === 'number' ? data.round : undefined;
              if (phase === 'start') {
                const entry = {
                  callId,
                  name,
                  ...(typeof data.argsPreview === 'string' ? { argsPreview: data.argsPreview } : {}),
                  status: 'running' as const,
                  startedAt: typeof data.startedAt === 'number' ? data.startedAt : Date.now(),
                  ...(round !== undefined ? { round } : {}),
                  ...(category ? { category } : {}),
                  ...(typeof data.label === 'string' ? { label: data.label } : {}),
                  ...(typeof data.targetPath === 'string' ? { targetPath: data.targetPath } : {}),
                  ...(typeof data.lineRange === 'string' ? { lineRange: data.lineRange } : {}),
                };
                if (idx >= 0) tools[idx] = entry;
                else tools.push(entry);
                timeline = appendToolToTimeline(timeline, entry);
              } else if (phase === 'end') {
                const existing = idx >= 0 ? tools[idx] : undefined;
                const entry = {
                  callId,
                  name,
                  ...(existing?.argsPreview ? { argsPreview: existing.argsPreview } : {}),
                  status: data.ok === false ? ('error' as const) : ('ok' as const),
                  startedAt: existing?.startedAt ?? Date.now(),
                  ...(typeof data.durationMs === 'number' ? { durationMs: data.durationMs } : {}),
                  ...(typeof data.outputPreview === 'string' ? { outputPreview: data.outputPreview } : {}),
                  ...(round !== undefined ? { round } : existing?.round !== undefined ? { round: existing.round } : {}),
                  ...(category ? { category } : existing?.category ? { category: existing.category } : {}),
                  ...(typeof data.label === 'string' ? { label: data.label } : existing?.label ? { label: existing.label } : {}),
                  ...(typeof data.targetPath === 'string' ? { targetPath: data.targetPath } : existing?.targetPath ? { targetPath: existing.targetPath } : {}),
                  ...(typeof data.lineRange === 'string' ? { lineRange: data.lineRange } : existing?.lineRange ? { lineRange: existing.lineRange } : {}),
                  ...(typeof data.diffStats === 'string' ? { diffStats: data.diffStats } : {}),
                };
                if (idx >= 0) tools[idx] = entry;
                else tools.push(entry);
              }
              return { ...base, phase: 'tool', tools, timeline };
            });
          }
        }
      } else if (detail.kind === 'chat') {
        const state = String(payload.state || '');
        const runId = String(payload.runId || 'live');
        if (state === 'delta') {
          const msgObj = payload.message as { content?: Array<{ text?: string }> } | undefined;
          const partial = msgObj?.content?.[0]?.text;
          if (typeof partial === 'string') {
            setActiveRun((prev) => ({
              ...(prev ?? {
                runId,
                sessionKey,
                startedAt: Date.now(),
                phase: 'streaming' as const,
                partialText: '',
                thinkingPreview: '',
                reasoningMs: 0,
                tools: [],
                harnessEvents: [],
              }),
              phase: 'streaming',
              ...(typeof payload.tierBadge === 'string' ? { tierBadge: payload.tierBadge } : {}),
              partialText: partial,
            }));
          }
        } else if (state === 'final' || state === 'aborted' || state === 'error') {
          if (state === 'error') {
            setTurnError(typeof payload.error === 'string' && payload.error.trim() ? payload.error.trim() : 'Turn failed');
          }
          setActiveRun(null);
          setSending(false);
          setStopping(false);
          void loadHistory();
        }
      }
    };
    window.addEventListener('aletheia:stream', onStream);

    return () => {
      unsub();
      window.removeEventListener('aletheia:thread-updated', onThreadUpdated);
      window.removeEventListener('aletheia:stream', onStream);
    };
  }, [loadHistory, sessionKey]);

  useEffect(() => {
    if (!activeRun && !sending) return;
    const pollId = window.setInterval(() => {
      void loadHistory();
    }, 5000);
    return () => window.clearInterval(pollId);
  }, [activeRun, loadHistory, sending]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, sending, activeRun?.tools.length, activeRun?.partialText.length]);

  const handleAddFiles = async (files: FileList | File[] | null) => {
    if (!files || files.length === 0) return;
    setAttaching(true);
    try {
      const prepared = await prepareFilesForChat(files);
      if (prepared.length > 0) {
        setAttachments((prev) => [...prev, ...prepared].slice(0, 8));
      }
    } finally {
      setAttaching(false);
    }
  };

  const handleAbort = useCallback(async () => {
    if (stopping) return;
    setStopping(true);
    sfx('denied', 0.4);
    try {
      await fetch('/api/aletheia/talk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'abort', sessionKey }),
      });
      await loadHistory();
    } catch {
      setNotice('Failed to send stop signal.');
    } finally {
      setStopping(false);
    }
  }, [loadHistory, sessionKey, stopping]);

  const handleSend = async () => {
    const rawText = draft.trim();
    if (attaching || (!rawText && attachments.length === 0) || sending || activeRun) return;
    sfx('click', 0.45);
    const { promptText, images, summaryAttachments } =
      attachments.length > 0
        ? buildAttachmentPromptAndImages(rawText, attachments)
        : { promptText: rawText, images: [], summaryAttachments: [] as UserMessageAttachment[] };
    setDraft('');
    setAttachments([]);
    setSending(true);
    setNotice(null);
    setTurnError(null);

    const startedAt = Date.now();
    const optimistic: ServerChatMessage = {
      id: `local-${startedAt}`,
      role: 'user',
      text: promptText,
      ...(summaryAttachments.length > 0 ? { attachments: summaryAttachments } : {}),
      timestamp: startedAt,
    };
    setMessages((prev) => [...prev, optimistic]);
    setActiveRun({
      runId: `pending-${startedAt}`,
      sessionKey,
      startedAt,
      phase: 'thinking',
      partialText: '',
      thinkingPreview: '',
      reasoningMs: 0,
      tools: [],
      harnessEvents: [],
    });

    try {
      const talkAttachments = images.map((img, idx) => {
        const mimeMatch = /^data:(image\/[a-z0-9.+-]+);/i.exec(img.dataUrl);
        return {
          name: img.name || `attached-image-${idx + 1}.jpg`,
          mimeType: mimeMatch?.[1]?.toLowerCase() || 'image/jpeg',
          sizeBytes: img.dataUrl.length,
          savedPath: 'inline-data-url',
          imageDataUrl: img.dataUrl,
        };
      });
      const res = await fetch('/api/aletheia/talk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'talk',
          async: true,
          message: promptText,
          ...(talkAttachments.length > 0 ? { attachments: talkAttachments } : {}),
          ...(images.length > 0 ? { images: images.map((i) => i.dataUrl) } : {}),
          ...(modelOverride ? { model: modelOverride } : {}),
          mode,
          sessionKey,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        accepted?: boolean;
        reply?: string;
        error?: string;
      } | null;
      if (!res.ok || data?.error) {
        const errMsg = data?.error || `Server returned ${res.status}`;
        setTurnError(errMsg);
        if (!res.ok && rawText) {
          setDraft(rawText);
        }
        setActiveRun(null);
        setSending(false);
      } else if (!data?.accepted) {
        await loadHistory();
        setActiveRun(null);
        setSending(false);
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed to reach THEIA server');
      setActiveRun(null);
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

  const handleMoveToMain = async () => {
    sfx('select', 0.45);
    setNotice('Moving conversation context to Main thread...');
    try {
      const res = await fetch('/api/aletheia/talk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'handoff',
          sourceSessionKey: sessionKey,
          targetSessionKey: 'agent:main:main',
        }),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; copiedMessages?: number; error?: string } | null;
      if (!res.ok || !data?.ok) {
        setNotice(data?.error || `Handoff failed (${res.status})`);
        return;
      }
      setNotice(`Handed off ${data.copiedMessages ?? 0} messages to Main.`);
      onOpenThread?.({
        id: 'agent:main:main',
        title: 'Main',
        sessionKey: 'agent:main:main',
        isSubagent: false,
      });
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Handoff failed');
    }
  };

  const pct = Math.min(100, Math.max(0, Math.round(gauge?.utilizationPct ?? 0)));

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[#0a0d12]">
      {/* Slim Thread Bar */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-white/[0.07] px-4">
        <div className="flex min-w-0 items-center gap-2">
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" />
          <span className="truncate text-[12.5px] font-medium text-neutral-200">
            {thread.title}
          </span>
          {isSubagent && (
            <span className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-neutral-400">
              Subagent
            </span>
          )}
        </div>

        <div className="relative flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => openDiff('local')}
            className="cursor-pointer rounded px-2 py-1 text-[11px] text-neutral-400 hover:bg-white/[0.05] hover:text-neutral-200"
          >
            Review
          </button>
          <button
            type="button"
            onClick={() => setRightPaneOpen(!rightPaneOpen)}
            className="cursor-pointer rounded px-2 py-1 text-[11px] text-neutral-400 hover:bg-white/[0.05] hover:text-neutral-200"
          >
            {rightPaneOpen ? 'Hide Pane' : 'Workbench'}
          </button>
          <button
            type="button"
            onClick={() => setMenuOpen((o) => !o)}
            className="cursor-pointer rounded px-2 py-1 text-[12px] text-neutral-400 hover:bg-white/[0.05] hover:text-white"
            aria-label="Thread actions"
          >
            ⋯
          </button>
          {menuOpen && (
            <div
              className="absolute right-0 top-8 z-30 w-44 rounded-lg border border-white/12 bg-[#11151d] p-1 shadow-xl"
              onMouseLeave={() => setMenuOpen(false)}
            >
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  void handleCompact();
                }}
                className="w-full cursor-pointer rounded px-2.5 py-1.5 text-left text-[12px] text-neutral-300 hover:bg-white/[0.06]"
              >
                Compact context
              </button>
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  void handleSaveMemory();
                }}
                className="w-full cursor-pointer rounded px-2.5 py-1.5 text-left text-[12px] text-neutral-300 hover:bg-white/[0.06]"
              >
                Save memory
              </button>
              {isSubagent && (
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    void handleMoveToMain();
                  }}
                  className="w-full cursor-pointer rounded px-2.5 py-1.5 text-left text-[12px] text-cyan-300 hover:bg-white/[0.06]"
                >
                  Move to Main
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Live Pod / Swarm Completion Banner */}
      {completionBanner && (
        <div
          className="flex items-center justify-between gap-3 border-b px-6 py-2 font-mono text-[11px]"
          style={{
            borderColor: 'rgba(52, 211, 153, 0.35)',
            background: 'rgba(16, 185, 129, 0.12)',
            color: '#a7f3d0',
          }}
        >
          <div className="flex min-w-0 items-center gap-2">
            <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-400" />
            <span className="shrink-0 font-semibold uppercase tracking-wider text-emerald-300">
              {completionBanner.kind === 'swarm_completed' ? 'Swarm Done' : 'Pod Done'}
            </span>
            <span className="truncate text-[var(--jv-ink)]">{completionBanner.title}</span>
            {completionBanner.body && (
              <span className="hidden truncate text-[var(--jv-mist)] md:inline">
                — {completionBanner.body}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => setCompletionBanner(null)}
            className="shrink-0 cursor-pointer rounded px-1.5 py-0.5 text-[10.5px] text-emerald-300 hover:bg-white/10"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Messages Stream */}
      <div className="jv-scroll min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
          {loading ? (
            <div className="py-12 text-center text-[12px] text-neutral-500">
              Loading thread...
            </div>
          ) : messages.length === 0 ? (
            <div className="py-16 text-center text-[12.5px] text-neutral-500">
              No messages yet. Ask anything below.
            </div>
          ) : (
            messages.map((m) => {
              const isUser = m.role === 'user';
              return (
                <div key={m.id} className={`group flex flex-col ${isUser ? 'items-end' : 'items-start'}`}>
                  <div
                    className={`select-text cursor-text break-words text-[14px] leading-relaxed ${
                      isUser
                        ? 'max-w-[82%] rounded-2xl bg-white/[0.08] px-3.5 py-2 text-neutral-100 whitespace-pre-wrap'
                        : 'w-full text-neutral-200'
                    }`}
                    style={{ userSelect: 'text', WebkitUserSelect: 'text' }}
                  >
                    {m.attachments && m.attachments.length > 0 && (
                      <div className="mb-2 flex flex-wrap gap-2">
                        {m.attachments.map((att, idx) => {
                          const thumbSrc = att.previewUrl || att.imageDataUrl;
                          const key = att.id || `${att.name}-${idx}`;
                          return thumbSrc ? (
                            <div
                              key={key}
                              className="relative h-14 w-14 overflow-hidden rounded border border-white/15 bg-black"
                              title={att.name}
                            >
                              <img src={thumbSrc} alt={att.name} className="h-full w-full object-cover" />
                            </div>
                          ) : (
                            <span
                              key={key}
                              className="rounded border border-white/15 px-2 py-0.5 font-mono text-[10.5px] text-neutral-300"
                            >
                              {att.name} ({formatFileSize(att.size ?? att.sizeBytes ?? 0)})
                            </span>
                          );
                        })}
                      </div>
                    )}
                    {!isUser && (
                      <CompletedTraceDrawer
                        trace={m.executionTrace}
                        toolsCalled={m.toolsCalled}
                        latencyMs={m.latencyMs}
                        onOpenFile={(p, lr) => openFile(p, lr)}
                      />
                    )}
                    {isUser ? m.text : <Markdown text={m.text} onOpenFile={(p, lr) => openFile(p, lr)} />}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[10.5px] text-neutral-500 opacity-80 transition-opacity group-hover:opacity-100">
                    {!isUser && m.tierBadge && <span>{m.tierBadge}</span>}
                    {!isUser && typeof m.cost === 'number' && m.cost > 0 && <span>${m.cost.toFixed(4)}</span>}
                    {!isUser && typeof m.latencyMs === 'number' && m.latencyMs > 0 && (
                      <span>{(m.latencyMs / 1000).toFixed(1)}s</span>
                    )}
                    {m.text && (
                      <button
                        type="button"
                        onClick={() => void handleCopyMessage(m.id, m.text)}
                        className="cursor-pointer rounded px-1 py-0.5 hover:bg-white/10 hover:text-neutral-200"
                        style={{ color: copiedId === m.id ? '#34d399' : undefined }}
                      >
                        {copiedId === m.id ? 'Copied' : 'Copy'}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={sending || rollingBack}
                      onClick={() => void handleRollback(m)}
                      className="cursor-pointer rounded px-1 py-0.5 hover:bg-white/10 disabled:opacity-40"
                      style={{ color: confirmRollbackId === m.id ? '#fbbf24' : undefined }}
                      title={
                        m.role === 'user'
                          ? 'Roll back from this prompt (restores text to composer)'
                          : 'Roll back this response and later messages'
                      }
                    >
                      {confirmRollbackId === m.id ? 'Confirm?' : 'Rollback'}
                    </button>
                  </div>
                </div>
              );
            })
          )}
          {activeRun ? (
            <LiveAgentTurnCard
              run={activeRun}
              stopping={stopping}
              onAbort={() => void handleAbort()}
              onOpenFile={(p, lr) => openFile(p, lr)}
            />
          ) : sending ? (
            <div className="text-[12px] text-neutral-400 animate-pulse">
              Thinking...
            </div>
          ) : null}
          <div ref={bottomRef} />
        </div>
      </div>

      {/* Integrated Antigravity-Style Floating Step Card + Rounded Composer */}
      <div className="px-5 pb-4 pt-1">
        <div className="mx-auto w-full max-w-3xl">
          {planSteps.length > 0 && (
            <div className="mb-2 rounded-xl border border-white/10 bg-[#10141c] px-3.5 py-2">
              <button
                type="button"
                onClick={() => setChecklistCollapsed((c) => !c)}
                className="flex w-full cursor-pointer items-center justify-between gap-2 text-left text-[12px] text-neutral-200"
              >
                <span className="truncate font-medium">
                  {planSteps.find((s) => s.status === 'in_progress')?.title ||
                    `Steps (${planSteps.filter((s) => s.status === 'done').length}/${planSteps.length})`}
                </span>
                <span className="shrink-0 font-mono text-[11px] text-neutral-400">
                  {planSteps.filter((s) => s.status === 'done').length}/{planSteps.length}{' '}
                  {checklistCollapsed ? '▴' : '▾'}
                </span>
              </button>
              {!checklistCollapsed && (
                <ul className="mt-2 space-y-1 border-t border-white/[0.07] pt-2">
                  {planSteps.map((st, idx) => (
                    <li key={`${idx}-${st.title}`} className="flex items-center gap-2 text-[12px]">
                      <span
                        className="font-mono text-[11px]"
                        style={{
                          color:
                            st.status === 'done'
                              ? '#34d399'
                              : st.status === 'in_progress'
                                ? '#38bdf8'
                                : st.status === 'failed'
                                  ? '#ef4444'
                                  : '#71717a',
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
                        className={
                          st.status === 'in_progress'
                            ? 'text-neutral-100'
                            : st.status === 'done'
                              ? 'text-neutral-500'
                              : st.status === 'failed'
                                ? 'text-red-300'
                                : 'text-neutral-300'
                        }
                        style={{ textDecoration: st.status === 'skipped' ? 'line-through' : undefined }}
                      >
                        {st.title}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {turnError && (
            <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-red-400/35 bg-red-500/12 px-3 py-2 text-[12px] text-red-200">
              <span className="min-w-0 break-words">{turnError}</span>
              <button
                type="button"
                onClick={() => setTurnError(null)}
                className="shrink-0 cursor-pointer rounded px-1.5 py-0.5 text-[11px] text-red-300 hover:bg-white/10"
              >
                Dismiss
              </button>
            </div>
          )}
          {notice && (
            <div className="mb-1.5 text-[11.5px] text-cyan-300">{notice}</div>
          )}
          <div
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              if (e.dataTransfer?.files?.length) void handleAddFiles(e.dataTransfer.files);
            }}
            className={`flex flex-col gap-1.5 rounded-2xl border px-3.5 py-2.5 transition-colors ${
              dragOver ? 'border-cyan-400/70 bg-cyan-500/10' : 'border-white/12 bg-[#11151d]'
            }`}
          >
            {(attachments.length > 0 || attaching) && (
              <div className="flex flex-wrap items-center gap-2">
                {attachments.map((att) =>
                  att.previewUrl ? (
                    <div
                      key={att.id}
                      className="relative h-14 w-14 overflow-hidden rounded border"
                      style={{ borderColor: 'rgba(var(--accent-rgb),0.45)', background: '#0b0c10' }}
                      title={att.name}
                    >
                      <img src={att.previewUrl} alt={att.name} className="h-full w-full object-cover" />
                      <button
                        type="button"
                        onClick={() => setAttachments((prev) => prev.filter((a) => a.id !== att.id))}
                        className="absolute right-0.5 top-0.5 grid h-4 w-4 place-items-center rounded-full bg-black/80 text-[10px] text-rose-400"
                        aria-label={`Remove ${att.name}`}
                      >
                        ×
                      </button>
                    </div>
                  ) : (
                    <div
                      key={att.id}
                      className="inline-flex max-w-[200px] items-center gap-1.5 rounded border px-2 py-1 font-mono text-[11px]"
                      style={{ borderColor: 'rgba(var(--accent-rgb),0.35)', color: 'var(--jv-ink)' }}
                    >
                      <span className="truncate">{att.name}</span>
                      <span className="shrink-0 text-[9.5px]" style={{ color: 'var(--jv-faint)' }}>{formatFileSize(att.size)}</span>
                      <button
                        type="button"
                        onClick={() => setAttachments((prev) => prev.filter((a) => a.id !== att.id))}
                        className="text-rose-400"
                        aria-label={`Remove ${att.name}`}
                      >
                        ×
                      </button>
                    </div>
                  ),
                )}
                {attaching && (
                  <span className="font-mono text-[10.5px]" style={{ color: 'rgb(var(--accent-rgb))' }}>
                    Processing attachments...
                  </span>
                )}
              </div>
            )}
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) void handleAddFiles(e.target.files);
                e.target.value = '';
              }}
            />
            <textarea
              ref={textareaRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onPaste={(e) => {
                const items = e.clipboardData?.items;
                const pastedFiles: File[] = [];
                if (items) {
                  for (let i = 0; i < items.length; i += 1) {
                    if (items[i]?.kind === 'file') {
                      const f = items[i]!.getAsFile();
                      if (f) pastedFiles.push(f);
                    }
                  }
                }
                if (pastedFiles.length === 0 && e.clipboardData?.files?.length) {
                  pastedFiles.push(...Array.from(e.clipboardData.files));
                }
                if (pastedFiles.length > 0) void handleAddFiles(pastedFiles);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              rows={2}
              placeholder="Ask anything — attach or paste images, videos, files..."
              className="jv-scroll min-h-[42px] w-full resize-none bg-transparent text-[13.5px] leading-[1.5] text-neutral-100 outline-none placeholder:text-neutral-500"
            />
            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={attaching}
                  title="Attach images, videos, or files"
                  className="grid h-7 w-7 cursor-pointer place-items-center rounded-md text-neutral-400 transition-colors hover:bg-white/[0.06] hover:text-neutral-200 disabled:opacity-40"
                >
                  +
                </button>
                <select
                  value={modelOverride}
                  onChange={(e) => { sfx('select', 0.35); setModelOverride(e.target.value); }}
                  aria-label="Select model"
                  className="cursor-pointer rounded-md bg-transparent px-2 py-1 text-[11.5px] text-neutral-300 outline-none hover:bg-white/[0.05]"
                >
                  {MODEL_OPTIONS.map((opt) => (
                    <option key={opt.id || 'auto'} value={opt.id} className="bg-[#0e121a] text-neutral-200">
                      {opt.label}
                    </option>
                  ))}
                </select>
                <select
                  value={mode}
                  onChange={(e) => { sfx('select', 0.35); setMode(e.target.value as TalkMode); }}
                  aria-label="Select mode"
                  className="cursor-pointer rounded-md bg-transparent px-2 py-1 text-[11.5px] text-neutral-300 outline-none hover:bg-white/[0.05]"
                >
                  <option value="auto" className="bg-[#0e121a]">Auto (JEV)</option>
                  <option value="talk" className="bg-[#0e121a]">Talk</option>
                  <option value="deep" className="bg-[#0e121a]">Deep</option>
                </select>
                <span className="px-1.5 font-mono text-[10.5px] text-neutral-500">
                  {pct}%
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                {activeRun ? (
                  <button
                    type="button"
                    disabled={stopping}
                    onClick={() => void handleAbort()}
                    className="grid h-7 w-7 cursor-pointer place-items-center rounded-full bg-red-500/80 text-white hover:bg-red-500 disabled:opacity-50"
                    title="Stop current run"
                  >
                    ■
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={sending || attaching || (!draft.trim() && attachments.length === 0)}
                    onClick={() => void handleSend()}
                    className="grid h-7 w-7 cursor-pointer place-items-center rounded-full bg-blue-600 text-[13px] font-bold text-white transition-colors hover:bg-blue-500 disabled:opacity-35"
                    title="Send message"
                  >
                    →
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
