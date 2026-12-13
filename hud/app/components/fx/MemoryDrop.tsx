'use client';

/**
 * What the screen does while something is being handed to Jarvis.
 *
 * There are two places to let go. Over the core, the file goes into his memory
 * and nowhere else: rings close in on the core and a line pulls the file
 * toward it. Anywhere else, the file is also placed on the dashboard: a panel
 * outline tracks the pointer where the card will land. The two look nothing
 * alike on purpose, so it is clear which is about to happen before letting go.
 *
 * DropField is drawn while files are dragged in from outside the app.
 * MemoryIntake is always mounted: it lights the core when a card already on
 * the dashboard is dragged over it, and plays the moment something is taken in.
 */

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion, useTransform, type MotionValue } from 'framer-motion';
import { coreZone, MEMORY_ABSORB, MEMORY_HOVER } from '../../lib/memoryFiles';

export type DropZone = 'memory' | 'dashboard';

const ACCENT = 'rgb(var(--accent-rgb))';
const accent = (a: number) => `rgba(var(--accent-rgb), ${a})`;

/** Where the core is, kept current while the window changes. */
function useCoreZone(live: boolean) {
  const [zone, setZone] = useState<{ x: number; y: number; r: number } | null>(null);
  useEffect(() => {
    if (!live) return;
    const read = () => setZone(coreZone());
    read();
    window.addEventListener('resize', read);
    const timer = window.setInterval(read, 400);
    return () => {
      window.removeEventListener('resize', read);
      window.clearInterval(timer);
    };
  }, [live]);
  return live ? zone : null;
}

/** The rings that close in on the core: "this is going into memory". */
function IntakeRings({ zone, strong }: { zone: { x: number; y: number; r: number }; strong: boolean }) {
  const still = useReducedMotion();
  const { x, y, r } = zone;
  const spokes = Array.from({ length: 24 }, (_, i) => (i / 24) * Math.PI * 2);
  return (
    <g>
      <defs>
        <radialGradient id="jv-intake-glow">
          <stop offset="0%" stopColor={accent(strong ? 0.34 : 0.1)} />
          <stop offset="62%" stopColor={accent(strong ? 0.12 : 0.03)} />
          <stop offset="100%" stopColor={accent(0)} />
        </radialGradient>
      </defs>
      <circle cx={x} cy={y} r={r * 1.9} fill="url(#jv-intake-glow)" />

      {/* The edge of memory. Dashed and slow while it is only an offer; solid and bright when armed. */}
      <motion.circle
        cx={x} cy={y} r={r}
        fill="none"
        stroke={ACCENT}
        strokeWidth={strong ? 2.5 : 1.25}
        strokeDasharray={strong ? '0' : '3 9'}
        initial={false}
        animate={still ? { opacity: strong ? 1 : 0.5 } : { opacity: strong ? 1 : 0.5, rotate: 360 }}
        transition={still ? { duration: 0.2 } : { rotate: { duration: strong ? 9 : 26, ease: 'linear', repeat: Infinity }, opacity: { duration: 0.2 } }}
        style={{ filter: strong ? `drop-shadow(0 0 14px ${accent(0.9)})` : undefined }}
      />

      {strong && (
        <>
          {/* Rings falling inward. */}
          {!still && [0, 1, 2].map((i) => (
            <motion.circle
              key={i}
              cx={x} cy={y}
              fill="none"
              stroke={ACCENT}
              strokeWidth={1.5}
              initial={{ r: r * 2.1, opacity: 0 }}
              animate={{ r: [r * 2.1, r * 0.35], opacity: [0, 0.75, 0] }}
              transition={{ duration: 1.25, ease: [0.5, 0, 0.9, 0.4], repeat: Infinity, delay: i * 0.42, times: [0, 0.35, 1] }}
            />
          ))}
          {/* Streaks running down the spokes into the core. */}
          <motion.g
            initial={false}
            animate={still ? {} : { rotate: -360 }}
            transition={{ duration: 22, ease: 'linear', repeat: Infinity }}
          >
            {spokes.map((a, i) => {
              const far = r * (1.55 + (i % 3) * 0.14);
              const near = r * 1.08;
              return (
                <motion.line
                  key={i}
                  x1={x + Math.cos(a) * far} y1={y + Math.sin(a) * far}
                  x2={x + Math.cos(a) * near} y2={y + Math.sin(a) * near}
                  stroke={ACCENT}
                  strokeWidth={i % 2 ? 1 : 2}
                  strokeLinecap="round"
                  strokeDasharray="10 46"
                  initial={{ strokeDashoffset: 0, opacity: 0.2 }}
                  animate={still ? { opacity: 0.6 } : { strokeDashoffset: [-56, 0], opacity: [0.15, 0.85, 0.15] }}
                  transition={{ duration: 0.7 + (i % 4) * 0.12, ease: 'linear', repeat: Infinity, delay: (i % 5) * 0.09 }}
                />
              );
            })}
          </motion.g>
          {/* Four brackets that lock round the core. */}
          {[0, 1, 2, 3].map((i) => {
            const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
            const span = 0.34;
            const R = r * 1.2;
            const p = (t: number) => `${x + Math.cos(t) * R} ${y + Math.sin(t) * R}`;
            return (
              <motion.path
                key={i}
                d={`M ${p(a - span)} A ${R} ${R} 0 0 1 ${p(a + span)}`}
                fill="none"
                stroke={ACCENT}
                strokeWidth={3}
                strokeLinecap="round"
                initial={{ opacity: 0, scale: 1.5 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ type: 'spring', stiffness: 380, damping: 24, delay: i * 0.03 }}
                style={{ filter: `drop-shadow(0 0 8px ${accent(0.8)})` }}
              />
            );
          })}
        </>
      )}
    </g>
  );
}

function Caption({ x, y, title, line, bright }: { x: number; y: number; title: string; line: string; bright: boolean }) {
  return (
    <motion.div
      key={title}
      className="pointer-events-none fixed select-none text-center"
      style={{ left: x, top: y, x: '-50%', width: 340 }}
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -6 }}
      transition={{ duration: 0.16 }}
    >
      <div
        className="font-semibold uppercase"
        style={{
          fontFamily: 'var(--font-hud), system-ui, sans-serif',
          fontSize: 15, letterSpacing: '0.28em',
          color: bright ? '#fff' : 'var(--jv-mist)',
          textShadow: bright ? `0 0 18px ${accent(0.95)}` : 'none',
        }}
      >
        {title}
      </div>
      <div className="mt-1.5" style={{ fontSize: 12.5, color: 'var(--jv-mist)' }}>{line}</div>
    </motion.div>
  );
}

/** The whole-screen field shown while files are dragged in from outside. */
export function DropField({ zone, x, y, count }: { zone: DropZone; x: MotionValue<number>; y: MotionValue<number>; count: number }) {
  const still = useReducedMotion();
  const core = useCoreZone(true);
  const toMemory = zone === 'memory';
  const W = 268;
  const H = 172;
  const left = useTransform(x, (v) => v - W / 2);
  const top = useTransform(y, (v) => v - H / 2);
  const readout = useTransform([x, y], ([a, b]) => `X ${String(Math.round(a as number)).padStart(4, '0')}  Y ${String(Math.round(b as number)).padStart(4, '0')}`);
  const many = count > 1;
  const what = many ? `${count} files` : 'The file';

  return (
    <motion.div
      className="pointer-events-none fixed inset-0 z-[200]"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18 }}
    >
      <div
        className="absolute inset-0"
        style={{
          background: core
            ? `radial-gradient(circle at ${core.x}px ${core.y}px, rgba(2,5,11,${toMemory ? 0.2 : 0.5}) 0, rgba(2,5,11,0.78) ${Math.round(core.r * 3.2)}px)`
            : 'rgba(2,5,11,0.7)',
          backdropFilter: 'blur(3px)', WebkitBackdropFilter: 'blur(3px)',
          transition: 'background .2s',
        }}
      />

      <svg className="absolute inset-0 h-full w-full" aria-hidden>
        {core && <IntakeRings zone={core} strong={toMemory} />}

        {/* A line from the pointer to the core: the pull into memory. */}
        {core && toMemory && (
          <motion.line
            x1={x} y1={y} x2={core.x} y2={core.y}
            stroke={ACCENT} strokeWidth={1.5} strokeDasharray="4 8"
            initial={{ strokeDashoffset: 0, opacity: 0 }}
            animate={still ? { opacity: 0.7 } : { strokeDashoffset: [0, -24], opacity: 0.7 }}
            transition={{ strokeDashoffset: { duration: 0.35, ease: 'linear', repeat: Infinity }, opacity: { duration: 0.15 } }}
          />
        )}

        {/* Hairlines through the pointer: where on the dashboard it will land. */}
        {!toMemory && (
          <>
            <motion.line x1={x} x2={x} y1={0} y2="100%" stroke={accent(0.22)} strokeWidth={1} />
            <motion.line y1={y} y2={y} x1={0} x2="100%" stroke={accent(0.22)} strokeWidth={1} />
          </>
        )}
      </svg>

      {/* The outline of the card that is about to be placed. */}
      <AnimatePresence>
        {!toMemory && (
          <motion.div
            key="ghost"
            className="absolute"
            style={{ left, top, width: W, height: H }}
            initial={{ opacity: 0, scale: 1.25 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.5 }}
            transition={{ type: 'spring', stiffness: 420, damping: 30 }}
          >
            <div
              className="absolute inset-0 overflow-hidden"
              style={{
                background: `linear-gradient(180deg, ${accent(0.1)}, ${accent(0.03)})`,
                boxShadow: `inset 0 0 0 1px ${accent(0.35)}`,
                clipPath: 'polygon(14px 0, 100% 0, 100% calc(100% - 14px), calc(100% - 14px) 100%, 0 100%, 0 14px)',
              }}
            >
              <div className="absolute inset-x-0 top-0 h-7" style={{ background: accent(0.16), borderBottom: `1px solid ${accent(0.35)}` }} />
              {!still && (
                <motion.div
                  className="absolute inset-x-0 h-10"
                  style={{ background: `linear-gradient(180deg, transparent, ${accent(0.28)}, transparent)` }}
                  initial={{ top: -40 }}
                  animate={{ top: [-40, H] }}
                  transition={{ duration: 1.1, ease: 'linear', repeat: Infinity }}
                />
              )}
            </div>
            {/* Corner brackets. */}
            {[
              { left: -6, top: -6, borderLeft: 1, borderTop: 1 },
              { right: -6, top: -6, borderRight: 1, borderTop: 1 },
              { left: -6, bottom: -6, borderLeft: 1, borderBottom: 1 },
              { right: -6, bottom: -6, borderRight: 1, borderBottom: 1 },
            ].map((c, i) => (
              <span
                key={i}
                className="absolute h-4 w-4"
                style={{
                  left: c.left, right: c.right, top: c.top, bottom: c.bottom,
                  borderColor: '#fff', borderStyle: 'solid', borderWidth: 0,
                  borderLeftWidth: c.borderLeft ? 2 : 0, borderRightWidth: c.borderRight ? 2 : 0,
                  borderTopWidth: c.borderTop ? 2 : 0, borderBottomWidth: c.borderBottom ? 2 : 0,
                  filter: `drop-shadow(0 0 6px ${accent(0.9)})`,
                }}
              />
            ))}
            <motion.span
              className="absolute -bottom-6 left-0 font-mono"
              style={{ fontSize: 10, letterSpacing: '0.14em', color: accent(0.8) }}
            >
              {readout}
            </motion.span>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence mode="wait">
        {toMemory ? (
          core && (
            <Caption
              key="memory"
              x={core.x}
              y={Math.min(core.y + core.r * 1.5, window.innerHeight - 80)}
              title="Keep in memory"
              line={`${what} ${many ? 'go' : 'goes'} to Jarvis only. Nothing is added to the dashboard.`}
              bright
            />
          )
        ) : (
          <Caption
            key="dashboard"
            x={window.innerWidth / 2}
            y={core && core.y > window.innerHeight * 0.55 ? 56 : window.innerHeight - 96}
            title="Place on dashboard"
            line={`${what} ${many ? 'land' : 'lands'} here, and Jarvis keeps ${many ? 'them' : 'it'} too. Drop on the core for memory only.`}
            bright={false}
          />
        )}
      </AnimatePresence>
    </motion.div>
  );
}

interface Burst { id: number; x: number; y: number; count: number }

/**
 * Lights the core while a card from the dashboard is held over it, and plays
 * the moment anything is taken into memory: the file flies into the core and
 * a ring goes out from it.
 */
export function MemoryIntake() {
  const still = useReducedMotion();
  const [hover, setHover] = useState(false);
  const [bursts, setBursts] = useState<Burst[]>([]);
  const core = useCoreZone(hover || bursts.length > 0);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  useEffect(() => {
    const onHover = (e: Event) => setHover((e as CustomEvent<{ active: boolean }>).detail?.active === true);
    const onAbsorb = (e: Event) => {
      const d = (e as CustomEvent<{ x: number; y: number; count?: number }>).detail;
      if (!d) return;
      const id = Date.now() + Math.random();
      setBursts((prev) => [...prev, { id, x: d.x, y: d.y, count: Math.max(1, Math.min(d.count ?? 1, 6)) }]);
      window.setTimeout(() => setBursts((prev) => prev.filter((b) => b.id !== id)), 1400);
    };
    window.addEventListener(MEMORY_HOVER, onHover);
    window.addEventListener(MEMORY_ABSORB, onAbsorb);
    return () => {
      window.removeEventListener(MEMORY_HOVER, onHover);
      window.removeEventListener(MEMORY_ABSORB, onAbsorb);
    };
  }, []);

  if (!mounted || !core || (!hover && !bursts.length)) return null;

  return createPortal(
    <div className="pointer-events-none fixed inset-0 z-[190]">
      <svg className="absolute inset-0 h-full w-full" aria-hidden>
        {hover && <IntakeRings zone={core} strong />}
        {bursts.map((b) => (
          <g key={b.id}>
            {/* The ring that goes out once it is in. */}
            <motion.circle
              cx={core.x} cy={core.y}
              fill="none" stroke={ACCENT}
              initial={{ r: core.r * 0.3, opacity: 0, strokeWidth: 10 }}
              animate={{ r: [core.r * 0.3, core.r * 2.4], opacity: [0, 0.95, 0], strokeWidth: [10, 1] }}
              transition={{ duration: still ? 0.3 : 0.75, delay: still ? 0 : 0.38, ease: 'easeOut', times: [0, 0.2, 1] }}
            />
            <motion.circle
              cx={core.x} cy={core.y} r={core.r}
              fill={accent(0.28)}
              initial={{ opacity: 0 }}
              animate={{ opacity: [0, 1, 0] }}
              transition={{ duration: 0.55, delay: still ? 0 : 0.34 }}
            />
          </g>
        ))}
      </svg>

      {/* The files themselves, flying in. */}
      {!still && bursts.flatMap((b) =>
        Array.from({ length: b.count }, (_, i) => (
          <motion.div
            key={`${b.id}-${i}`}
            className="absolute"
            style={{
              left: 0, top: 0, width: 46, height: 58, marginLeft: -23, marginTop: -29,
              background: `linear-gradient(180deg, ${accent(0.55)}, ${accent(0.18)})`,
              boxShadow: `0 0 22px ${accent(0.9)}, inset 0 0 0 1px rgba(255,255,255,0.7)`,
              clipPath: 'polygon(0 0, 68% 0, 100% 26%, 100% 100%, 0 100%)',
            }}
            initial={{ x: b.x + i * 10, y: b.y + i * 8, scale: 1, opacity: 1, rotate: 0 }}
            animate={{ x: core.x, y: core.y, scale: 0.05, opacity: [1, 1, 0], rotate: 220 + i * 40 }}
            transition={{ duration: 0.46, delay: i * 0.05, ease: [0.6, 0, 0.9, 0.3] }}
          />
        )),
      )}

      <AnimatePresence>
        {hover && (
          <Caption
            key="hover"
            x={core.x}
            y={Math.min(core.y + core.r * 1.5, window.innerHeight - 80)}
            title="Keep in memory"
            line="Let go to take it off the dashboard. Jarvis keeps it."
            bright
          />
        )}
      </AnimatePresence>
    </div>,
    document.body,
  );
}
