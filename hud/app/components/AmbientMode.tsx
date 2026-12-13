'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, animate, motion, useMotionTemplate, useMotionValue } from 'framer-motion';
import { sfx } from '../lib/sfx';

function readAmbientConfig(): { autoMinutes: number } {
  try {
    const raw = localStorage.getItem('jarvis_settings');
    if (!raw) return { autoMinutes: 0 };
    const s = JSON.parse(raw) as { ambientAutoMinutes?: number };
    return { autoMinutes: s.ambientAutoMinutes ?? 0 };
  } catch {
    return { autoMinutes: 0 };
  }
}

/**
 * Screensaver-style standby view: dimmed screen, oversized clock inside a
 * slow-breathing reactor ring. Enters via the jarvis:ambient event (radial
 * nav, palette, voice) or automatically after the configured idle timeout.
 *
 * Any input wakes it, and so does a voice: it wakes the moment the voice
 * session hears someone start speaking, without waiting for the words to be
 * understood. Waking is an animation, not a fade:
 * the ring spins up and tightens, the clock lifts away, and the black opens
 * outward from the middle onto Jarvis. The page is told (AMBIENT_STATE_EVENT)
 * so the HUD widgets can fold in again as it opens.
 */

/** Fired by the voice session the moment it hears someone start to speak. */
export const SPEECH_START_EVENT = 'jarvis:speech-start';

/** Fired with { active } whenever standby starts or has finished waking. */
export const AMBIENT_STATE_EVENT = 'jarvis:ambient-state';

/** How long the wake animation runs before standby is gone. */
const WAKE_MS = 950;
/** The widgets start folding in this far into the wake, as the black opens. */
const WIDGETS_AT_MS = 380;
/** Standby ignores speech for this long after it starts, so the room settles. */
const LISTEN_AFTER_MS = 900;
export function AmbientMode() {
  const [active, setActive] = useState(false);
  const [waking, setWaking] = useState(false);
  const [time, setTime] = useState<Date | null>(null);
  const state = useRef({ active: false, waking: false });
  // The hole in the black that opens onto Jarvis, in vmax.
  const hole = useMotionValue(0);
  const mask = useMotionTemplate`radial-gradient(circle at 50% 50%, transparent ${hole}vmax, #000 calc(${hole}vmax + 7vmax))`;

  const sleep = useCallback(() => {
    hole.set(0);
    state.current = { active: true, waking: false };
    setWaking(false);
    setTime(new Date());
    setActive(true);
    window.dispatchEvent(new CustomEvent(AMBIENT_STATE_EVENT, { detail: { active: true } }));
  }, [hole]);

  const wake = useCallback(() => {
    if (!state.current.active || state.current.waking) return;
    state.current.waking = true;
    setWaking(true);
    sfx('power_up', 0.9);
    animate(hole, 110, { duration: (WAKE_MS - 250) / 1000, delay: 0.25, ease: [0.5, 0, 0.2, 1] });
    window.setTimeout(() => {
      // The widgets rebuild while the black is still opening over them.
      window.dispatchEvent(new CustomEvent(AMBIENT_STATE_EVENT, { detail: { active: false } }));
    }, WIDGETS_AT_MS);
    window.setTimeout(() => {
      state.current = { active: false, waking: false };
      setActive(false);
      setWaking(false);
      sfx('online', 0.7);
    }, WAKE_MS);
  }, [hole]);

  useEffect(() => {
    window.addEventListener('jarvis:ambient', sleep);
    window.addEventListener('jarvis:ambient-exit', wake);
    return () => {
      window.removeEventListener('jarvis:ambient', sleep);
      window.removeEventListener('jarvis:ambient-exit', wake);
    };
  }, [sleep, wake]);

  // A voice wakes it. The voice session already reports the instant it hears
  // someone start to speak, so standby listens for that and for nothing else.
  // It must NOT open the microphone itself: a second listener on the same
  // microphone, opened and closed around the moment of waking, disturbs the
  // audio the voice session is hearing. The first words after standby then
  // arrive garbled, no scripted cue matches them, and the reply goes the slow
  // way round through the model.
  useEffect(() => {
    if (!active) return;
    let armed = false;
    const armTimer = window.setTimeout(() => { armed = true; }, LISTEN_AFTER_MS);
    const onSpeech = () => { if (armed) wake(); };
    // Whatever Jarvis himself has heard also counts.
    const onHeard = (e: Event) => {
      if ((e as CustomEvent<{ role?: string }>).detail?.role === 'user') wake();
    };
    window.addEventListener(SPEECH_START_EVENT, onSpeech);
    window.addEventListener('jarvis:transcript', onHeard);
    return () => {
      window.clearTimeout(armTimer);
      window.removeEventListener(SPEECH_START_EVENT, onSpeech);
      window.removeEventListener('jarvis:transcript', onHeard);
    };
  }, [active, wake]);

  // Idle auto-entry
  useEffect(() => {
    let idleTimer: number | null = null;
    const arm = () => {
      if (idleTimer) window.clearTimeout(idleTimer);
      const { autoMinutes } = readAmbientConfig();
      if (!autoMinutes || autoMinutes <= 0) return;
      idleTimer = window.setTimeout(sleep, autoMinutes * 60_000);
    };
    const events: (keyof WindowEventMap)[] = ['pointermove', 'pointerdown', 'keydown', 'wheel'];
    events.forEach((ev) => window.addEventListener(ev, arm, { passive: true }));
    arm();
    return () => {
      if (idleTimer) window.clearTimeout(idleTimer);
      events.forEach((ev) => window.removeEventListener(ev, arm));
    };
  }, [active, sleep]);

  useEffect(() => {
    if (!active) return;
    const t = window.setInterval(() => setTime(new Date()), 1000);
    return () => window.clearInterval(t);
  }, [active]);

  // Any interaction exits (registered only while active, on a delay so the
  // triggering click doesn't immediately dismiss it)
  useEffect(() => {
    if (!active) return;
    let armed = false;
    const armTimer = window.setTimeout(() => { armed = true; }, 400);
    const exit = () => { if (armed) wake(); };
    const events: (keyof WindowEventMap)[] = ['pointerdown', 'keydown', 'wheel', 'pointermove'];
    events.forEach((ev) => window.addEventListener(ev, exit, { passive: true }));
    return () => {
      window.clearTimeout(armTimer);
      events.forEach((ev) => window.removeEventListener(ev, exit));
    };
  }, [active, wake]);

  const hours = time ? time.getHours().toString().padStart(2, '0') : '00';
  const minutes = time ? time.getMinutes().toString().padStart(2, '0') : '00';

  return (
    <AnimatePresence>
      {active && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.12 } }}
          transition={{ duration: 1.2 }}
          className="fixed inset-0 z-[85] flex items-center justify-center cursor-none"
          style={{ pointerEvents: waking ? 'none' : 'auto' }}
        >
          {/* The black. On waking a hole opens in it from the middle. */}
          <motion.div className="absolute inset-0 bg-black" style={{ maskImage: mask, WebkitMaskImage: mask }} />

          {/* Breathing reactor ring. On waking it spins up, tightens and flares. */}
          <motion.svg
            viewBox="0 0 100 100"
            className="absolute w-[70vmin] h-[70vmin]"
            animate={
              waking
                ? { opacity: [0.5, 1, 0], scale: [1, 0.42, 1.9], rotate: [0, 200, 320] }
                : { opacity: [0.25, 0.5, 0.25], scale: [1, 1.02, 1], rotate: 0 }
            }
            transition={
              waking
                ? { duration: WAKE_MS / 1000, times: [0, 0.38, 1], ease: 'easeInOut' }
                : { duration: 6, repeat: Infinity, ease: 'easeInOut' }
            }
            style={{ filter: waking ? 'drop-shadow(0 0 18px var(--accent-hex, #22d3ee))' : undefined }}
          >
            <g style={{ transformOrigin: '50% 50%' }} className="animate-[spin_90s_linear_infinite]">
              {Array.from({ length: 60 }, (_, i) => (
                <rect key={i} x="49.75" y="4" width="0.5" height="2.5"
                  fill="var(--accent-hex, #22d3ee)" opacity="0.6"
                  transform={`rotate(${i * 6} 50 50)`} />
              ))}
            </g>
            <circle cx="50" cy="50" r="41" fill="none" stroke="var(--accent-hex, #22d3ee)" strokeOpacity={waking ? 0.9 : 0.3} strokeWidth={waking ? 0.6 : 0.25} />
          </motion.svg>

          {/* A flash at the middle as it comes on */}
          {waking && (
            <motion.div
              className="absolute rounded-full pointer-events-none"
              initial={{ opacity: 0, scale: 0.2 }}
              animate={{ opacity: [0, 0.9, 0], scale: [0.2, 1, 3.2] }}
              transition={{ duration: WAKE_MS / 1000, times: [0, 0.35, 1], ease: 'easeOut' }}
              style={{ width: '34vmin', height: '34vmin', background: 'radial-gradient(circle, #fff 0%, rgba(var(--accent-rgb, 34, 211, 238), 0.7) 30%, transparent 68%)' }}
            />
          )}

          <motion.div
            className="relative flex flex-col items-center pointer-events-none"
            animate={waking ? { opacity: 0, scale: 1.25, y: -30, filter: 'blur(10px)' } : { opacity: 1, scale: 1, y: 0, filter: 'blur(0px)' }}
            transition={{ duration: waking ? 0.3 : 0.6 }}
          >
            <div className="font-mono font-bold text-white tracking-wider" style={{ fontSize: 'min(18vw, 160px)', textShadow: '0 0 40px rgba(var(--accent-rgb, 34, 211, 238), 0.35)' }}>
              {hours}:{minutes}
            </div>
            <div className="font-mono text-[12px] uppercase tracking-[0.5em] text-white/30 mt-2">
              {time?.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}
            </div>
            <div className="font-mono text-[9px] uppercase tracking-[0.4em] mt-8" style={{ color: 'rgba(var(--accent-rgb, 34, 211, 238), 0.4)' }}>
              Standby — systems nominal
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
