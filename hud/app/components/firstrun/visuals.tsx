'use client';

import { motion } from 'framer-motion';
import Image from 'next/image';
import type { ReactNode } from 'react';

/** The theme accent. A CSS colour, not a hex: do not append hex alpha to it. */
export const CYAN = 'rgb(var(--accent-rgb))';
export const DEEP = '#01040a';

/** A colour at part strength. Works for hex colours and for the theme accent alike. */
export function tint(color: string, alpha: number): string {
  return `color-mix(in srgb, ${color} ${Math.round(alpha * 100)}%, transparent)`;
}

const ICONS: Record<string, string> = {
  mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Zm-7 9a7 7 0 0 0 14 0M12 19v3',
  grid: 'M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z',
  cursor: 'M5 3l14 7-6 2-2 6z',
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm-9 9h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18',
  spark: 'M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M18 6l-2.5 2.5M8.5 15.5 6 18',
  home: 'M3 11l9-7 9 7M5 10v10h14V10M10 20v-6h4v6',
  printer: 'M6 9V3h12v6M6 18H4v-7h16v7h-2M7 14h10v7H7z',
  code: 'M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16',
  compass: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm3.5 5.5-2 5-5 2 2-5z',
  bolt: 'M13 2 4 14h7l-1 8 9-12h-7z',
  check: 'M4 12l5 5L20 6',
  lock: 'M6 11h12v10H6zM8 11V7a4 4 0 0 1 8 0v4',
  arrow: 'M5 12h14M13 6l6 6-6 6',
};

export function Icon({ name, size = 18, color = 'currentColor', stroke = 1.6 }: {
  name: string;
  size?: number;
  color?: string;
  stroke?: number;
}) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={stroke}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={ICONS[name] ?? ICONS.bolt} />
    </svg>
  );
}

/** Faint grid and vignette that every scene sits on. */
export function Backdrop() {
  return (
    <>
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          backgroundImage:
            'linear-gradient(rgba(var(--accent-rgb),0.045) 1px, transparent 1px), linear-gradient(90deg, rgba(var(--accent-rgb),0.045) 1px, transparent 1px)',
          backgroundSize: '44px 44px',
          maskImage: 'radial-gradient(ellipse at center, black 30%, transparent 75%)',
        }}
      />
      <div
        className="pointer-events-none absolute inset-0"
        style={{ background: 'radial-gradient(ellipse at center, rgba(var(--accent-rgb),0.08) 0%, transparent 55%)' }}
      />
      <motion.div
        className="pointer-events-none absolute inset-x-0 h-px"
        style={{ background: 'linear-gradient(90deg, transparent, rgba(var(--accent-rgb),0.35), transparent)' }}
        animate={{ top: ['0%', '100%'] }}
        transition={{ duration: 7, repeat: Infinity, ease: 'linear' }}
      />
    </>
  );
}

/** The arc reactor, built from the same ring art as the main screen. */
export function Reactor({ size = 260, intensity = 1, children }: {
  size?: number;
  intensity?: number;
  children?: ReactNode;
}) {
  return (
    <div className="relative flex items-center justify-center" style={{ width: size, height: size }}>
      <motion.div
        className="absolute inset-0 rounded-full"
        style={{ boxShadow: `0 0 ${80 * intensity}px rgba(var(--accent-rgb),${0.25 * intensity}), inset 0 0 ${60 * intensity}px rgba(var(--accent-rgb),${0.18 * intensity})` }}
        animate={{ scale: [1, 1.04, 1] }}
        transition={{ duration: 3.2, repeat: Infinity, ease: 'easeInOut' }}
      />
      <motion.div className="absolute inset-0" animate={{ rotate: -360 }} transition={{ duration: 24, repeat: Infinity, ease: 'linear' }}>
        <Image src="/assets/ring2.png" alt="" fill sizes={`${size}px`} className="object-contain opacity-80" />
      </motion.div>
      <motion.div className="absolute inset-[14%]" animate={{ rotate: 360 }} transition={{ duration: 12, repeat: Infinity, ease: 'linear' }}>
        <Image src="/assets/ring1.png" alt="" fill sizes={`${size}px`} className="object-contain opacity-90" />
      </motion.div>
      <div className="relative z-10 flex items-center justify-center">{children}</div>
    </div>
  );
}

/** An app's badge: its real logo when the catalogue has one, otherwise a glyph. */
export function AppEmblem({ glyph, color, logo, size = 56, lit = true }: {
  glyph: string;
  color: string;
  logo?: string | null;
  size?: number;
  lit?: boolean;
}) {
  return (
    <div
      className="relative flex shrink-0 items-center justify-center rounded-2xl border font-mono font-bold"
      style={{
        width: size,
        height: size,
        borderColor: lit ? tint(color, 0.53) : 'rgba(255,255,255,0.12)',
        background: lit ? `radial-gradient(circle at 30% 25%, ${tint(color, 0.25)}, var(--jv-fill-strong) 70%)` : 'rgba(255,255,255,0.03)',
        boxShadow: lit ? `0 0 ${size / 2.2}px ${tint(color, 0.27)}` : 'none',
        color: lit ? color : 'rgba(255,255,255,0.35)',
        fontSize: size * (glyph.length > 1 ? 0.3 : 0.42),
      }}
    >
      {logo ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={logo} alt="" className="h-[55%] w-[55%] object-contain" />
      ) : (
        glyph
      )}
    </div>
  );
}

/** Text that types itself out. */
export function TypeLine({ text, delay = 0, speed = 0.028, className }: {
  text: string;
  delay?: number;
  speed?: number;
  className?: string;
}) {
  return (
    <span className={className} aria-label={text}>
      {Array.from(text).map((ch, i) => (
        <motion.span
          key={i}
          aria-hidden
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: delay + i * speed, duration: 0.01 }}
        >
          {ch}
        </motion.span>
      ))}
    </span>
  );
}

export function Eyebrow({ children }: { children: ReactNode }) {
  return (
    <div className="mb-3 font-mono text-[11px] uppercase tracking-[0.42em] text-[rgba(var(--accent-rgb),0.7)]">{children}</div>
  );
}

export function PrimaryButton({ children, onClick, disabled }: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <motion.button
      type="button"
      onClick={onClick}
      disabled={disabled}
      whileHover={{ scale: disabled ? 1 : 1.03 }}
      whileTap={{ scale: disabled ? 1 : 0.97 }}
      className="jv-btn primary group h-12 gap-3 px-7 text-sm uppercase tracking-[0.2em]"
    >
      <motion.span
        className="pointer-events-none absolute inset-y-0 w-16 -skew-x-12"
        style={{ background: 'linear-gradient(90deg, transparent, rgba(255,255,255,0.25), transparent)' }}
        animate={{ left: ['-20%', '120%'] }}
        transition={{ duration: 2.6, repeat: Infinity, ease: 'easeInOut', repeatDelay: 1.2 }}
      />
      <span className="relative">{children}</span>
      <span className="relative transition-transform group-hover:translate-x-1"><Icon name="arrow" size={16} /></span>
    </motion.button>
  );
}

export function GhostButton({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="font-mono text-xs uppercase tracking-[0.25em] text-white/35 transition-colors hover:text-[var(--jv-ink)]"
    >
      {children}
    </button>
  );
}
