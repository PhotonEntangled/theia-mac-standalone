'use client';

import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import Image from 'next/image';
import { CYAN, Eyebrow, Icon, PrimaryButton, Reactor, TypeLine } from './visuals';
import { playTourLine, type TourLine } from '../../lib/tourVoice';
import { afterLine, BEGIN_MAX_MS, BEGIN_MIN_MS, bootLine, HUD_BODY, VOICE_BODY } from '../../lib/tourScript';

/* ─────────────────────────────── Boot ──────────────────────────────── */

export function BootScene({ onBegin }: { onBegin: () => void }) {
  const [stage, setStage] = useState(0);
  const [hello] = useState(() => bootLine(new Date().getHours()));
  const [canBegin, setCanBegin] = useState(false);

  useEffect(() => {
    let gone = false;
    const timers = [
      window.setTimeout(() => setStage(1), 500),
      window.setTimeout(() => setStage(2), 2100),
      window.setTimeout(() => {
        setStage(3);
        // Begin waits for Jarvis to finish his first sentence, so pressing it cannot cut him off.
        void afterLine(playTourLine('boot'), BEGIN_MIN_MS, BEGIN_MAX_MS).then(() => { if (!gone) setCanBegin(true); });
      }, 3600),
    ];
    return () => { gone = true; timers.forEach(clearTimeout); };
  }, []);

  return (
    <div className="relative flex h-full w-full flex-col items-center justify-center">
      {stage === 0 && (
        <motion.div
          className="absolute inset-x-0 h-[2px]"
          style={{ background: `linear-gradient(90deg, transparent, ${CYAN}, transparent)`, boxShadow: '0 0 30px 8px rgba(var(--accent-rgb), 0.33)' }}
          initial={{ top: '0%' }}
          animate={{ top: '100%' }}
          transition={{ duration: 0.9, ease: 'easeIn' }}
        />
      )}

      <motion.div
        initial={{ opacity: 0, scale: 0.4, filter: 'blur(12px)' }}
        animate={stage >= 1 ? { opacity: 1, scale: 1, filter: 'blur(0px)' } : {}}
        transition={{ duration: 1.1, ease: [0.16, 1, 0.3, 1] }}
      >
        <Reactor size={300} intensity={stage >= 2 ? 1.3 : 0.7}>
          <Image src="/assets/logo2.png" alt="Jarvis" width={110} height={110} className="opacity-95" />
        </Reactor>
      </motion.div>

      <div className="mt-10 h-36 text-center">
        {stage >= 2 && (
          <>
            <motion.h1
              initial={{ opacity: 0, letterSpacing: '1.2em' }}
              animate={{ opacity: 1, letterSpacing: '0.45em' }}
              transition={{ duration: 1.2, ease: 'easeOut' }}
              className="font-mono text-4xl font-bold text-white"
              style={{ textShadow: '0 0 24px rgba(var(--accent-rgb), 0.53)' }}
            >
              J.A.R.V.I.S.
            </motion.h1>
            <div className="mt-3 font-mono text-xs uppercase tracking-[0.3em] text-[rgba(var(--accent-rgb),0.6)]">
              <TypeLine text="Just A Rather Very Intelligent System" delay={0.5} speed={0.02} />
            </div>
          </>
        )}
        {stage >= 3 && (
          <div className="mt-5 text-lg text-white/75">
            <TypeLine text={hello} speed={0.025} />
          </div>
        )}
      </div>

      <AnimatePresence>
        {canBegin && (
          <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}>
            <PrimaryButton onClick={onBegin}>Begin</PrimaryButton>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/* ─────────────────────────── Tour chapters ─────────────────────────── */

export interface Chapter {
  id: string;
  eyebrow: string;
  title: string;
  body: string;
  Visual: () => React.JSX.Element;
}

export const CHAPTERS: Chapter[] = [
  {
    id: 'voice',
    eyebrow: '01 · Voice',
    title: 'Just talk to him.',
    body: VOICE_BODY,
    Visual: VoiceVisual,
  },
  {
    id: 'hud',
    eyebrow: '02 · Heads-up display',
    title: 'Your world, at a glance.',
    body: HUD_BODY,
    Visual: HudVisual,
  },
  {
    id: 'nav',
    eyebrow: '03 · Navigation',
    title: 'Everything is one move away.',
    body: 'Tap Jarvis and every page blooms out around him. Press ⌘K to jump anywhere — or simply ask.',
    Visual: NavVisual,
  },
  {
    id: 'action',
    eyebrow: '04 · Action',
    title: 'He doesn’t just answer. He acts.',
    body: 'Jarvis controls your computer, searches the web, generates images, runs your smart home and drives your 3D printers.',
    Visual: ActionVisual,
  },
];

export function ChapterScene({ chapter }: { chapter: Chapter }) {
  const { Visual } = chapter;
  useEffect(() => {
    playTourLine(`chapter-${chapter.id}` as TourLine);
  }, [chapter.id]);
  return (
    <div className="grid h-full w-full grid-cols-1 items-center gap-10 px-10 md:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] md:px-20">
      <motion.div
        initial={{ opacity: 0, x: -30 }}
        animate={{ opacity: 1, x: 0 }}
        exit={{ opacity: 0, x: -30 }}
        transition={{ duration: 0.55, ease: [0.16, 1, 0.3, 1] }}
        className="max-w-md"
      >
        <Eyebrow>{chapter.eyebrow}</Eyebrow>
        <h2 className="text-4xl font-semibold leading-tight text-white md:text-5xl">{chapter.title}</h2>
        <p className="mt-5 text-base leading-relaxed text-white/55">{chapter.body}</p>
      </motion.div>
      <motion.div
        initial={{ opacity: 0, scale: 0.9 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.94 }}
        transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1] }}
        className="flex items-center justify-center"
      >
        <Visual />
      </motion.div>
    </div>
  );
}

/* Voice: a listening reactor with spoken requests cycling beneath it. */

const PHRASES = [
  'Jarvis, what’s the weather looking like?',
  'Set a timer for twelve minutes.',
  'Pull up my calendar for tomorrow.',
  'Start the print on the X1 Carbon.',
  'Turn the office lights to forty percent.',
];

function VoiceVisual() {
  const [i, setI] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => setI((n) => (n + 1) % PHRASES.length), 2800);
    return () => window.clearInterval(t);
  }, []);

  const bars = useMemo(
    () => Array.from({ length: 56 }, (_, k) => ({
      angle: (k / 56) * 360,
      dur: 0.5 + ((k * 37) % 50) / 60,
      delay: ((k * 13) % 20) / 25,
    })),
    [],
  );

  return (
    <div className="flex flex-col items-center gap-8">
      <div className="relative" style={{ width: 340, height: 340 }}>
        <style>{`@keyframes frBar { 0%,100% { transform: scaleY(0.25) } 50% { transform: scaleY(1) } }`}</style>
        {bars.map((b, k) => (
          <div
            key={k}
            className="absolute left-1/2 top-1/2"
            style={{ transform: `translate(-50%, -50%) rotate(${b.angle}deg) translateY(-158px)` }}
          >
            <div
              style={{
                width: 4,
                height: 22,
                borderRadius: 2,
                background: CYAN,
                opacity: 0.75,
                transformOrigin: 'bottom',
                animation: `frBar ${b.dur}s ease-in-out ${b.delay}s infinite`,
                boxShadow: `0 0 8px ${CYAN}`,
              }}
            />
          </div>
        ))}
        <div className="absolute inset-[30px] flex items-center justify-center">
          <Reactor size={280}>
            <Icon name="mic" size={46} color={CYAN} stroke={1.4} />
          </Reactor>
        </div>
      </div>
      <div className="relative h-14 w-[420px]">
        <AnimatePresence mode="wait">
          <motion.div
            key={i}
            initial={{ opacity: 0, y: 10, filter: 'blur(6px)' }}
            animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
            exit={{ opacity: 0, y: -10, filter: 'blur(6px)' }}
            transition={{ duration: 0.4 }}
            className="absolute inset-0 flex items-center justify-center gap-3 rounded-full border border-[rgba(var(--accent-rgb),0.25)] bg-[rgba(var(--accent-rgb),0.06)] px-5 text-sm text-[var(--jv-ink)]"
          >
            <span className="h-2 w-2 animate-pulse rounded-full bg-[rgb(var(--accent-rgb))]" />
            “{PHRASES[i]}”
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}

/* HUD: widgets materialise into place with live-looking data. */

function Panel({ title, index, children }: { title: string; index: number; children: React.ReactNode }) {
  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.6, y: 20, filter: 'blur(8px)' }}
      animate={{ opacity: 1, scale: 1, y: 0, filter: 'blur(0px)' }}
      transition={{ delay: 0.15 + index * 0.14, duration: 0.55, ease: [0.16, 1, 0.3, 1] }}
      className="jv-glass relative overflow-hidden p-4"
    >
      <motion.div
        className="absolute inset-x-0 top-0 h-px bg-[rgb(var(--accent-rgb))]"
        initial={{ scaleX: 0 }}
        animate={{ scaleX: 1 }}
        transition={{ delay: 0.3 + index * 0.14, duration: 0.5 }}
        style={{ transformOrigin: 'left', boxShadow: `0 0 10px ${CYAN}` }}
      />
      <div className="mb-2 font-mono text-[9px] uppercase tracking-[0.3em] text-[rgba(var(--accent-rgb),0.6)]">{title}</div>
      {children}
    </motion.div>
  );
}

function HudVisual() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(t);
  }, []);

  return (
    <div className="grid w-full max-w-[560px] grid-cols-3 gap-3">
      <Panel title="Local time" index={0}>
        <div className="font-mono text-2xl text-white">
          {now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          <span className="text-sm text-[rgba(var(--accent-rgb),0.7)]">:{String(now.getSeconds()).padStart(2, '0')}</span>
        </div>
      </Panel>
      <Panel title="Weather" index={1}>
        <div className="flex items-end gap-2">
          <span className="font-mono text-2xl text-white">72°</span>
          <span className="pb-1 text-xs text-white/50">Clear skies</span>
        </div>
      </Panel>
      <Panel title="Markets" index={2}>
        <svg viewBox="0 0 100 32" className="h-8 w-full">
          <motion.path
            d="M0 26 L12 22 L22 24 L34 15 L46 18 L58 10 L70 13 L82 6 L100 8"
            fill="none" stroke="var(--jv-ok)" strokeWidth="2"
            initial={{ pathLength: 0 }} animate={{ pathLength: 1 }}
            transition={{ delay: 0.8, duration: 1.4 }}
          />
        </svg>
        <div className="font-mono text-[10px] text-[var(--jv-ok)]">S&amp;P +1.24%</div>
      </Panel>
      <Panel title="Agenda" index={3}>
        <div className="space-y-1.5 text-[11px]">
          <div className="flex gap-2"><span className="font-mono text-[rgb(var(--accent-rgb))]">10:30</span><span className="text-white/70">Design review</span></div>
          <div className="flex gap-2"><span className="font-mono text-[rgb(var(--accent-rgb))]">14:00</span><span className="text-white/70">Ship v2.0</span></div>
        </div>
      </Panel>
      <Panel title="ISS tracker" index={4}>
        <div className="relative h-10 overflow-hidden rounded bg-[rgba(var(--accent-rgb),0.05)]">
          <svg viewBox="0 0 100 40" className="absolute inset-0 h-full w-full opacity-30">
            <path d="M0 20 Q25 4 50 20 T100 20" fill="none" stroke={CYAN} strokeWidth="0.8" strokeDasharray="2 2" />
          </svg>
          <motion.div
            className="absolute h-2 w-2 rounded-full bg-[var(--jv-ink)]"
            style={{ boxShadow: `0 0 10px ${CYAN}`, top: 'calc(50% - 4px)' }}
            animate={{ left: ['0%', '96%'] }}
            transition={{ duration: 6, repeat: Infinity, ease: 'linear' }}
          />
        </div>
      </Panel>
      <Panel title="Timer" index={5}>
        <div className="flex items-center gap-3">
          <svg viewBox="0 0 36 36" className="h-10 w-10 -rotate-90">
            <circle cx="18" cy="18" r="15" fill="none" stroke="rgba(var(--accent-rgb), 0.15)" strokeWidth="3" />
            <motion.circle
              cx="18" cy="18" r="15" fill="none" stroke={CYAN} strokeWidth="3" strokeLinecap="round"
              initial={{ pathLength: 1 }} animate={{ pathLength: 0.35 }}
              transition={{ delay: 1, duration: 3, ease: 'linear' }}
            />
          </svg>
          <span className="font-mono text-lg text-white">07:48</span>
        </div>
      </Panel>
    </div>
  );
}

/* Navigation: the radial menu blooms, then the command palette types. */

const NAV_ITEMS = ['Home', 'News', 'Calendar', 'Map', 'Music', 'Smart home', '3D printers', 'Automations'];

function NavVisual() {
  const [query, setQuery] = useState('');
  useEffect(() => {
    const word = 'weather';
    const timers = Array.from(word).map((_, k) =>
      window.setTimeout(() => setQuery(word.slice(0, k + 1)), 1600 + k * 110),
    );
    return () => timers.forEach(clearTimeout);
  }, []);

  const radius = 150;
  return (
    <div className="flex flex-col items-center gap-6">
      <div className="relative" style={{ width: 380, height: 360 }}>
        <svg className="absolute inset-0" viewBox="0 0 380 360">
          {NAV_ITEMS.map((_, k) => {
            const a = (k / NAV_ITEMS.length) * Math.PI * 2 - Math.PI / 2;
            return (
              <motion.line
                key={k}
                x1={190} y1={180}
                x2={190 + Math.cos(a) * radius} y2={180 + Math.sin(a) * radius}
                stroke="rgba(var(--accent-rgb), 0.25)" strokeWidth="1"
                initial={{ pathLength: 0 }} animate={{ pathLength: 1 }}
                transition={{ delay: 0.25 + k * 0.05, duration: 0.4 }}
              />
            );
          })}
        </svg>
        {NAV_ITEMS.map((label, k) => {
          const a = (k / NAV_ITEMS.length) * Math.PI * 2 - Math.PI / 2;
          return (
            <motion.div
              key={label}
              className="absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded-full bg-[rgba(var(--accent-rgb),0.06)] px-3 py-1.5 font-mono text-[11px] text-[var(--jv-ink)] shadow-[inset_0_0_0_1px_rgba(var(--accent-rgb),0.3),inset_0_1px_0_rgba(255,255,255,0.1)] backdrop-blur-md"
              style={{ left: 190 + Math.cos(a) * radius, top: 180 + Math.sin(a) * radius }}
              initial={{ opacity: 0, scale: 0.3, x: -Math.cos(a) * radius, y: -Math.sin(a) * radius }}
              animate={{ opacity: 1, scale: 1, x: 0, y: 0 }}
              transition={{ delay: 0.3 + k * 0.05, type: 'spring', stiffness: 220, damping: 18 }}
            >
              {label}
            </motion.div>
          );
        })}
        <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2">
          <Reactor size={110}><Icon name="compass" size={26} color={CYAN} /></Reactor>
        </div>
      </div>
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 1.2 }}
        className="jv-glass w-[380px] overflow-hidden"
      >
        <div className="flex items-center gap-3 border-b border-[rgba(var(--accent-rgb),0.15)] px-4 py-3">
          <kbd className="rounded border border-[rgba(var(--accent-rgb),0.3)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--jv-ink)]">⌘K</kbd>
          <span className="font-mono text-sm text-white">{query}<span className="animate-pulse text-[rgb(var(--accent-rgb))]">▍</span></span>
        </div>
        {query.length > 3 && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="px-2 py-2 text-xs">
            {['Open weather widget', 'Weather radar', 'Morning briefing'].map((r, k) => (
              <div key={r} className={`rounded-[3px] px-3 py-2 ${k === 0 ? 'bg-[rgba(var(--accent-rgb),0.1)] text-[var(--jv-ink)]' : 'text-white/50'}`}>{r}</div>
            ))}
          </motion.div>
        )}
      </motion.div>
    </div>
  );
}

/* Action: tools orbit the core while a task runs step by step. */

const TOOLS = [
  { name: 'Computer', icon: 'cursor' },
  { name: 'Web', icon: 'globe' },
  { name: 'Images', icon: 'spark' },
  { name: 'Smart home', icon: 'home' },
  { name: '3D print', icon: 'printer' },
  { name: 'Code', icon: 'code' },
];

const STEPS = ['Opening your browser', 'Searching flights to Denver', 'Comparing 14 results', 'Cheapest found — $184, Friday 9:10am'];

function ActionVisual() {
  const [done, setDone] = useState(0);
  useEffect(() => {
    const timers = STEPS.map((_, k) => window.setTimeout(() => setDone(k + 1), 900 + k * 900));
    return () => timers.forEach(clearTimeout);
  }, []);

  return (
    <div className="flex items-center gap-10">
      <div className="relative" style={{ width: 300, height: 300 }}>
        <motion.div className="absolute inset-0" animate={{ rotate: 360 }} transition={{ duration: 30, repeat: Infinity, ease: 'linear' }}>
          {TOOLS.map((t, k) => {
            const a = (k / TOOLS.length) * Math.PI * 2;
            return (
              <motion.div
                key={t.name}
                className="absolute -translate-x-1/2 -translate-y-1/2"
                style={{ left: 150 + Math.cos(a) * 128, top: 150 + Math.sin(a) * 128 }}
                initial={{ opacity: 0, scale: 0 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ delay: 0.2 + k * 0.1, type: 'spring' }}
              >
                <motion.div animate={{ rotate: -360 }} transition={{ duration: 30, repeat: Infinity, ease: 'linear' }}
                  className="flex flex-col items-center gap-1">
                  <div className="flex h-11 w-11 items-center justify-center rounded-[3px] bg-[rgba(var(--accent-rgb),0.06)] shadow-[inset_0_0_0_1px_rgba(var(--accent-rgb),0.22)]">
                    <Icon name={t.icon} color={CYAN} />
                  </div>
                  <span className="font-mono text-[9px] uppercase tracking-widest text-[var(--jv-mist)]">{t.name}</span>
                </motion.div>
              </motion.div>
            );
          })}
        </motion.div>
        <div className="absolute inset-[70px]">
          <Reactor size={160}><Icon name="bolt" size={30} color={CYAN} /></Reactor>
        </div>
      </div>
      <div className="jv-glass w-[240px] p-4">
        <div className="mb-3 font-mono text-[9px] uppercase tracking-[0.3em] text-[rgba(var(--accent-rgb),0.6)]">“Find me a flight to Denver”</div>
        <div className="space-y-2.5">
          {STEPS.map((s, k) => (
            <div key={s} className="flex items-start gap-2 text-[12px]">
              <span className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${k < done ? 'border-[var(--jv-ok)] bg-[color-mix(in_srgb,var(--jv-ok)_15%,transparent)]' : k === done ? 'border-[rgb(var(--accent-rgb))]' : 'border-white/15'}`}>
                {k < done ? <Icon name="check" size={10} color="var(--jv-ok)" stroke={3} /> : k === done ? <span className="h-1.5 w-1.5 animate-ping rounded-full bg-[rgb(var(--accent-rgb))]" /> : null}
              </span>
              <span className={k < done ? 'text-white/80' : 'text-white/30'}>{s}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
