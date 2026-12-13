'use client';

/**
 * Boot sequence.
 *
 *   0.25s  particles spiral in out of the dark and gather into a ring
 *   1.75s  the ring ignites: flash, shockwave, the Voice Core assembles, the
 *          grid opens outward from it, boot lines type
 *   2.5s   J.A.R.V.I.S. online
 *   3.1s   hand-off: the overlay clears and the real core builds each widget
 *          with particle streams (see HUDModule), one tick per panel
 *
 * The core drawn here is the same component, at the same size, as the real
 * one underneath, so the swap is invisible.
 */

import { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import Image from 'next/image';
import { sfx } from '../lib/sfx';
import { VoiceCoreVisualizer } from './visualizers/VoiceCoreVisualizer';

type Phase = 'black' | 'converge' | 'ignite' | 'handoff';

const BOOT_LINES = [
  'Initializing neural interface',
  'Loading environmental sensors',
  'Calibrating threat assessment',
  'Establishing secure uplink',
  'J.A.R.V.I.S. online',
];

const CONVERGE_AT = 250;
const IGNITE_AT = 1750;
const LINE_STEP = 150;
const ONLINE_AT = IGNITE_AT + 150 + (BOOT_LINES.length - 1) * LINE_STEP;
const HANDOFF_AT = 3100;
const DONE_AT = 3650;
const FFT_SILENT = new Array(64).fill(0);
const TAU = Math.PI * 2;

interface Mote { r0: number; a0: number; a1: number; delay: number; travel: number; size: number; drift: number }

export function IntroAnimation({
  onComplete,
  onFadeStart,
  onWidgetsCovering,
}: {
  onComplete: () => void;
  onFadeStart?: () => void;
  /** Fired at hand-off, when the HUD should start building. Kept for callers that gate the HUD separately. */
  onWidgetsCovering?: () => void;
}) {
  const reduce = useReducedMotion();
  const [phase, setPhase] = useState<Phase>('black');
  const [visible, setVisible] = useState(true);
  // Only ever mounted on the client (after the boot check), so reading storage here is safe.
  const [logoSrc] = useState(() => {
    try {
      const stored = typeof window !== 'undefined' ? localStorage.getItem('jarvis_settings') : null;
      if (stored && JSON.parse(stored).logo === 'logo2') return '/assets/logo2.png';
    } catch { /* default logo */ }
    return '/assets/logo.png';
  });
  const [boot, setBoot] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const callbacks = useRef({ onComplete, onFadeStart, onWidgetsCovering });
  useEffect(() => { callbacks.current = { onComplete, onFadeStart, onWidgetsCovering }; });

  // ── Timeline and sound ──
  useEffect(() => {
    // With reduced motion there is nothing to gather: show the core and hand over.
    const ignite = reduce ? 200 : IGNITE_AT;
    const shift = ignite - IGNITE_AT;
    const timers: ReturnType<typeof setTimeout>[] = [
      setTimeout(() => { sfx('bass_swell', 0.7); sfx('boot_bed', 0.8); }, 0),
      setTimeout(() => setPhase('converge'), CONVERGE_AT),
      setTimeout(() => sfx('hud_chatter', 0.7), 450),
      setTimeout(() => { setPhase('ignite'); sfx('intro2', 1); }, ignite),
      setTimeout(() => sfx('intro_space', 0.6), ignite + 450),
      setTimeout(() => sfx('online', 0.8), ONLINE_AT + shift),
      setTimeout(() => {
        setPhase('handoff');
        callbacks.current.onWidgetsCovering?.();
        callbacks.current.onFadeStart?.();
      }, HANDOFF_AT + shift),
      setTimeout(() => setVisible(false), DONE_AT + shift - 50),
      setTimeout(() => callbacks.current.onComplete(), DONE_AT + shift),
    ];
    return () => timers.forEach(clearTimeout);
  }, [reduce]);

  // ── The core assembles over ~0.9s once ignited ──
  useEffect(() => {
    if (phase !== 'ignite') return;
    let raf = 0;
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / 900);
      setBoot(1 - Math.pow(1 - t, 3));
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [phase]);

  // ── Particles: gather into the ring, then blow outward on ignition ──
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx || reduce) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let w = 0, h = 0;
    const resize = () => {
      w = window.innerWidth; h = window.innerHeight;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    };
    resize();
    window.addEventListener('resize', resize);

    const rgb = getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb').trim() || '34, 211, 238';
    const far = Math.hypot(window.innerWidth, window.innerHeight) / 2;
    const motes: Mote[] = Array.from({ length: 440 }, () => {
      const a1 = Math.random() * TAU;
      return {
        r0: far * (0.55 + Math.random() * 0.6),
        a0: a1 - (1.4 + Math.random() * 1.6),       // swirl in from behind the landing angle
        a1,
        delay: Math.random() * 700,
        travel: 700 + Math.random() * 450,
        size: 0.8 + Math.random() * 1.4,
        drift: (Math.random() - 0.5) * 0.5,
      };
    });

    const start = performance.now();
    let raf = 0;
    const frame = (now: number) => {
      const t = now - start;
      const cx = w / 2, cy = h / 2;
      const core = Math.min(w * 0.8, 500) / 2;
      const ring = core * 0.675;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'lighter';

      const since = t - IGNITE_AT;           // ms since ignition (negative before)
      for (const m of motes) {
        let r: number, a: number, alpha: number;
        if (since < 0) {
          const p = (t - CONVERGE_AT - m.delay) / m.travel;
          if (p <= 0) continue;
          if (p < 1) {
            const e = 1 - Math.pow(1 - p, 3);
            r = m.r0 + (ring - m.r0) * e;
            a = m.a0 + (m.a1 - m.a0) * e;
            alpha = Math.min(1, p * 3);
          } else {
            // Landed: circle the ring, tightening as ignition nears.
            const orbit = (t - CONVERGE_AT - m.delay - m.travel) / 1000;
            r = ring + Math.sin(orbit * 9 + m.a1 * 5) * 3;
            a = m.a1 + orbit * (1.2 + m.drift);
            alpha = 1;
          }
        } else {
          // Ignition: thrown outward, fading.
          const p = since / 620;
          if (p >= 1) continue;
          const orbit = (IGNITE_AT - CONVERGE_AT - m.delay - m.travel) / 1000;
          a = m.a1 + Math.max(0, orbit) * (1.2 + m.drift) + p * 0.5;
          r = ring + (1 - Math.pow(1 - p, 2)) * core * (0.5 + m.size * 0.35);
          alpha = 1 - p;
        }
        const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
        ctx.fillStyle = `rgba(${rgb},${(alpha * 0.2).toFixed(3)})`;
        ctx.beginPath(); ctx.arc(x, y, m.size * 3.4, 0, TAU); ctx.fill();
        ctx.fillStyle = `rgba(${rgb},${alpha.toFixed(3)})`;
        ctx.beginPath(); ctx.arc(x, y, m.size, 0, TAU); ctx.fill();
      }

      if (since >= 0) {
        // Flash
        const f = 1 - since / 320;
        if (f > 0) {
          const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, core * 1.6);
          g.addColorStop(0, `rgba(255,255,255,${(f * 0.55).toFixed(3)})`);
          g.addColorStop(0.35, `rgba(${rgb},${(f * 0.4).toFixed(3)})`);
          g.addColorStop(1, `rgba(${rgb},0)`);
          ctx.fillStyle = g;
          ctx.beginPath(); ctx.arc(cx, cy, core * 1.6, 0, TAU); ctx.fill();
        }
        // Two shockwaves out to the screen edge
        for (const lag of [0, 140]) {
          const p = (since - lag) / 800;
          if (p <= 0 || p >= 1) continue;
          const e = 1 - Math.pow(1 - p, 3);
          ctx.strokeStyle = `rgba(${rgb},${((1 - p) * 0.75).toFixed(3)})`;
          ctx.lineWidth = 2.5 * (1 - p) + 0.5;
          ctx.beginPath(); ctx.arc(cx, cy, ring + e * (far - ring), 0, TAU); ctx.stroke();
        }
      }

      if (since < 900) raf = requestAnimationFrame(frame);
      else ctx.clearRect(0, 0, w, h);
    };
    raf = requestAnimationFrame(frame);
    return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', resize); };
  }, [reduce]);

  const lit = phase === 'ignite' || phase === 'handoff';
  const leaving = phase === 'handoff';

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          key="intro"
          className="fixed inset-0 z-[9999] overflow-hidden"
          style={{ pointerEvents: leaving ? 'none' : 'auto' }}
          initial={{ backgroundColor: 'rgba(0,0,0,1)' }}
          animate={{ backgroundColor: leaving ? 'rgba(0,0,0,0)' : 'rgba(0,0,0,1)' }}
          exit={{ opacity: 1, transition: { duration: 0 } }}
          transition={{ duration: 0.4, ease: 'easeOut' }}
        >
          {/* Grid opens outward from the core */}
          {lit && (
            <motion.div
              className="absolute inset-0"
              style={{
                backgroundImage:
                  'linear-gradient(rgba(var(--accent-rgb),0.07) 1px, transparent 1px), linear-gradient(90deg, rgba(var(--accent-rgb),0.07) 1px, transparent 1px)',
                backgroundSize: '48px 48px',
                backgroundPosition: 'center',
              }}
              initial={{ clipPath: 'circle(0% at 50% 50%)', opacity: 1 }}
              animate={{ clipPath: 'circle(120% at 50% 50%)', opacity: leaving ? 0 : 1 }}
              transition={{ clipPath: { duration: reduce ? 0 : 0.9, ease: [0.2, 0.7, 0.2, 1] }, opacity: { duration: 0.35 } }}
            />
          )}

          <canvas ref={canvasRef} aria-hidden className="absolute inset-0 h-full w-full" />

          {/* The core — same box as the real one: w-[80vw] max-w-[500px] aspect-square */}
          {lit && (
            <motion.div
              className="absolute inset-0 flex items-center justify-center"
              animate={{ opacity: leaving ? 0 : 1 }}
              transition={{ duration: 0.3, delay: leaving ? 0.1 : 0 }}
            >
              <div className="relative flex items-center justify-center" style={{ width: 'min(80vw, 500px)', height: 'min(80vw, 500px)' }}>
                <VoiceCoreVisualizer fftData={FFT_SILENT} status="active" boot={boot} />
                <motion.div
                  className="relative z-10"
                  style={{ width: '55%', height: '55%' }}
                  initial={{ opacity: 0, scale: 0.86, filter: 'blur(10px) brightness(2.4)' }}
                  animate={{ opacity: [0, 1, 0.35, 1], scale: 1, filter: 'blur(0px) brightness(1)' }}
                  transition={{ delay: reduce ? 0 : 0.35, duration: reduce ? 0 : 0.5, times: [0, 0.45, 0.6, 1] }}
                >
                  <Image src={logoSrc} alt="Jarvis" fill className="object-contain" draggable={false} priority />
                </motion.div>

                <div className="jv-readout absolute left-1/2 -translate-x-1/2 whitespace-nowrap" style={{ bottom: -44, color: 'rgba(var(--accent-rgb),0.9)' }}>
                  Core {String(Math.round(boot * 100)).padStart(3, '0')}%
                </div>
              </div>
            </motion.div>
          )}

          {/* Boot log */}
          {lit && (
            <motion.div
              className="absolute bottom-10 space-y-1.5"
              style={{ left: 'calc(var(--chrome-left, 0px) + 40px)' }}
              animate={{ opacity: leaving ? 0 : 1 }}
              transition={{ duration: 0.25 }}
            >
              {BOOT_LINES.map((line, i) => {
                const last = i === BOOT_LINES.length - 1;
                return (
                  <motion.p
                    key={line}
                    className="jv-readout flex items-center gap-2"
                    style={last ? { color: 'rgb(var(--accent-rgb))', textShadow: '0 0 12px rgba(var(--accent-rgb),0.7)' } : undefined}
                    initial={{ opacity: 0, x: -12 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ delay: reduce ? 0 : (150 + i * LINE_STEP) / 1000, duration: 0.2 }}
                  >
                    <span
                      className="inline-block h-1.5 w-1.5"
                      style={{ background: 'rgb(var(--accent-rgb))', clipPath: 'polygon(50% 0, 100% 50%, 50% 100%, 0 50%)' }}
                    />
                    {line}
                  </motion.p>
                );
              })}
            </motion.div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
