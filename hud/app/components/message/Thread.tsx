'use client';

/**
 * One typed conversation: what the user wrote, what Jarvis wrote back, and
 * between them every action he took, as it happens. Used at full size on the
 * Message page and small in the box that opens from the core.
 */

import { AnimatePresence, motion } from 'framer-motion';
import { useAssistant } from '../../lib/useAssistant';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { coreCenter, corePulse, fxBurst, fxFlow } from '../../lib/fx';
import { sfx } from '../../lib/sfx';
import { plainError } from '../../lib/plainError';
import { revision, serverRevision, subscribe, type ActionItem, type Conversation, type MessageItem } from '../../lib/message/store';
import { TOOL_ICONS } from '../fx/ToolActivity';
import { CodingWidget } from '../HUD/widgets/CodingWidget';
import { PAGE_ITEMS } from '../RadialNav';
import { Markdown } from './Markdown';
import { expandSlashCommand, matchSlashCommands } from '../../lib/slashCommands';
import { prepareFilesForChat } from '../../lib/multimodalAttachments';
import {
  buildAttachmentPromptAndImages,
  formatFileSize,
  type ComposerSendPayload,
  type PreparedAttachment,
} from '../../lib/multimodalFormat';

/** Re-renders the caller whenever any conversation changes. */
export function useMessages(): number {
  return useSyncExternalStore(subscribe, revision, serverRevision);
}

const ACCENT = 'rgb(var(--accent-rgb))';

function took(ms?: number): string {
  if (ms == null) return '';
  if (ms < 950) return `${Math.max(1, Math.round(ms / 10) / 100)}s`.replace(/^0\./, '0.');
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

// ── A step Jarvis took ──────────────────────────────────────────────────────

function ActionStep({ item, compact, joined }: { item: ActionItem; compact: boolean; joined: boolean }) {
  const iconRef = useRef<HTMLSpanElement>(null);
  const running = item.state === 'running';

  // The same trickle of particles into the core that the tags beside it have.
  useEffect(() => {
    if (!running) return;
    corePulse(0.7);
    return fxFlow(
      () => {
        const b = iconRef.current?.getBoundingClientRect();
        if (!b || b.bottom < 0 || b.top > window.innerHeight) return null;
        return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
      },
      () => coreCenter(),
    );
  }, [running]);

  // A small burst when it lands. Not on steps that were already done when the page opened.
  const wasRunning = useRef(running);
  useEffect(() => {
    if (wasRunning.current && item.state === 'ok') {
      const b = iconRef.current?.getBoundingClientRect();
      if (b) fxBurst({ x: b.left + b.width / 2, y: b.top + b.height / 2 }, 10, 0.7);
    }
    wasRunning.current = running;
  }, [item.state, running]);

  const tone = item.state === 'failed' ? 'var(--jv-bad)' : item.state === 'ok' ? 'var(--jv-ok)' : ACCENT;
  const pageLabel = item.page ? PAGE_ITEMS.find((p) => p.page === item.page?.page)?.label ?? String(item.page.page) : null;

  return (
    <motion.div
      initial={{ opacity: 0, x: -14 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ type: 'spring', stiffness: 520, damping: 36 }}
      className="relative flex items-start gap-3"
    >
      {/* Steps taken one after another are strung on one line */}
      {joined && <span aria-hidden className="absolute left-[17px] top-[-10px] h-[10px] w-px" style={{ background: 'rgba(var(--accent-rgb),0.3)' }} />}
      <span
        ref={iconRef}
        className="jv-hex relative grid h-8 w-9 shrink-0 place-items-center"
        style={{
          color: tone,
          background: 'linear-gradient(160deg, rgba(var(--accent-rgb),0.34), rgba(var(--accent-rgb),0.08))',
          filter: `drop-shadow(0 0 6px ${running ? 'rgba(var(--accent-rgb),0.6)' : tone})`,
        }}
      >
        <AnimatePresence mode="wait" initial={false}>
          <motion.svg
            key={item.state === 'running' ? 'run' : item.state}
            initial={{ scale: 0.4, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.4, opacity: 0 }}
            transition={{ duration: 0.16 }}
            viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"
          >
            {item.state === 'ok' ? <path d="m5 12.5 4.5 4.5L19 7.5" /> : item.state === 'failed' ? <path d="M6 6l12 12M18 6 6 18" /> : TOOL_ICONS[item.icon]}
          </motion.svg>
        </AnimatePresence>
      </span>

      <div className="min-w-0 flex-1 pt-[1px]">
        <div className="flex items-center gap-2.5">
          <span className="jv-title shrink-0 text-[11.5px] font-semibold uppercase tracking-[0.16em]" style={{ color: 'var(--jv-ink)' }}>{item.title}</span>
          <span className="jv-readout shrink-0" style={{ color: tone, fontSize: 9 }}>
            {running ? item.verb : item.state === 'ok' ? 'Done' : 'Failed'}
          </span>
          {/* The dashed link that runs while he is working, as beside the core */}
          <span className="jv-tool-link min-w-[24px] flex-1" data-dir="in-right" data-state={item.state} />
          {!running && item.ms != null && <span className="jv-readout shrink-0" style={{ fontSize: 9, letterSpacing: '0.1em' }}>{took(item.ms)}</span>}
        </div>
        {item.summary && !compact && (
          <p className="select-text truncate text-[12.5px] leading-snug" style={{ color: 'var(--jv-faint)' }}>{item.summary}</p>
        )}
        {item.error && (
          <p className="select-text text-[12.5px] leading-snug" style={{ color: 'var(--jv-bad)' }}>{item.error}</p>
        )}
        {(item.widgets || pageLabel) && (
          <div className="mt-1.5 flex flex-wrap gap-2">
            {item.widgets ? (
              <button
                type="button" className="jv-btn sm"
                onClick={() => { sfx('select', 0.4); window.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { page: 'home', fromUser: true } })); }}
              >
                {item.widgets === 1 ? 'See the widget on Home' : `See ${item.widgets} widgets on Home`}
              </button>
            ) : null}
            {pageLabel && item.page && item.page.page !== 'home' && (
              <button
                type="button" className="jv-btn sm"
                onClick={() => { sfx('select', 0.4); window.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { ...item.page, fromUser: true } })); }}
              >
                Open {pageLabel}
              </button>
            )}
          </div>
        )}
      </div>
    </motion.div>
  );
}

// ── The rest of a conversation ──────────────────────────────────────────────

function Thinking() {
  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="flex items-center gap-3 pl-[2px]" aria-label="Jarvis is working">
      <span className="flex h-8 w-9 items-center justify-center gap-[3px]">
        {[0, 1, 2, 3].map((n) => (
          <motion.span
            key={n}
            className="w-[2px]"
            style={{ background: ACCENT, boxShadow: '0 0 6px rgba(var(--accent-rgb),0.8)' }}
            animate={{ height: [4, 14, 4] }}
            transition={{ duration: 0.9, repeat: Infinity, delay: n * 0.12, ease: 'easeInOut' }}
          />
        ))}
      </span>
      <span className="jv-readout">Thinking</span>
    </motion.div>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        }).catch(() => {});
      }}
      className="mt-1 cursor-pointer rounded px-1.5 py-0.5 font-mono text-[10px] transition-colors hover:bg-white/10 hover:text-[var(--jv-ink)]"
      style={{ color: copied ? 'var(--jv-ok)' : 'var(--jv-ghost)' }}
    >
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

function RollbackButton({
  itemId,
  isUser,
  onRollback,
}: {
  itemId: string;
  isUser: boolean;
  onRollback: (itemId: string) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    if (!confirming) return;
    const t = window.setTimeout(() => setConfirming(false), 3500);
    return () => window.clearTimeout(t);
  }, [confirming]);
  return (
    <button
      type="button"
      onClick={() => {
        if (!confirming) {
          sfx('select', 0.35);
          setConfirming(true);
          return;
        }
        sfx('denied', 0.45);
        setConfirming(false);
        onRollback(itemId);
      }}
      className="mt-1 cursor-pointer rounded px-1.5 py-0.5 font-mono text-[10px] transition-colors hover:bg-white/10 hover:text-[var(--jv-ink)]"
      style={{ color: confirming ? '#fbbf24' : 'var(--jv-ghost)' }}
      title={isUser ? 'Roll back from this prompt (restores text to composer)' : 'Roll back this response'}
    >
      {confirming ? 'Confirm?' : 'Rollback'}
    </button>
  );
}

function Row({
  item,
  prev,
  compact,
  onRollback,
}: {
  item: MessageItem;
  prev: MessageItem | undefined;
  compact: boolean;
  onRollback?: (itemId: string) => void;
}) {
  switch (item.kind) {
    case 'user':
      return (
        <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.22 }} className="flex flex-col items-end">
          <div
            className={`select-text whitespace-pre-wrap break-words ${compact ? 'max-w-[92%] px-3 py-2 text-[13.5px]' : 'max-w-[78%] px-4 py-2.5 text-[14.5px]'} leading-[1.55]`}
            style={{
              color: 'var(--jv-ink)',
              background: 'linear-gradient(160deg, rgba(var(--accent-rgb),0.26), rgba(var(--accent-rgb),0.1))',
              boxShadow: 'inset 0 0 0 1px rgba(var(--accent-rgb),0.4)',
              clipPath: 'polygon(10px 0, 100% 0, 100% calc(100% - 10px), calc(100% - 10px) 100%, 0 100%, 0 10px)',
            }}
          >
            {item.attachments && item.attachments.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-2">
                {item.attachments.map((att) =>
                  att.previewUrl ? (
                    <div
                      key={att.id}
                      className="relative h-16 w-16 overflow-hidden rounded border"
                      style={{ borderColor: 'rgba(var(--accent-rgb),0.45)', background: '#0b0c10' }}
                      title={att.name}
                    >
                      <img src={att.previewUrl} alt={att.name} className="h-full w-full object-cover" />
                      {att.kind === 'video' && (
                        <span className="absolute bottom-1 left-1 rounded bg-black/80 px-1 py-0.5 font-mono text-[8.5px] font-bold text-cyan-300">
                          VID{att.frameCount ? ` · ${att.frameCount}f` : ''}
                        </span>
                      )}
                    </div>
                  ) : (
                    <div
                      key={att.id}
                      className="inline-flex max-w-[210px] items-center gap-1.5 rounded border px-2 py-1 font-mono text-[11px]"
                      style={{ borderColor: 'rgba(var(--accent-rgb),0.35)', background: 'rgba(6,12,20,0.75)', color: 'var(--jv-ink)' }}
                      title={att.name}
                    >
                      <span className="truncate">{att.name}</span>
                      <span className="shrink-0 text-[9.5px]" style={{ color: 'var(--jv-faint)' }}>{formatFileSize(att.size)}</span>
                    </div>
                  ),
                )}
              </div>
            )}
            {item.text}
          </div>
          {onRollback && <RollbackButton itemId={item.id} isUser onRollback={onRollback} />}
        </motion.div>
      );
    case 'jarvis':
      return (
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.25 }} className="select-text cursor-text relative min-w-0" style={{ userSelect: 'text', WebkitUserSelect: 'text' }}>
          <Markdown text={item.text} />
          {item.streaming && <span aria-hidden className="ml-0.5 inline-block h-[15px] w-[7px] translate-y-[2px] animate-pulse" style={{ background: ACCENT, boxShadow: '0 0 8px rgba(var(--accent-rgb),0.8)' }} />}
          {!item.streaming && (item.text || onRollback) && (
            <div className="flex items-center gap-2">
              {item.text && <CopyButton text={item.text} />}
              {onRollback && <RollbackButton itemId={item.id} isUser={false} onRollback={onRollback} />}
            </div>
          )}
        </motion.div>
      );
    case 'action':
      return <ActionStep item={item} compact={compact} joined={prev?.kind === 'action'} />;
    case 'coding':
      return (
        <motion.div
          initial={{ opacity: 0, y: 12, scaleY: 0.92 }}
          animate={{ opacity: 1, y: 0, scaleY: 1 }}
          transition={{ type: 'spring', stiffness: 320, damping: 30 }}
          className="jv-glass relative overflow-hidden"
          style={{ height: compact ? 300 : 440, transformOrigin: 'top center' }}
        >
          <span className="jv-scan-once" />
          <CodingWidget sessionId={item.session} />
        </motion.div>
      );
    case 'error':
      return (
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="select-text flex items-start gap-2.5 text-[13.5px] leading-snug" style={{ color: 'var(--jv-bad)' }}>
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className="mt-[2px] shrink-0" aria-hidden>
            <path d="M12 3.5 2.5 20h19zM12 10v4.5M12 17.2v.3" />
          </svg>
          <span className="min-w-0">
            {plainError(item.text).message}
            {plainError(item.text).details && (
              <details className="mt-1 text-[11px] opacity-60">
                <summary className="cursor-pointer underline underline-offset-4">Details</summary>
                <span className="break-all font-mono">{plainError(item.text).details}</span>
              </details>
            )}
          </span>
        </motion.div>
      );
  }
}

export function Thread({
  conversation,
  busy,
  compact = false,
  gutter,
  onRollback,
}: {
  conversation: Conversation;
  busy: boolean;
  compact?: boolean;
  gutter?: string;
  onRollback?: (itemId: string) => void;
}) {
  useMessages();
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const items = conversation.items;
  const last = items[items.length - 1];
  const lastLength = last && 'text' in last ? last.text.length : 0;

  // Follows the newest line unless the user has scrolled back to read.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items.length, lastLength, busy, conversation.id]);
  useEffect(() => { stick.current = true; }, [conversation.id]);

  // Between a step ending and the next words arriving, show that he is still on it.
  const waiting = busy && !(last?.kind === 'jarvis' && last.streaming) && !(last?.kind === 'action' && last.state === 'running');

  return (
    <div
      ref={scroller}
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
      }}
      className="jv-scroll min-h-0 flex-1 overflow-y-auto"
      style={gutter ? { paddingRight: `calc(${gutter} - 24px)` } : undefined}
    >
      <div className={compact ? 'space-y-3 px-3.5 py-3' : 'mx-auto w-full max-w-[820px] px-6 pb-8 pt-7'}>
        {items.map((item, i) => {
          const prev = items[i - 1];
          // Steps sit close together; a change of speaker gets room.
          const gap = compact ? '' : i === 0 ? '' : item.kind === 'action' && prev?.kind === 'action' ? 'mt-2.5' : item.kind === 'user' ? 'mt-8' : 'mt-4';
          return (
            <div key={item.id} className={gap}>
              <Row item={item} prev={prev} compact={compact} onRollback={onRollback} />
            </div>
          );
        })}
        <AnimatePresence>
          {waiting && <div className={compact ? '' : 'mt-4'}><Thinking /></div>}
        </AnimatePresence>
      </div>
    </div>
  );
}

// ── Writing to him ──────────────────────────────────────────────────────────

export function Composer({
  busy, onSend, onStop, compact = false, autoFocus = true, placeholder, restoreDraft,
}: {
  busy: boolean;
  onSend: (text: string, payload?: ComposerSendPayload) => void;
  onStop: () => void;
  compact?: boolean;
  autoFocus?: boolean;
  placeholder?: string;
  restoreDraft?: { seq: number; text: string } | null;
}) {
  const assistant = useAssistant();
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<PreparedAttachment[]>([]);
  const [attaching, setAttaching] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!restoreDraft) return;
    setText(restoreDraft.text);
    window.setTimeout(() => box.current?.focus(), 0);
  }, [restoreDraft]);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    const maxH = compact ? 120 : 220;
    const minH = compact ? 34 : 44;
    el.style.height = `${Math.min(Math.max(el.scrollHeight, minH), maxH)}px`;
    el.style.overflowY = el.scrollHeight > maxH ? 'auto' : 'hidden';
  }, [text, compact]);

  useEffect(() => {
    if (autoFocus) box.current?.focus();
  }, [autoFocus]);

  const [slashIdx, setSlashIdx] = useState(0);
  const slashMatches = matchSlashCommands(text);

  const pickSlash = (cmd: string) => {
    setText(`${cmd} `);
    setSlashIdx(0);
    box.current?.focus();
  };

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

  const submit = () => {
    const clean = text.trim();
    if (attaching || (!clean && attachments.length === 0)) return;
    sfx('select_confirm', 0.5);
    if (attachments.length > 0) {
      const { promptText, images, summaryAttachments } = buildAttachmentPromptAndImages(
        clean ? expandSlashCommand(clean) : '',
        attachments,
      );
      onSend(promptText, { images, attachments: summaryAttachments });
    } else {
      onSend(expandSlashCommand(clean));
    }
    setText('');
    setAttachments([]);
    setSlashIdx(0);
  };

  return (
    <div className="relative">
      {slashMatches.length > 0 && (
        <div
          className="jv-glass-strong absolute bottom-full left-0 right-0 z-30 mb-1.5 overflow-hidden rounded-lg border"
          style={{ borderColor: 'rgba(var(--accent-rgb),0.35)', background: 'rgba(6,12,20,0.94)' }}
        >
          {slashMatches.map((item, idx) => (
            <button
              key={item.cmd}
              type="button"
              onMouseDown={(ev) => { ev.preventDefault(); pickSlash(item.cmd); }}
              className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors"
              style={{
                background: idx === (slashIdx % slashMatches.length) ? 'rgba(var(--accent-rgb),0.16)' : 'transparent',
                color: 'var(--jv-ink)',
              }}
            >
              <span className="min-w-0 flex-1">
                <span className="font-mono text-[12px] font-semibold" style={{ color: ACCENT }}>{item.cmd}</span>
                <span className="ml-2 text-[11.5px]" style={{ color: 'var(--jv-mist)' }}>{item.summary}</span>
              </span>
              <span className="shrink-0 text-[10px]" style={{ color: 'var(--jv-faint)' }}>{item.voiceCue}</span>
            </button>
          ))}
        </div>
      )}
    <div
      onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        if (e.dataTransfer?.files?.length) void handleAddFiles(e.dataTransfer.files);
      }}
      className="relative flex flex-col gap-2"
      style={{
        padding: compact ? '8px 8px 8px 10px' : '10px 10px 10px 14px',
        background: dragOver ? 'rgba(var(--accent-rgb),0.12)' : 'rgba(0,0,0,0.45)',
        boxShadow: dragOver
          ? 'inset 0 0 0 1.5px rgba(var(--accent-rgb),0.85), inset 0 0 26px -6px rgba(var(--accent-rgb),0.55)'
          : 'inset 0 0 0 1px rgba(var(--accent-rgb),0.35), inset 0 0 22px -8px rgba(var(--accent-rgb),0.45)',
        clipPath: 'polygon(12px 0, 100% 0, 100% calc(100% - 12px), calc(100% - 12px) 100%, 0 100%, 0 12px)',
        backdropFilter: 'blur(18px)', WebkitBackdropFilter: 'blur(18px)',
      }}
    >
      {(attachments.length > 0 || attaching) && (
        <div className="flex flex-wrap items-center gap-2 pb-1">
          {attachments.map((att) =>
            att.previewUrl ? (
              <div
                key={att.id}
                className="relative h-14 w-14 overflow-hidden rounded border"
                style={{ borderColor: 'rgba(var(--accent-rgb),0.45)', background: '#0b0c10' }}
                title={att.name}
              >
                <img src={att.previewUrl} alt={att.name} className="h-full w-full object-cover" />
                {att.kind === 'video' && (
                  <span className="absolute bottom-0.5 left-0.5 rounded bg-black/80 px-1 font-mono text-[8px] font-bold text-cyan-300">
                    VID
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => setAttachments((prev) => prev.filter((a) => a.id !== att.id))}
                  aria-label={`Remove ${att.name}`}
                  className="absolute right-0.5 top-0.5 grid h-4 w-4 place-items-center rounded-full bg-black/80 text-[10px] text-rose-400 hover:text-rose-200"
                >
                  ×
                </button>
              </div>
            ) : (
              <div
                key={att.id}
                className="inline-flex max-w-[200px] items-center gap-1.5 rounded border px-2 py-1 font-mono text-[11px]"
                style={{ borderColor: 'rgba(var(--accent-rgb),0.38)', background: 'rgba(10,18,30,0.9)', color: 'var(--jv-ink)' }}
                title={att.name}
              >
                <span className="truncate">{att.name}</span>
                <span className="shrink-0 text-[9.5px]" style={{ color: 'var(--jv-faint)' }}>{formatFileSize(att.size)}</span>
                <button
                  type="button"
                  onClick={() => setAttachments((prev) => prev.filter((a) => a.id !== att.id))}
                  aria-label={`Remove ${att.name}`}
                  className="ml-0.5 shrink-0 text-[12px] text-rose-400 hover:text-rose-200"
                >
                  ×
                </button>
              </div>
            ),
          )}
          {attaching && (
            <span className="font-mono text-[10.5px]" style={{ color: ACCENT }}>
              Processing attachments...
            </span>
          )}
        </div>
      )}
      <div className="flex items-end gap-2">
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
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={attaching}
          title="Attach images, videos, or files"
          aria-label="Attach images, videos, or files"
          className="grid h-8 w-8 shrink-0 place-items-center rounded border transition-colors hover:bg-white/10 disabled:opacity-40"
          style={{ borderColor: 'rgba(var(--accent-rgb),0.28)', color: 'var(--jv-mist)' }}
        >
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />
          </svg>
        </button>
        <textarea
          ref={box}
          rows={1}
          value={text}
          placeholder={placeholder ?? `Message ${assistant.name} (attach/paste images, videos, files, or / for modes)`}
          aria-label="Message Jarvis"
          onChange={(e) => { setText(e.target.value); setSlashIdx(0); }}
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
            if (pastedFiles.length > 0) {
              void handleAddFiles(pastedFiles);
            }
          }}
          onKeyDown={(e) => {
            if (slashMatches.length > 0) {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSlashIdx((i) => (i + 1) % slashMatches.length);
                return;
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSlashIdx((i) => (i - 1 + slashMatches.length) % slashMatches.length);
                return;
              }
              if (e.key === 'Tab') {
                e.preventDefault();
                pickSlash(slashMatches[slashIdx % slashMatches.length]!.cmd);
                return;
              }
            }
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (slashMatches.length > 0 && text.trim() === '/') {
                pickSlash(slashMatches[slashIdx % slashMatches.length]!.cmd);
                return;
              }
              submit();
            }
          }}
          className={`jv-scroll min-w-0 flex-1 resize-none bg-transparent outline-none placeholder:text-[var(--jv-ghost)] ${compact ? 'py-1 text-[13.5px]' : 'py-1.5 text-[14.5px]'} leading-[1.5]`}
          style={{ color: 'var(--jv-ink)', caretColor: ACCENT }}
        />
        {busy && !text.trim() && attachments.length === 0 ? (
          <button type="button" onClick={() => { sfx('denied', 0.5); onStop(); }} className="jv-btn sm danger shrink-0" aria-label="Stop this reply">
            <span aria-hidden className="h-2.5 w-2.5" style={{ background: 'currentColor' }} />
            Stop
          </button>
        ) : (
          <button
            type="button" onClick={submit} disabled={attaching || (!text.trim() && attachments.length === 0)}
            className="jv-hex grid h-9 w-10 shrink-0 place-items-center transition-opacity disabled:opacity-30"
            style={{ color: '#01131b', background: `linear-gradient(180deg, rgba(255,255,255,0.5), ${ACCENT} 60%)`, filter: 'drop-shadow(0 0 8px rgba(var(--accent-rgb),0.6))' }}
            aria-label="Send"
          >
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M12 19V5M5.5 11.5 12 5l6.5 6.5" />
            </svg>
          </button>
        )}
      </div>
    </div>
    </div>
  );
}
