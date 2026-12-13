'use client';

import { useEffect, useState } from 'react';
import { animate, motion, useMotionValue, useTransform } from 'framer-motion';
import { money } from '../../lib/workshopScene';
import { sfx } from '../../lib/sfx';

/**
 * A pretend budget card, top right, paid in by tap: the card comes down,
 * touches, rings spread out from where it touched, and it is accepted. It then
 * shows what is left as the shopping run spends it. The × closes it.
 * No real card or payment is involved.
 */

const TAP_MS = 620;
const ACCEPT_MS = 1500;

/** The contactless mark: a dot and three arcs. */
function Waves({ lit }: { lit: boolean }) {
  return (
    <svg viewBox="0 0 32 32" width="100%" height="100%" fill="none" strokeLinecap="round" aria-hidden>
      <circle cx="7" cy="16" r="2.2" fill="currentColor" />
      {[0, 1, 2].map((i) => (
        <motion.path
          key={i}
          d={`M${12 + i * 5} ${10 - i * 3}a${9 + i * 5} ${9 + i * 5} 0 010 ${12 + i * 6}`}
          stroke="currentColor"
          strokeWidth={2.4}
          animate={lit ? { opacity: 1 } : { opacity: [0.25, 1, 0.25] }}
          transition={lit ? { duration: 0.2 } : { duration: 1, repeat: Infinity, delay: i * 0.16 }}
        />
      ))}
    </svg>
  );
}

export function BudgetCard({
  budget,
  spent,
  instant,
  onClose,
}: {
  budget: number;
  spent: number;
  instant?: boolean;
  onClose: () => void;
}) {
  const [phase, setPhase] = useState<'approach' | 'tap' | 'ok'>(instant ? 'ok' : 'approach');
  const shownBalance = useMotionValue(instant ? budget : 0);
  const label = useTransform(shownBalance, (v) => money(v));

  useEffect(() => {
    if (instant) return;
    sfx('slide1', 0.6);
    const a = window.setTimeout(() => { setPhase('tap'); sfx('tick', 0.9, 1.4); }, TAP_MS);
    const b = window.setTimeout(() => { setPhase('ok'); sfx('select_confirm', 0.9); }, ACCEPT_MS);
    return () => { window.clearTimeout(a); window.clearTimeout(b); };
  }, [instant]);

  useEffect(() => {
    if (phase !== 'ok') return;
    const controls = animate(shownBalance, budget - spent, { duration: spent ? 0.5 : 0.9, ease: 'easeOut' });
    return () => controls.stop();
  }, [phase, budget, spent, shownBalance]);

  const ok = phase === 'ok';
  const left = budget - spent;
  const over = left < 0;
  const tone = over ? 'var(--hud-amber)' : 'var(--hud-mint)';

  return (
    <motion.div
      className="hud-font fixed z-[67]"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, x: 60 }}
      transition={{ duration: 0.3 }}
      style={{ top: '9vh', right: '5.5vw', width: 'clamp(250px, 21vw, 380px)' }}
    >
      <div className="relative" style={{ aspectRatio: '1.6 / 1' }}>
        {/* Rings from the point of the tap. They spread well past the card. */}
        {phase !== 'approach' && !instant && (
          <div className="pointer-events-none absolute" style={{ left: '78%', top: '50%', width: 0, height: 0, zIndex: 3 }}>
            {[0, 1, 2, 3].map((i) => (
              <motion.span
                key={i}
                className="absolute"
                initial={{ scale: 0.15, opacity: 0.95 }}
                animate={{ scale: 5.2, opacity: 0 }}
                transition={{ duration: 1.5, delay: i * 0.2, ease: [0.2, 0.6, 0.3, 1] }}
                style={{
                  left: '-4.5vw', top: '-4.5vw', width: '9vw', height: '9vw', minWidth: 100, minHeight: 100,
                  borderRadius: '50%',
                  border: '2px solid var(--accent-hex)',
                  boxShadow: '0 0 22px rgba(var(--accent-rgb),0.7), inset 0 0 22px rgba(var(--accent-rgb),0.35)',
                }}
              />
            ))}
            <motion.span
              className="absolute"
              initial={{ scale: 0, opacity: 1 }}
              animate={{ scale: 2.4, opacity: 0 }}
              transition={{ duration: 0.5 }}
              style={{ left: -30, top: -30, width: 60, height: 60, borderRadius: '50%', background: 'radial-gradient(circle, #fff, rgba(var(--accent-rgb),0.6) 45%, transparent 70%)' }}
            />
          </div>
        )}

        {/* The card: comes down at an angle, dips as it touches, then lies flat */}
        <motion.div
          className="absolute inset-0 overflow-hidden"
          initial={instant ? false : { y: '-90%', x: '18%', rotate: -16, scale: 1.12, opacity: 0 }}
          animate={
            phase === 'approach'
              ? { y: '-10%', x: '3%', rotate: -7, scale: 1.06, opacity: 1 }
              : phase === 'tap'
                ? { y: ['-10%', '3%', '0%'], x: '0%', rotate: [-7, 1.5, 0], scale: [1.06, 0.95, 1], opacity: 1 }
                : { y: '0%', x: '0%', rotate: 0, scale: 1, opacity: 1 }
          }
          transition={phase === 'tap' ? { duration: 0.42, times: [0, 0.45, 1], ease: 'easeOut' } : { duration: TAP_MS / 1000, ease: [0.3, 0.7, 0.3, 1] }}
          style={{
            borderRadius: 16,
            background: 'linear-gradient(135deg, rgba(var(--accent-rgb),0.34) 0%, rgba(10,24,38,0.94) 46%, rgba(4,10,18,0.97) 100%)',
            boxShadow: `inset 0 0 0 1px rgba(255,255,255,0.16), inset 0 1px 0 rgba(255,255,255,0.3), 0 24px 50px -20px rgba(0,0,0,0.9)${ok ? `, 0 0 46px -12px ${tone}` : ''}`,
            zIndex: 1,
          }}
        >
          <div className="absolute" style={{ left: '8%', top: '11%', fontSize: 'clamp(9px, 0.78vw, 13px)', letterSpacing: '0.34em', color: 'var(--hud-ink)' }}>WORKSHOP BUDGET</div>
          <div className="absolute" style={{ left: '8%', bottom: '11%', fontSize: 'clamp(10px, 0.9vw, 15px)', letterSpacing: '0.2em', color: 'var(--accent-hex)' }}>J.A.R.V.I.S.</div>
          {/* chip */}
          <div className="absolute" style={{ left: '8%', top: '31%', width: '15%', aspectRatio: '1.3 / 1', borderRadius: 6, background: 'linear-gradient(135deg, #f8dc8a, #b98a2c)', boxShadow: 'inset 0 0 0 1px rgba(0,0,0,0.3)' }}>
            <div className="absolute inset-x-0" style={{ top: '33%', height: 1, background: 'rgba(0,0,0,0.35)' }} />
            <div className="absolute inset-x-0" style={{ top: '66%', height: 1, background: 'rgba(0,0,0,0.35)' }} />
            <div className="absolute inset-y-0" style={{ left: '50%', width: 1, background: 'rgba(0,0,0,0.35)' }} />
          </div>
          <div className="absolute" style={{ right: '9%', top: '36%', width: '15%', aspectRatio: '1 / 1', color: ok ? tone : 'var(--hud-ink)', filter: ok ? `drop-shadow(0 0 10px ${tone})` : undefined }}>
            <Waves lit={ok} />
          </div>
          <motion.div className="hud-num absolute" style={{ left: '28%', top: '29%', fontSize: 'clamp(22px, 2.3vw, 40px)', color: over ? 'var(--hud-amber)' : '#fff' }}>
            {label}
          </motion.div>
          <div className="hud-num absolute" style={{ left: '8%', top: '60%', fontSize: 'clamp(10px, 0.9vw, 15px)', letterSpacing: '0.22em', color: 'var(--hud-ink-dim)' }}>
            •••• •••• •••• 0100
          </div>
          {ok && !instant && (
            <motion.div
              className="absolute inset-0"
              initial={{ opacity: 0.8 }}
              animate={{ opacity: 0 }}
              transition={{ duration: 0.9 }}
              style={{ background: 'radial-gradient(circle at 78% 50%, rgba(124,245,196,0.8), transparent 65%)' }}
            />
          )}
        </motion.div>

        <button
          aria-label="Close budget card"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => { sfx('app_close'); onClose(); }}
          className="absolute flex items-center justify-center"
          style={{
            right: -14, top: -14, width: 40, height: 40, zIndex: 4, borderRadius: '50%',
            background: 'rgba(4,16,26,0.9)', color: 'var(--hud-ink)', fontSize: 20, lineHeight: 1,
            boxShadow: 'inset 0 0 0 1px rgba(var(--accent-rgb),0.6), 0 0 16px -4px var(--accent-hex)',
            cursor: 'pointer',
          }}
        >
          ×
        </button>
      </div>

      <div className="pointer-events-none" style={{ marginTop: '5%' }}>
        <div className="flex items-baseline justify-between hud-num" style={{ fontSize: 'clamp(9px, 0.75vw, 12px)', letterSpacing: '0.24em', color: ok ? tone : 'var(--hud-ink-dim)' }}>
          <span>
            {!ok ? 'TAP TO PAY' : over ? `OVER BY ${money(-left)}` : spent > 0 ? `${money(spent)} SPENT` : 'CARD ACCEPTED ✓'}
          </span>
          <span style={{ color: 'var(--hud-ink-dim)' }}>LIMIT {money(budget)}</span>
        </div>
        <div style={{ height: 4, marginTop: 6, background: 'rgba(255,255,255,0.1)', borderRadius: 4, overflow: 'hidden' }}>
          <motion.div
            animate={{ width: ok ? `${Math.max(0, Math.min(1, left / budget)) * 100}%` : '0%' }}
            transition={{ duration: 0.5 }}
            style={{ height: '100%', background: left / budget < 0.15 ? 'var(--hud-amber)' : 'var(--hud-mint)' }}
          />
        </div>
      </div>
    </motion.div>
  );
}
