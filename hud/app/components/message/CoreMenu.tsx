'use client';

/**
 * Right-click (or press and hold) the Jarvis core, on any page:
 *
 *   CoreMenu      a small menu beside the pointer. Message comes first, then
 *                 the microphone, turning him on or off, and where to go.
 *   QuickMessage  the box Message opens, docked above the core: type, send,
 *                 and read the reply and the steps he takes, without turning
 *                 the voice on or leaving the page you are on.
 */

import { AnimatePresence, motion } from 'framer-motion';
import { useAssistant } from '../../lib/useAssistant';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { textBridge } from '../../lib/message/bridge';
import { createConversation, getConversation, isBusy, openOnMessagePage, send, stop } from '../../lib/message/store';
import { sfx } from '../../lib/sfx';
import { Composer, Thread, useMessages } from './Thread';

const QUICK_EVENT = 'jarvis:quick-message';

const onMessagePage = () => typeof window !== 'undefined' && window.location.pathname.replace(/\/+$/, '') === '/message';

interface Entry {
  id: string;
  label: string;
  hint?: string;
  icon: React.ReactNode;
  primary?: boolean;
  run: () => void;
}

export function CoreMenu({ at, onClose }: { at: { x: number; y: number }; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; origin: string } | null>(null);
  const voice = textBridge()?.voice() ?? { muted: false, live: false };
  const here = typeof window !== 'undefined' ? window.location.pathname.replace(/\/+$/, '') || '/' : '/';

  // Opens toward whichever side of the pointer has room.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    const left = at.x + width + 12 > window.innerWidth ? Math.max(8, at.x - width) : at.x;
    const up = at.y + height + 12 > window.innerHeight;
    const top = up ? Math.max(8, at.y - height) : at.y;
    setPos({ left, top, origin: `${left < at.x ? 'right' : 'left'} ${up ? 'bottom' : 'top'}` });
  }, [at]);

  useEffect(() => {
    const away = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    // Not the press that opened it.
    const t = window.setTimeout(() => window.addEventListener('pointerdown', away, true), 0);
    window.addEventListener('keydown', key);
    window.addEventListener('blur', onClose);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('keydown', key);
      window.removeEventListener('blur', onClose);
    };
  }, [onClose]);

  const go = (page: string) => window.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { page, fromUser: true } }));
  const { name } = useAssistant();

  const entries: Entry[] = [
    {
      id: 'message', label: 'Message', hint: `Type to ${name}`, primary: true,
      icon: <><path d="M4 5h16v11H11l-5 4v-4H4z" /><path d="M8 9.5h8M8 12.5h5" /></>,
      run: () => window.dispatchEvent(new CustomEvent(QUICK_EVENT)),
    },
    ...(voice.live ? [{
      id: 'mute', label: voice.muted ? 'Unmute microphone' : 'Mute microphone',
      icon: voice.muted
        ? <><rect x="9" y="3.5" width="6" height="11" rx="3" /><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" /></>
        : <><path d="M9 9V6.5a3 3 0 0 1 6 0v5M15 14a3 3 0 0 1-5.2.9M5.5 11.5a6.5 6.5 0 0 0 10.6 5M18.5 11.5c0 .9-.2 1.8-.5 2.6M12 18v3M4 4l16 16" /></>,
      run: () => textBridge()?.setMuted(!voice.muted),
    }] : []),
    {
      id: 'voice', label: voice.live ? 'Turn voice off' : 'Turn voice on', hint: voice.live ? 'He stops listening' : 'Start talking to him',
      icon: voice.live
        ? <><path d="M12 3.5v8" /><path d="M6.6 6.8a7.5 7.5 0 1 0 10.8 0" /></>
        : <><path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4" /></>,
      run: () => textBridge()?.toggleVoice(),
    },
    ...(here !== '/message' ? [{
      id: 'page', label: 'Open Message page', hint: 'All your conversations',
      icon: <><rect x="3.5" y="4.5" width="17" height="15" rx="1.5" /><path d="M9 4.5v15M12.5 9.5h5M12.5 13h3.5" /></>,
      run: () => openOnMessagePage(),
    }] : []),
    ...(here !== '/' ? [{
      id: 'home', label: 'Home',
      icon: <><path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V21h14V9.5" /></>,
      run: () => go('home'),
    }] : []),
    {
      id: 'settings', label: 'Settings',
      icon: <><circle cx="12" cy="12" r="3" /><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1" /></>,
      run: () => window.dispatchEvent(new CustomEvent('jarvis:open-settings')),
    },
  ];

  return (
    <motion.div
      ref={ref}
      role="menu"
      aria-label="Jarvis"
      initial={{ opacity: 0, scale: 0.86 }}
      animate={{ opacity: pos ? 1 : 0, scale: pos ? 1 : 0.86 }}
      exit={{ opacity: 0, scale: 0.92, transition: { duration: 0.12 } }}
      transition={{ type: 'spring', stiffness: 560, damping: 34 }}
      className="jv-glass-strong fixed z-[95] w-[236px] select-none py-2"
      style={{
        left: pos?.left ?? at.x, top: pos?.top ?? at.y, transformOrigin: pos?.origin,
        filter: 'drop-shadow(0 0 16px rgba(var(--accent-rgb),0.35)) drop-shadow(0 14px 30px rgba(0,0,0,0.6))',
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {entries.map((entry, n) => (
        <motion.button
          key={entry.id}
          type="button"
          role="menuitem"
          initial={{ opacity: 0, x: -8 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ delay: 0.03 + n * 0.025 }}
          onClick={() => { sfx(entry.primary ? 'select_confirm' : 'select', 0.45); onClose(); entry.run(); }}
          className="group flex w-full items-center gap-3 px-4 text-left outline-none transition-colors hover:bg-[rgba(var(--accent-rgb),0.12)] focus-visible:bg-[rgba(var(--accent-rgb),0.12)]"
          style={{
            minHeight: entry.primary ? 52 : 40,
            ...(entry.primary ? { background: 'linear-gradient(90deg, rgba(var(--accent-rgb),0.24), transparent)', marginBottom: 6 } : {}),
          }}
        >
          <svg
            viewBox="0 0 24 24" width={entry.primary ? 20 : 17} height={entry.primary ? 20 : 17} fill="none" stroke="currentColor"
            strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className="shrink-0" aria-hidden
            style={{ color: entry.primary ? 'rgb(var(--accent-rgb))' : 'var(--jv-mist)', filter: entry.primary ? 'drop-shadow(0 0 5px rgba(var(--accent-rgb),0.8))' : undefined }}
          >
            {entry.icon}
          </svg>
          <span className="min-w-0 flex-1">
            <span className={`jv-title block truncate ${entry.primary ? 'text-[14.5px] font-semibold tracking-[0.06em]' : 'text-[13px]'}`} style={{ color: 'var(--jv-ink)' }}>{entry.label}</span>
            {entry.hint && <span className="block truncate text-[11px]" style={{ color: 'var(--jv-faint)' }}>{entry.hint}</span>}
          </span>
        </motion.button>
      ))}
    </motion.div>
  );
}

/** Mounted once by the page shell. Opens when the core menu's Message is chosen. */
export function QuickMessage() {
  const { name } = useAssistant();
  useMessages();
  const [shown, setShown] = useState(false);
  const [id, setId] = useState<string | null>(null);

  useEffect(() => {
    const onOpen = () => {
      // Already on the Message page: the box there is the place to type.
      if (onMessagePage()) {
        document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message Jarvis"]')?.focus();
        return;
      }
      // A fresh message each time, unless he is still answering the last one.
      setId((current) => (current && isBusy(current) ? current : null));
      setShown(true);
    };
    window.addEventListener(QUICK_EVENT, onOpen);
    return () => window.removeEventListener(QUICK_EVENT, onOpen);
  }, []);

  useEffect(() => {
    if (!shown) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setShown(false); };
    // Going to the Message page makes the box redundant.
    const moved = () => { if (onMessagePage()) setShown(false); };
    window.addEventListener('keydown', key);
    window.addEventListener('jarvis:navigate', moved);
    window.addEventListener('popstate', moved);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('jarvis:navigate', moved);
      window.removeEventListener('popstate', moved);
    };
  }, [shown]);

  const conversation = getConversation(id);
  const busy = isBusy(id);
  const started = !!conversation && conversation.items.length > 0;

  const sendText = (text: string, payload?: import('../../lib/multimodalFormat').ComposerSendPayload) => {
    let c = conversation;
    if (!c) {
      c = createConversation();
      setId(c.id);
    }
    send(c.id, text, payload);
  };

  return (
    <AnimatePresence>
      {shown && (
        <motion.div
          key="quick"
          role="dialog"
          aria-label="Message Jarvis"
          initial={{ opacity: 0, y: 26, scale: 0.9 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 18, scale: 0.94, transition: { duration: 0.16 } }}
          transition={{ type: 'spring', stiffness: 420, damping: 32 }}
          className="jv-glass-strong fixed z-[72] flex flex-col"
          style={{
            right: 24, bottom: 196, width: 'min(400px, calc(100vw - 48px))', maxHeight: 'min(520px, calc(100vh - 230px))',
            transformOrigin: 'bottom right',
            filter: 'drop-shadow(0 0 18px rgba(var(--accent-rgb),0.3)) drop-shadow(0 16px 34px rgba(0,0,0,0.6))',
          }}
        >
          <span className="jv-scan-once" />
          <div className="flex h-10 shrink-0 items-center gap-2 pl-5 pr-2">
            <span className="h-1.5 w-1.5 shrink-0" style={{ background: 'rgb(var(--accent-rgb))', boxShadow: '0 0 8px rgb(var(--accent-rgb))', clipPath: 'polygon(50% 0, 100% 50%, 50% 100%, 0 50%)' }} />
            <span className="jv-title min-w-0 flex-1 truncate text-[12px] font-semibold uppercase tracking-[0.16em]" style={{ color: 'var(--jv-ink)' }}>
              {started && conversation.titled ? conversation.title : `Message ${name}`}
            </span>
            {started && (
              <button
                type="button" className="jv-btn sm quiet"
                onClick={() => { sfx('select', 0.4); setShown(false); openOnMessagePage(conversation.id); }}
              >
                Open in Message
              </button>
            )}
            <button
              type="button" aria-label="Close" onClick={() => { sfx('click', 0.4); setShown(false); }}
              className="grid h-8 w-8 place-items-center transition-colors hover:text-[var(--jv-ink)]" style={{ color: 'var(--jv-faint)' }}
            >
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden><path d="M6 6l12 12M18 6 6 18" /></svg>
            </button>
          </div>

          {started && <Thread conversation={conversation} busy={busy} compact />}

          <div className="shrink-0 px-3 pb-3 pt-1">
            <Composer
              compact busy={busy} onSend={sendText} onStop={() => { if (id) stop(id); }}
              placeholder={started ? 'Reply' : `Type a message to ${name}`}
            />
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
