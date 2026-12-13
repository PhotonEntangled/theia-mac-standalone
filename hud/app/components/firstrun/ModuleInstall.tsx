'use client';

import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { sfx } from '../../lib/sfx';
import { MODULE_INSTALLED_EVENT, SUITE_APPS, type ModuleInstalledDetail } from '../../lib/firstRun';
import { AppEmblem, CYAN, Icon, TypeLine, tint } from './visuals';

export interface InstallTarget {
  slug: string;
  name: string;
  glyph: string;
  color: string;
  logo?: string | null;
  abilities: string[];
}

export function installTargetFor(slug: string, name?: string, logo?: string | null): InstallTarget {
  const known = SUITE_APPS.find((app) => app.slug === slug);
  return {
    slug,
    name: known?.name ?? name ?? slug,
    glyph: known?.glyph ?? (name ?? slug).slice(0, 1).toUpperCase(),
    color: known?.color ?? CYAN,
    logo: logo ?? null,
    abilities: known?.abilities ?? ['New voice skills', 'Live account access'],
  };
}

/**
 * The full-screen "module integrating" sequence used during setup. The emblem
 * carries a layoutId, so when this unmounts it flies to the matching node in
 * the suite orbit.
 */
export function InstallSequence({ target, onDone }: { target: InstallTarget; onDone: () => void }) {
  const [progress, setProgress] = useState(0);
  const [online, setOnline] = useState(false);

  useEffect(() => {
    sfx('calculating', 0.45);
    const start = performance.now();
    let raf = 0;
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / 1700);
      setProgress(Math.round(p * 100));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    const t1 = window.setTimeout(() => { setOnline(true); sfx('notification', 0.7); }, 1800);
    const t2 = window.setTimeout(onDone, 3600);
    return () => { cancelAnimationFrame(raf); clearTimeout(t1); clearTimeout(t2); };
  }, [onDone]);

  const c = target.color;
  return (
    <motion.div
      className="absolute inset-0 z-30 flex items-center justify-center bg-[rgba(2,5,11,0.6)] [backdrop-filter:var(--jv-blur)]"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.35 } }}
    >
      <div className="relative flex flex-col items-center">
        {/* Shock rings */}
        {[0, 1, 2].map((k) => (
          <motion.div
            key={k}
            className="absolute left-1/2 top-[70px] -translate-x-1/2 -translate-y-1/2 rounded-full border"
            style={{ borderColor: tint(c, 0.4), width: 140, height: 140 }}
            initial={{ scale: 0.6, opacity: 0.9 }}
            animate={{ scale: 3.2, opacity: 0 }}
            transition={{ delay: k * 0.35, duration: 1.6, repeat: online ? 0 : Infinity, ease: 'easeOut' }}
          />
        ))}
        {/* Hex frame */}
        <motion.svg
          viewBox="0 0 100 100"
          className="absolute left-1/2 top-[70px] h-[190px] w-[190px] -translate-x-1/2 -translate-y-1/2"
          animate={{ rotate: 360 }}
          transition={{ duration: 8, repeat: Infinity, ease: 'linear' }}
        >
          <motion.polygon
            points="50,3 91,26 91,74 50,97 9,74 9,26"
            fill="none" stroke={c} strokeWidth="0.8" strokeDasharray="4 3"
            initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 1.2 }}
          />
        </motion.svg>

        <motion.div layoutId={`suite-${target.slug}`} initial={{ scale: 0.2, rotate: -40 }} animate={{ scale: 1, rotate: 0 }}
          transition={{ type: 'spring', stiffness: 160, damping: 14 }}>
          <AppEmblem glyph={target.glyph} color={c} logo={target.logo} size={140} />
        </motion.div>

        <div className="mt-14 w-[360px] text-center">
          <div className="font-mono text-[11px] uppercase tracking-[0.4em]" style={{ color: online ? 'var(--jv-ok)' : c }}>
            {online ? 'Module online' : 'Integrating module'}
          </div>
          <div className="mt-2 text-3xl font-semibold text-white">{target.name}</div>
          <div className="mx-auto mt-5 h-1 w-full overflow-hidden rounded-full bg-white/10">
            <div className="h-full rounded-full" style={{ width: `${progress}%`, background: `linear-gradient(90deg, ${c}, ${CYAN})`, boxShadow: `0 0 12px ${c}` }} />
          </div>
          <div className="mt-2 font-mono text-[10px] text-white/35">{progress}% · syncing permissions</div>
          <div className="mt-5 space-y-1.5 text-left">
            {target.abilities.map((a, k) => (
              <motion.div key={a} className="flex items-center gap-2 text-sm text-white/75"
                initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.5 + k * 0.35 }}>
                <Icon name="check" size={14} color="var(--jv-ok)" stroke={2.5} />
                <TypeLine text={a} delay={0.5 + k * 0.35} speed={0.015} />
              </motion.div>
            ))}
          </div>
        </div>
      </div>
    </motion.div>
  );
}

/**
 * The corner popup played anywhere in the app when an app finishes
 * connecting — the same moment as the setup sequence, sized for the HUD.
 */
export function ModuleInstallLayer() {
  const [queue, setQueue] = useState<InstallTarget[]>([]);

  useEffect(() => {
    const onInstalled = (e: Event) => {
      const d = (e as CustomEvent<ModuleInstalledDetail>).detail;
      if (!d?.slug) return;
      setQueue((q) => (q.some((t) => t.slug === d.slug) ? q : [...q, installTargetFor(d.slug, d.name, d.logo)]));
    };
    window.addEventListener(MODULE_INSTALLED_EVENT, onInstalled);
    return () => window.removeEventListener(MODULE_INSTALLED_EVENT, onInstalled);
  }, []);

  const current = queue[0];

  useEffect(() => {
    if (!current) return;
    sfx('notification', 0.6);
    const t = window.setTimeout(() => setQueue((q) => q.slice(1)), 6200);
    return () => window.clearTimeout(t);
  }, [current]);

  return (
    <div className="pointer-events-none fixed right-6 top-6 z-[9500]">
      <AnimatePresence mode="wait">
        {current && (
          <motion.div
            key={current.slug}
            initial={{ opacity: 0, x: 60, rotateY: -35, filter: 'blur(6px)' }}
            animate={{ opacity: 1, x: 0, rotateY: 0, filter: 'blur(0px)' }}
            exit={{ opacity: 0, x: 40, scale: 0.92, filter: 'blur(4px)' }}
            transition={{ type: 'spring', stiffness: 170, damping: 20 }}
            className="pointer-events-auto relative w-[340px] overflow-hidden rounded-[3px] border bg-[var(--jv-fill-strong)] p-5 [backdrop-filter:var(--jv-blur)]"
            style={{ borderColor: tint(current.color, 0.47), boxShadow: `0 0 40px ${tint(current.color, 0.2)}, inset 0 1px 0 rgba(255,255,255,0.1), inset 0 0 30px -10px rgba(var(--accent-rgb),0.18)`, perspective: 800 }}
          >
            <motion.div
              className="pointer-events-none absolute inset-y-0 w-24 -skew-x-12"
              style={{ background: `linear-gradient(90deg, transparent, ${tint(current.color, 0.19)}, transparent)` }}
              initial={{ left: '-30%' }} animate={{ left: '130%' }} transition={{ duration: 1.2, delay: 0.2 }}
            />
            <div className="flex items-center gap-4">
              <motion.div initial={{ scale: 0, rotate: -90 }} animate={{ scale: 1, rotate: 0 }} transition={{ delay: 0.15, type: 'spring' }}>
                <AppEmblem glyph={current.glyph} color={current.color} logo={current.logo} size={54} />
              </motion.div>
              <div className="min-w-0">
                <div className="font-mono text-[10px] uppercase tracking-[0.35em] text-[var(--jv-ok)]">New module integrated</div>
                <div className="mt-1 truncate text-lg font-semibold text-white">{current.name}</div>
              </div>
            </div>
            <div className="mt-4 space-y-1">
              {current.abilities.map((a, k) => (
                <motion.div key={a} className="flex items-center gap-2 text-[12px] text-white/65"
                  initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.4 + k * 0.15 }}>
                  <Icon name="check" size={12} color="var(--jv-ok)" stroke={2.5} />{a}
                </motion.div>
              ))}
            </div>
            <motion.div className="absolute bottom-0 left-0 h-[2px]" style={{ background: current.color }}
              initial={{ width: '100%' }} animate={{ width: '0%' }} transition={{ duration: 6.2, ease: 'linear' }} />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
