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

function Row({ item, prev, compact }: { item: MessageItem; prev: MessageItem | undefined; compact: boolean }) {
  switch (item.kind) {
    case 'user':
      return (
        <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.22 }} className="flex justify-end">
          <div
            className={`select-text whitespace-pre-wrap break-words ${compact ? 'max-w-[92%] px-3 py-2 text-[13.5px]' : 'max-w-[78%] px-4 py-2.5 text-[14.5px]'} leading-[1.55]`}
            style={{
              color: 'var(--jv-ink)',
              background: 'linear-gradient(160deg, rgba(var(--accent-rgb),0.26), rgba(var(--accent-rgb),0.1))',
              boxShadow: 'inset 0 0 0 1px rgba(var(--accent-rgb),0.4)',
              clipPath: 'polygon(10px 0, 100% 0, 100% calc(100% - 10px), calc(100% - 10px) 100%, 0 100%, 0 10px)',
            }}
          >
            {item.text}
          </div>
        </motion.div>
      );
    case 'jarvis':
      return (
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.25 }} className="relative min-w-0">
          <Markdown text={item.text} />
          {item.streaming && <span aria-hidden className="ml-0.5 inline-block h-[15px] w-[7px] translate-y-[2px] animate-pulse" style={{ background: ACCENT, boxShadow: '0 0 8px rgba(var(--accent-rgb),0.8)' }} />}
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

export function Thread({ conversation, busy, compact = false, gutter }: { conversation: Conversation; busy: boolean; compact?: boolean; gutter?: string }) {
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
              <Row item={item} prev={prev} compact={compact} />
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
  busy, onSend, onStop, compact = false, autoFocus = true, placeholder,
}: {
  busy: boolean;
  onSend: (text: string) => void;
  onStop: () => void;
  compact?: boolean;
  autoFocus?: boolean;
  placeholder?: string;
}) {
  const assistant = useAssistant();
  const [text, setText] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, compact ? 120 : 220)}px`;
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

  const submit = () => {
    const clean = text.trim();
    if (!clean) return;
    sfx('select_confirm', 0.5);
    onSend(expandSlashCommand(clean));
    setText('');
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
      className="relative flex items-end gap-2"
      style={{
        padding: compact ? '8px 8px 8px 12px' : '10px 10px 10px 16px',
        background: 'rgba(0,0,0,0.45)',
        boxShadow: 'inset 0 0 0 1px rgba(var(--accent-rgb),0.35), inset 0 0 22px -8px rgba(var(--accent-rgb),0.45)',
        clipPath: 'polygon(12px 0, 100% 0, 100% calc(100% - 12px), calc(100% - 12px) 100%, 0 100%, 0 12px)',
        backdropFilter: 'blur(18px)', WebkitBackdropFilter: 'blur(18px)',
      }}
    >
      <textarea
        ref={box}
        rows={1}
        value={text}
        placeholder={placeholder ?? `Message ${assistant.name} (or type / for modes)`}
        aria-label="Message Jarvis"
        onChange={(e) => { setText(e.target.value); setSlashIdx(0); }}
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
      {busy && !text.trim() ? (
        <button type="button" onClick={() => { sfx('denied', 0.5); onStop(); }} className="jv-btn sm danger shrink-0" aria-label="Stop this reply">
          <span aria-hidden className="h-2.5 w-2.5" style={{ background: 'currentColor' }} />
          Stop
        </button>
      ) : (
        <button
          type="button" onClick={submit} disabled={!text.trim()}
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
  );
}
