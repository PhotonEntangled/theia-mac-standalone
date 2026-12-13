'use client';

/**
 * What a background task came to, left on screen until it is dismissed. The
 * outcome is also spoken, but a spoken line is gone once said, and is not said
 * at all when no call is open.
 */

import { AnimatePresence, motion } from 'framer-motion';
import type { ResultCard, ResultTone } from '../lib/taskBar';

const TONE: Record<ResultTone, { ink: string; rim: string; glow: string }> = {
  good: { ink: 'rgb(var(--accent-rgb))', rim: 'rgba(var(--accent-rgb),0.42)', glow: 'rgba(var(--accent-rgb),0.14)' },
  warn: { ink: 'var(--hud-amber)', rim: 'rgba(255,181,71,0.42)', glow: 'rgba(255,181,71,0.12)' },
  bad: { ink: 'var(--hud-red)', rim: 'rgba(255,90,110,0.45)', glow: 'rgba(255,90,110,0.12)' },
};

export function TaskResultPanel({ cards, onDismiss }: { cards: ResultCard[]; onDismiss: (id: string) => void }) {
  return (
    <div
      className="pointer-events-none fixed right-4 top-20 z-[115] flex w-[min(360px,calc(100vw-32px))] flex-col gap-2"
      aria-live="polite"
    >
      <AnimatePresence initial={false}>
        {cards.map((card) => {
          const tone = TONE[card.tone];
          return (
            <motion.section
              key={card.id}
              layout
              role="status"
              aria-label={`${card.title}: ${card.objective}`}
              className="pointer-events-auto rounded-2xl p-4"
              initial={{ opacity: 0, x: 24, scale: 0.98 }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={{ opacity: 0, x: 24, scale: 0.98 }}
              transition={{ duration: 0.22 }}
              style={{
                background: 'linear-gradient(160deg, rgba(255,255,255,0.10), rgba(255,255,255,0.03)), var(--hud-glass)',
                border: `1px solid ${tone.rim}`,
                boxShadow: `0 14px 44px rgba(0,0,0,0.5), 0 0 0 1px rgba(255,255,255,0.05) inset, 0 0 28px ${tone.glow}`,
                backdropFilter: 'blur(22px) saturate(140%)',
                WebkitBackdropFilter: 'blur(22px) saturate(140%)',
              }}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="hud-font text-[10px] uppercase tracking-[0.22em]" style={{ color: tone.ink }}>
                    {card.title}
                  </div>
                  <div className="mt-0.5 truncate text-[12px]" style={{ color: 'var(--hud-ink-dim)' }} title={card.objective}>
                    {card.objective}
                  </div>
                </div>
                <button
                  type="button"
                  className="hud-btn shrink-0"
                  onClick={() => onDismiss(card.id)}
                  aria-label={`Dismiss the result of: ${card.objective}`}
                >
                  Dismiss
                </button>
              </div>
              <p
                className="mt-2 max-h-36 overflow-auto whitespace-pre-wrap break-words text-[13px] leading-relaxed"
                style={{ color: 'var(--hud-ink)' }}
              >
                {card.body}
              </p>
            </motion.section>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
