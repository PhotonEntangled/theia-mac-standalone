'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { sfx } from '../lib/sfx';
import { AMBIENT_ICON, LOCK_ICON, PAGE_ITEMS } from './RadialNav';

interface OrbitItem {
  id: string;
  label: string;
  icon: React.ReactNode;
  /** Pages focus and swipe in; actions just run. */
  kind: 'page' | 'action';
}

const ITEMS: OrbitItem[] = [
  ...PAGE_ITEMS.filter((p) => p.page !== 'home').map((p) => ({ id: p.page, label: p.label, icon: p.icon, kind: 'page' as const })),
  { id: 'lock', label: 'Lock', icon: LOCK_ICON, kind: 'action' },
  { id: 'ambient', label: 'Ambient', icon: AMBIENT_ICON, kind: 'action' },
];

const ACCENT = 'var(--accent-hex, #22d3ee)';
const ACCENT_RGB = 'var(--accent-rgb, 34, 211, 238)';

/** How long the chosen page sits large in the rings before it swipes in. */
const FOCUS_MS = 650;

/**
 * Page navigation that blooms out of the Jarvis logo.
 *
 * Every page flies out from behind the reactor onto a ring around it. Picking
 * one pulls it into the centre of the rings, large, then the page swipes in and
 * Jarvis shrinks to the corner (the shell already animates that move).
 */
export function JarvisOrbitMenu({ anchor, onClose }: {
  /** The Jarvis core on screen; the ring is centred on it. */
  anchor: DOMRect;
  onClose: () => void;
}) {
  const [chosen, setChosen] = useState<OrbitItem | null>(null);
  const [swiping, setSwiping] = useState(false);
  const timers = useRef<number[]>([]);
  /** Set while this menu is the one navigating, so its own event does not close it early. */
  const navigatingRef = useRef(false);

  useEffect(() => {
    sfx('sfx_settings_open', 0.45);
    const t = timers.current;
    return () => t.forEach(clearTimeout);
  }, []);

  const close = useCallback(() => {
    if (chosen) return;
    sfx('app_close', 0.35);
    onClose();
  }, [chosen, onClose]);

  // Voice or the command palette can change page while the menu is open.
  useEffect(() => {
    const onNavigate = () => { if (!navigatingRef.current) onClose(); };
    window.addEventListener('jarvis:navigate', onNavigate);
    return () => window.removeEventListener('jarvis:navigate', onNavigate);
  }, [onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);

  const choose = (item: OrbitItem) => {
    if (chosen) return;
    if (item.kind === 'action') {
      sfx('select', 0.5);
      onClose();
      window.dispatchEvent(new CustomEvent(item.id === 'lock' ? 'jarvis:lock' : 'jarvis:ambient'));
      return;
    }
    sfx('select_confirm', 0.6);
    setChosen(item);
    timers.current.push(
      window.setTimeout(() => {
        sfx('slide2', 0.55);
        setSwiping(true);
        navigatingRef.current = true;
        window.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { page: item.id } }));
      }, FOCUS_MS),
      window.setTimeout(onClose, FOCUS_MS + 650),
    );
  };

  // Centre on the reactor, but keep the whole ring on screen whatever corner
  // Jarvis has been placed in.
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1440;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
  const core = Math.max(anchor.width, 160);
  const want = Math.max(core * 0.62 + 70, 230);
  const radius = Math.min(want, (Math.min(vw, vh) - 120) / 2);
  const pad = radius + 56;
  const cx = Math.min(Math.max(anchor.left + anchor.width / 2, pad), vw - pad);
  const cy = Math.min(Math.max(anchor.top + anchor.height / 2, pad), vh - pad);
  const count = ITEMS.length;

  return (
    <motion.div
      className="fixed inset-0 z-[64]"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.35 } }}
      onClick={close}
      style={{
        background: `radial-gradient(circle at ${cx}px ${cy}px, rgba(0,0,0,0.15) 0px, rgba(0,0,0,0.55) ${radius}px, rgba(0,0,0,0.85) ${radius * 2}px)`,
      }}
    >
      {/* Orbit track */}
      <motion.svg
        className="pointer-events-none absolute"
        style={{ left: cx - radius - 40, top: cy - radius - 40, width: (radius + 40) * 2, height: (radius + 40) * 2 }}
        viewBox={`0 0 ${(radius + 40) * 2} ${(radius + 40) * 2}`}
        initial={{ scale: 0.4, opacity: 0, rotate: -40 }}
        animate={chosen ? { scale: 0.6, opacity: 0 } : { scale: 1, opacity: 1, rotate: 0 }}
        transition={{ type: 'spring', stiffness: 140, damping: 20 }}
      >
        <g className="animate-[spin_60s_linear_infinite]" style={{ transformOrigin: '50% 50%' }}>
          <circle cx={radius + 40} cy={radius + 40} r={radius} fill="none" stroke={ACCENT} strokeOpacity={0.28}
            strokeWidth={1} strokeDasharray="2 7" />
        </g>
        <circle cx={radius + 40} cy={radius + 40} r={radius + 26} fill="none" stroke={ACCENT} strokeOpacity={0.1} strokeWidth={1} />
        {ITEMS.map((_, i) => {
          const a = (i / count) * Math.PI * 2 - Math.PI / 2;
          const r0 = core * 0.36;
          return (
            <motion.line
              key={i}
              x1={radius + 40 + Math.cos(a) * r0} y1={radius + 40 + Math.sin(a) * r0}
              x2={radius + 40 + Math.cos(a) * (radius - 30)} y2={radius + 40 + Math.sin(a) * (radius - 30)}
              stroke={ACCENT} strokeOpacity={0.18} strokeWidth={1}
              initial={{ pathLength: 0 }} animate={{ pathLength: 1 }}
              transition={{ delay: 0.12 + i * 0.02, duration: 0.35 }}
            />
          );
        })}
      </motion.svg>

      {/* Clicking the reactor itself closes the menu */}
      <button
        type="button"
        aria-label="Close navigation"
        className="absolute rounded-full"
        style={{ left: cx - core * 0.3, top: cy - core * 0.3, width: core * 0.6, height: core * 0.6 }}
        onClick={(e) => { e.stopPropagation(); close(); }}
      />

      {/* Pages flying out of the reactor */}
      {ITEMS.map((item, i) => {
        const a = (i / count) * Math.PI * 2 - Math.PI / 2;
        const x = Math.cos(a) * radius;
        const y = Math.sin(a) * radius;
        const isChosen = chosen?.id === item.id;
        const isAction = item.kind === 'action';
        return (
          <motion.button
            key={item.id}
            type="button"
            onClick={(e) => { e.stopPropagation(); choose(item); }}
            className="group absolute flex flex-col items-center gap-1.5"
            style={{ left: cx - 36, top: cy - 36, width: 72, zIndex: isChosen ? 5 : 1 }}
            initial={{ x: 0, y: 0, scale: 0.2, opacity: 0 }}
            animate={
              isChosen
                ? { x: 0, y: -10, scale: 2.5, opacity: 1 }
                : chosen
                ? { x: 0, y: 0, scale: 0, opacity: 0 }
                : { x, y, scale: 1, opacity: 1 }
            }
            exit={{ x: 0, y: 0, scale: 0.2, opacity: 0, transition: { duration: 0.25 } }}
            transition={
              chosen
                ? { type: 'spring', stiffness: 210, damping: 22 }
                : { type: 'spring', stiffness: 260, damping: 19, delay: 0.04 + i * 0.025 }
            }
            whileHover={chosen ? undefined : { scale: 1.12 }}
          >
            <span
              className="flex h-14 w-14 items-center justify-center rounded-full transition-colors"
              style={{
                color: ACCENT,
                background: isChosen ? `rgba(${ACCENT_RGB}, 0.14)` : 'rgba(0,0,0,0.72)',
                border: `1px ${isAction ? 'dashed' : 'solid'} rgba(${ACCENT_RGB}, ${isChosen ? 0.9 : 0.5})`,
                boxShadow: isChosen
                  ? `0 0 30px rgba(${ACCENT_RGB}, 0.6), inset 0 0 18px rgba(${ACCENT_RGB}, 0.25)`
                  : `0 0 12px rgba(${ACCENT_RGB}, 0.22)`,
              }}
            >
              {item.icon}
            </span>
            <span
              className="whitespace-nowrap font-mono text-[9px] uppercase tracking-widest transition-colors group-hover:text-white"
              style={{ color: isChosen ? ACCENT : 'rgba(255,255,255,0.55)' }}
            >
              {item.label}
            </span>
          </motion.button>
        );
      })}

      {/* The chosen page locks into the rings */}
      <AnimatePresence>
        {chosen && (
          <>
            {/* Eclipses the logo so the page owns the centre of the rings */}
            <motion.div
              key="eclipse"
              className="pointer-events-none absolute rounded-full"
              style={{
                left: cx - core * 0.34, top: cy - core * 0.34, width: core * 0.68, height: core * 0.68, zIndex: 3,
                background: 'radial-gradient(circle, rgba(2,14,22,0.98) 55%, rgba(0,0,0,0.92) 75%, transparent 100%)',
                boxShadow: `inset 0 0 40px rgba(${ACCENT_RGB}, 0.25)`,
              }}
              initial={{ scale: 0.3, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
            />
            {[0, 1].map((k) => (
              <motion.div
                key={`pulse-${k}`}
                className="pointer-events-none absolute rounded-full border"
                style={{ left: cx - 90, top: cy - 90, width: 180, height: 180, borderColor: `rgba(${ACCENT_RGB}, 0.6)` }}
                initial={{ scale: 0.5, opacity: 0.9 }}
                animate={{ scale: 2.4, opacity: 0 }}
                transition={{ delay: 0.1 + k * 0.22, duration: 0.9, ease: 'easeOut' }}
              />
            ))}
            <motion.div
              key="locked"
              className="pointer-events-none absolute text-center font-mono text-[10px] uppercase tracking-[0.5em]"
              style={{ left: cx - 150, top: cy + 92, width: 300, zIndex: 6, color: `rgba(${ACCENT_RGB}, 0.75)` }}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.2 }}
            >
              Opening
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* The swipe as the page comes in from the right */}
      {swiping && (
        <motion.div
          className="pointer-events-none absolute inset-y-0 w-[38vw]"
          style={{
            background: `linear-gradient(90deg, transparent, rgba(${ACCENT_RGB}, 0.35) 45%, rgba(255,255,255,0.5) 50%, rgba(${ACCENT_RGB}, 0.35) 55%, transparent)`,
            filter: 'blur(6px)',
          }}
          initial={{ left: '100vw' }}
          animate={{ left: '-40vw' }}
          transition={{ duration: 0.6, ease: [0.4, 0, 0.2, 1] }}
        />
      )}
    </motion.div>
  );
}
