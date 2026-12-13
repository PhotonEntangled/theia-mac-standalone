'use client';

/**
 * Each persona's mark, drawn in the theme colour. The same shapes are on the
 * wordmark images in public/assets (logo-friday.png and so on), which are
 * made by electron-scripts/make-persona-logos.py.
 */

import type { PersonaId } from '../../lib/theme';

const SHAPES: Record<PersonaId, React.ReactNode> = {
  // The reactor: a ticked ring round a triangle and a lit core.
  jarvis: (
    <>
      <circle cx="50" cy="50" r="42" />
      <circle cx="50" cy="50" r="31" strokeWidth="5" strokeDasharray="3 5.1" />
      <path d="M50 33 64.7 58.5H35.3Z" />
      <circle cx="50" cy="50" r="5" fill="currentColor" stroke="none" />
    </>
  ),
  // An iris: six blades closing on a hexagon.
  friday: (
    <>
      <path d="M50 10 84.6 30v40L50 90 15.4 70V30Z" />
      <path d="M58.5 35.3 67 50l-8.5 14.7h-17L33 50l8.5-14.7Z" />
      <path d="M50 10l8.5 25.3M84.6 30 67 50M84.6 70 58.5 64.7M50 90l-8.5-25.3M15.4 70 33 50M15.4 30l26.1 5.3" />
      <circle cx="50" cy="50" r="3.2" fill="currentColor" stroke="none" />
      <path d="M27 6.5A49 49 0 0 0 4.6 31M95.4 69A49 49 0 0 1 73 93.5" strokeWidth="1.6" />
    </>
  ),
  // A voice inside an open ring.
  karen: (
    <>
      <path d="M77.6 22.4A39 39 0 1 0 89 50" strokeLinecap="round" />
      <circle cx="85.5" cy="33" r="3.4" fill="currentColor" stroke="none" />
      <path d="M30 42v16M40 34v32M50 26v48M60 34v32M70 42v16" strokeWidth="5.2" strokeLinecap="round" />
    </>
  ),
  // A pair of lenses: a readout in one, a sight in the other.
  edith: (
    <>
      <rect x="8" y="34" width="36" height="28" rx="9" />
      <rect x="56" y="34" width="36" height="28" rx="9" />
      <path d="M44 45Q50 39 56 45M8 43 1 38M92 43l7-5" />
      <circle cx="74" cy="48" r="5.5" strokeWidth="1.8" />
      <path d="M74 39v4M74 53v4M65 48h4M79 48h4" strokeWidth="1.8" />
      <path d="M17 43h14M17 48h18M17 53h9" strokeWidth="1.8" />
    </>
  ),
};

export function PersonaEmblem({ persona, size = 56, color, className }: { persona: PersonaId; size?: number; color?: string; className?: string }) {
  const tint = color ?? 'rgb(var(--accent-rgb))';
  return (
    <svg
      viewBox="0 0 100 100"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="2.6"
      strokeLinejoin="round"
      aria-hidden
      className={className}
      style={{ color: tint, filter: `drop-shadow(0 0 calc(6px * var(--glow-k, 1)) ${tint})` }}
    >
      {SHAPES[persona]}
    </svg>
  );
}
