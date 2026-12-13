'use client';

/**
 * What the core shows while Jarvis's voice engine is getting ready: on a first
 * launch it has models to fetch, and that can take a few minutes. Rather than
 * sit on "Connecting" (or borrow a different voice for the session), the core
 * assembles itself: rings spin up, a scanner sweeps, and one segment locks in
 * for each stage that completes.
 */

import { motion, useReducedMotion } from 'framer-motion';
import type { VoiceSetupState } from '../lib/localSpeech';

type Phase = VoiceSetupState['phase'];

/** The stages in order. Each gets one segment of the ring. */
const STAGES: Array<{ id: string; label: string }> = [
  { id: 'install', label: 'Engine' },
  { id: 'start', label: 'Start-up' },
  { id: 'voice', label: 'Voice' },
  { id: 'ears', label: 'Hearing' },
];

/** Which stage is in progress, from the phase and what the engine says it is doing. */
function stageIndex(phase: Phase, detail = ''): number {
  if (phase === 'installing') return 0;
  if (phase === 'starting') return 1;
  if (phase === 'loading') return /speech recognition|whisper|hearing|ears/i.test(detail) ? 3 : 2;
  return 1;
}

function arc(cx: number, cy: number, r: number, from: number, to: number): string {
  const point = (deg: number) => {
    const rad = ((deg - 90) * Math.PI) / 180;
    return `${(cx + r * Math.cos(rad)).toFixed(2)} ${(cy + r * Math.sin(rad)).toFixed(2)}`;
  };
  return `M ${point(from)} A ${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${point(to)}`;
}

export function VoiceSetupRing({ phase, detail }: { phase: Phase; detail?: string }) {
  const still = useReducedMotion();
  const at = stageIndex(phase, detail);
  const spin = (seconds: number, reverse = false) =>
    still ? {} : { animate: { rotate: reverse ? -360 : 360 }, transition: { duration: seconds, repeat: Infinity, ease: 'linear' as const } };
  const span = 360 / STAGES.length;
  const gap = 8;

  return (
    <motion.div
      aria-hidden
      className="pointer-events-none absolute inset-[-7%] z-20"
      initial={{ opacity: 0, scale: 0.92 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 1.06 }}
      transition={{ duration: 0.5, ease: [0.2, 0.8, 0.2, 1] }}
    >
      <svg viewBox="0 0 200 200" className="h-full w-full" style={{ overflow: 'visible' }}>
        <defs>
          <linearGradient id="jv-setup-sweep" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stopColor="rgb(var(--accent-rgb))" stopOpacity="0" />
            <stop offset="1" stopColor="rgb(var(--accent-rgb))" stopOpacity="0.95" />
          </linearGradient>
        </defs>

        {/* Outer scaffold: a dashed ring turning slowly */}
        <motion.g style={{ transformOrigin: '100px 100px' }} {...spin(38)}>
          <circle cx="100" cy="100" r="98" fill="none" stroke="rgba(var(--accent-rgb),0.28)" strokeWidth="0.5" strokeDasharray="1.5 5" />
        </motion.g>

        {/* One segment per stage: dim when ahead, solid when done, breathing when in progress */}
        {STAGES.map((stage, i) => {
          const from = i * span + gap / 2;
          const to = (i + 1) * span - gap / 2;
          const done = i < at;
          const current = i === at;
          return (
            <motion.path
              key={stage.id}
              d={arc(100, 100, 92, from, to)}
              fill="none"
              strokeLinecap="round"
              stroke="rgb(var(--accent-rgb))"
              strokeWidth={current ? 2.4 : 1.6}
              style={{ filter: done || current ? 'drop-shadow(0 0 4px rgba(var(--accent-rgb),0.9))' : undefined }}
              initial={false}
              animate={{ opacity: done ? 0.95 : current ? (still ? 0.8 : [0.35, 1, 0.35]) : 0.14 }}
              transition={current && !still ? { duration: 1.6, repeat: Infinity, ease: 'easeInOut' } : { duration: 0.4 }}
            />
          );
        })}

        {/* Scanner: a bright arc sweeping round, counter to the scaffold */}
        <motion.g style={{ transformOrigin: '100px 100px' }} {...spin(2.6, true)}>
          <path d={arc(100, 100, 85, 0, 70)} fill="none" stroke="url(#jv-setup-sweep)" strokeWidth="1.4" strokeLinecap="round" />
        </motion.g>
        <motion.g style={{ transformOrigin: '100px 100px' }} {...spin(4.2)}>
          <path d={arc(100, 100, 80, 180, 215)} fill="none" stroke="rgba(var(--accent-rgb),0.6)" strokeWidth="0.9" strokeLinecap="round" />
          <circle cx="100" cy="20" r="1.6" fill="rgb(var(--accent-rgb))" style={{ filter: 'drop-shadow(0 0 4px rgb(var(--accent-rgb)))' }} />
        </motion.g>

        {/* Parts arriving: three motes spiralling in toward the core */}
        {!still && [0, 1, 2].map((i) => (
          <motion.circle
            key={i}
            r="1.3"
            fill="rgb(var(--accent-rgb))"
            initial={{ cx: 100, cy: 4, opacity: 0 }}
            animate={{
              cx: [100 + 96 * Math.cos(i * 2.1), 100 + 60 * Math.cos(i * 2.1 + 1.6), 100],
              cy: [100 + 96 * Math.sin(i * 2.1), 100 + 60 * Math.sin(i * 2.1 + 1.6), 100],
              opacity: [0, 0.9, 0],
            }}
            transition={{ duration: 2.4, repeat: Infinity, delay: i * 0.8, ease: 'easeIn' }}
          />
        ))}
      </svg>
    </motion.div>
  );
}

const TITLE: Record<Phase, string> = {
  installing: 'Installing voice engine',
  starting: 'Starting voice engine',
  loading: 'Loading voice',
  ready: 'Voice ready',
  unavailable: 'Voice engine unavailable',
};

/** The words under the status button while the voice engine gets ready. */
export function VoiceSetupReadout({ state }: { state: VoiceSetupState }) {
  const at = stageIndex(state.phase, state.detail);
  return (
    <span className="block" role="status" aria-live="polite">
      <span style={{ color: 'rgb(var(--accent-rgb))' }}>{TITLE[state.phase]}</span>
      <span className="mt-1 block text-[11px] normal-case tracking-normal" style={{ color: 'var(--jv-faint)' }}>
        {state.detail}
      </span>
      <span className="mt-2 flex items-center justify-center gap-3" aria-hidden>
        {STAGES.map((stage, i) => (
          <span key={stage.id} className="flex items-center gap-1.5 text-[9.5px]" style={{ opacity: i <= at ? 1 : 0.35 }}>
            <span
              className={i === at ? 'animate-pulse' : undefined}
              style={{
                width: 6, height: 6, transform: 'rotate(45deg)',
                background: i <= at ? 'rgb(var(--accent-rgb))' : 'transparent',
                border: '1px solid rgb(var(--accent-rgb))',
                boxShadow: i === at ? '0 0 8px rgba(var(--accent-rgb),0.9)' : undefined,
              }}
            />
            {stage.label}
          </span>
        ))}
      </span>
      <span className="mt-2 block text-[10px] normal-case tracking-normal" style={{ color: 'var(--jv-faint)', opacity: 0.8 }}>
        One time only. Jarvis will speak as soon as this finishes.
      </span>
    </span>
  );
}
