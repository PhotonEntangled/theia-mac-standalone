'use client';

import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ARRIVAL_CAPTION_EVENT, type ArrivalCaptionDetail } from '../../lib/arrivalSequence';

/**
 * The words Jarvis is speaking while the dashboard assembles itself on a first
 * arrival (A108), on a glass plate under the core, with how to skip. It takes
 * no clicks: a click anywhere, this plate included, ends the sequence.
 */
export function ArrivalCaption() {
  const [text, setText] = useState<string | null>(null);

  useEffect(() => {
    const onCaption = (e: Event) => setText((e as CustomEvent<ArrivalCaptionDetail>).detail?.text ?? null);
    window.addEventListener(ARRIVAL_CAPTION_EVENT, onCaption);
    return () => window.removeEventListener(ARRIVAL_CAPTION_EVENT, onCaption);
  }, []);

  return (
    <AnimatePresence>
      {text && (
        <motion.div
          key="arrival-caption"
          role="status"
          aria-live="polite"
          className="pointer-events-none fixed inset-x-0 bottom-10 z-[60] flex justify-center px-6"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 8, transition: { duration: 0.35 } }}
          transition={{ duration: 0.45, ease: 'easeOut' }}
        >
          <div className="jv-glass flex max-w-xl flex-col items-center gap-1.5 px-6 py-3 text-center">
            <AnimatePresence mode="wait">
              <motion.p
                key={text}
                className="text-sm tracking-wide"
                style={{ color: 'var(--jv-ink)' }}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.25 }}
              >
                {text}
              </motion.p>
            </AnimatePresence>
            <p className="font-mono text-[9px] uppercase tracking-[0.28em]" style={{ color: 'var(--jv-faint)' }}>
              Click or press any key to skip
            </p>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
