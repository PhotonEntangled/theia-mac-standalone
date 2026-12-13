'use client';

/**
 * Small pieces of HUD chrome shared by the settings sheet and page headers:
 * a spinning reactor emblem and a live clock readout.
 */

import { useEffect, useState } from 'react';

/** Three counter-rotating rings around a glowing core, in the theme accent. */
export function HudEmblem({ size = 40 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden className="shrink-0" style={{ filter: 'drop-shadow(0 0 6px rgba(var(--accent-rgb),0.7))' }}>
      <circle cx="20" cy="20" r="18.5" fill="none" stroke="rgba(var(--accent-rgb),0.25)" strokeWidth="1" />
      <g className="jv-spin">
        <circle cx="20" cy="20" r="18.5" fill="none" stroke="rgb(var(--accent-rgb))" strokeWidth="1.5" strokeDasharray="10 6 2 6" strokeLinecap="round" />
      </g>
      <g className="jv-spin-r">
        <circle cx="20" cy="20" r="13" fill="none" stroke="rgba(var(--accent-rgb),0.8)" strokeWidth="2.5" strokeDasharray="1.2 2.2" />
      </g>
      <circle cx="20" cy="20" r="8.5" fill="none" stroke="rgba(var(--accent-rgb),0.55)" strokeWidth="1" />
      <path d="M20 13.5 25.6 23.25H14.4Z" fill="none" stroke="rgb(var(--accent-rgb))" strokeWidth="1.2" strokeLinejoin="round" />
      <circle cx="20" cy="20" r="3.2" fill="#fff" />
      <circle cx="20" cy="20" r="5.5" fill="rgba(var(--accent-rgb),0.35)" />
    </svg>
  );
}

/** HH:MM:SS, ticking. Rendered empty on the server to avoid a hydration mismatch. */
export function HudClock({ className = '' }: { className?: string }) {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    const tick = () => setNow(new Date());
    tick();
    const t = window.setInterval(tick, 1000);
    return () => window.clearInterval(t);
  }, []);
  return (
    <span className={`jv-readout ${className}`} suppressHydrationWarning>
      {now ? now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : '--:--:--'}
    </span>
  );
}
