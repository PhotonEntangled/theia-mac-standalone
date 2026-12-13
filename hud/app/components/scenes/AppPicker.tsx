'use client';

import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { BrandMark, brandName, type Brand } from './BrandLogo';
import { sfx } from '../../lib/sfx';

/**
 * Jarvis looking for somewhere to shop: four store apps in a row. His cursor
 * goes along them one at a time and stops on Temu. The Temu tile lifts as it
 * is tapped and the whole picker fades away while the Temu page slides in
 * underneath. Nothing covers the screen, so the start of the Temu page is
 * never hidden.
 *
 * It only shows the apps being looked at. It says nothing about what any
 * store charges.
 */

const APPS: Brand[] = ['amazon', 'walmart', 'bestbuy', 'temu'];
const ORANGE = '#fb7701';
const START_MS = 250;
const HOP_MS = 240;
/** How long it rests on Temu before opening it. */
const LAND_MS = 450;
/** The tap on Temu: a short press and lift before the page takes over. */
const OPEN_MS = 260;

export function AppPicker({ onDone }: { onDone: () => void }) {
  const [active, setActive] = useState(-1);
  const [phase, setPhase] = useState<'browse' | 'landed' | 'opening'>('browse');
  const done = useRef(onDone);
  useEffect(() => { done.current = onDone; }, [onDone]);

  useEffect(() => {
    const timers: number[] = [];
    const at = (ms: number, fn: () => void) => timers.push(window.setTimeout(fn, ms));
    sfx('hologram', 0.7);
    APPS.forEach((_, i) => at(START_MS + i * HOP_MS, () => { setActive(i); sfx('tick', 0.6, 1 + i * 0.08); }));
    const landed = START_MS + (APPS.length - 1) * HOP_MS + 140;
    at(landed, () => { setPhase('landed'); sfx('select_confirm', 0.9); });
    at(landed + LAND_MS, () => { setPhase('opening'); sfx('app_open', 0.9); });
    at(landed + LAND_MS + OPEN_MS, () => done.current());
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, []);

  const size = 'clamp(110px, 13vw, 230px)';

  return (
    <motion.div
      className="hud-font fixed inset-0 z-[66] flex flex-col items-center justify-center"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, scale: 1.06 }}
      transition={{ duration: 0.35 }}
      style={{ background: 'rgba(2,8,14,0.9)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)' }}
    >
      <motion.div
        animate={{ opacity: phase === 'opening' ? 0 : 1 }}
        style={{ fontSize: 'clamp(11px, 1vw, 15px)', letterSpacing: '0.42em', color: 'var(--accent-hex)', marginBottom: '5vh' }}
      >
        {phase === 'browse' ? 'FINDING THE BEST PLACE TO SHOP' : 'STORE SELECTED'}
      </motion.div>

      <div className="flex items-start" style={{ gap: 'clamp(18px, 3vw, 56px)' }}>
        {APPS.map((brand, i) => {
          const isActive = active === i;
          const chosen = brand === 'temu' && phase !== 'browse';
          const dropped = phase !== 'browse' && !chosen;
          return (
            <motion.div
              key={brand}
              className="flex flex-col items-center"
              initial={{ opacity: 0, y: 40, scale: 0.8 }}
              animate={{
                opacity: dropped ? 0.12 : 1,
                y: isActive && phase === 'browse' ? -14 : 0,
                scale: chosen && phase === 'opening' ? 1.42 : chosen ? 1.22 : isActive ? 1.1 : 0.94,
              }}
              transition={
                chosen && phase === 'opening'
                  ? { duration: OPEN_MS / 1000, ease: 'easeOut' }
                  : { type: 'spring', stiffness: 520, damping: 26, delay: active < 0 ? i * 0.03 : 0 }
              }
              style={{ zIndex: chosen ? 5 : 1 }}
            >
              <div
                className="relative flex items-center justify-center"
                style={{
                  width: size, height: size,
                  borderRadius: '23%',
                  background: '#fff',
                  boxShadow: chosen
                    ? `0 0 0 5px ${ORANGE}, 0 0 90px ${ORANGE}`
                    : isActive
                      ? '0 0 0 4px var(--accent-hex), 0 0 50px rgba(var(--accent-rgb),0.9)'
                      : '0 18px 40px -18px #000',
                }}
              >
                <BrandMark brand={brand} style={{ width: '74%', height: '56%', fontSize: `calc(${size} * 0.19)` }} />
                {/* his cursor, on the app being looked at */}
                {isActive && phase === 'browse' && (
                  <motion.span
                    initial={{ scale: 2.2, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    transition={{ duration: 0.1 }}
                    className="absolute"
                    style={{
                      right: '-8%', bottom: '-8%', width: '26%', height: '26%', borderRadius: '50%',
                      border: '2.5px solid #22d3ee', background: 'rgba(34,211,238,0.18)',
                      boxShadow: '0 0 0 5px rgba(34,211,238,0.2), 0 0 24px #22d3ee',
                    }}
                  />
                )}
              </div>
              <motion.div
                animate={{ opacity: phase === 'opening' ? 0 : dropped ? 0.2 : 1 }}
                style={{ marginTop: '1.8vh', fontSize: 'clamp(12px, 1.15vw, 19px)', letterSpacing: '0.1em', color: chosen ? ORANGE : 'var(--hud-ink)' }}
              >
                {brandName(brand)}
              </motion.div>
              <div className="hud-num" style={{ height: '2.4vh', marginTop: 4, fontSize: 'clamp(9px, 0.75vw, 12px)', letterSpacing: '0.3em', color: chosen ? ORANGE : 'var(--accent-hex)' }}>
                {phase === 'opening' ? '' : chosen ? 'OPENING' : isActive && phase === 'browse' ? 'LOOKING…' : ''}
              </div>
            </motion.div>
          );
        })}
      </div>

    </motion.div>
  );
}
