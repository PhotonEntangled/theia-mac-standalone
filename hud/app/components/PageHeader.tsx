'use client';

import React from 'react';
import { HudClock } from './HudChrome';

interface PageHeaderProps {
  /** Short page title, e.g. "Calendar". */
  title: string;
  onNavigateHome: () => void;
  /** Colour of the status dot beside the title. Defaults to the theme accent. */
  accent?: 'cyan' | 'green' | 'orange' | 'red';
  /** Optional one-line explanation shown under the title. */
  subtitle?: React.ReactNode;
  /** Optional content rendered on the right side of the header */
  right?: React.ReactNode;
}

const DOT: Record<NonNullable<PageHeaderProps['accent']>, string> = {
  cyan: 'rgb(var(--accent-rgb))',
  green: '#6ee7b7',
  orange: '#fdba74',
  red: '#fca5a5',
};

/**
 * The glass bar at the top of every page. It doubles as the window's drag
 * handle, and on macOS it starts after the close / minimise / zoom buttons
 * (--chrome-left) so the back button is never hidden under them.
 */
export function PageHeader({ title, onNavigateHome, accent = 'cyan', subtitle, right }: PageHeaderProps) {
  return (
    <header
      className="jv-drag relative z-10 flex h-14 shrink-0 items-center justify-between gap-4 pr-4"
      style={{
        paddingLeft: 'calc(var(--chrome-left) + 14px)',
        background: 'linear-gradient(180deg, rgba(4,12,24,0.82), rgba(4,12,24,0.55))',
        backdropFilter: 'blur(26px) saturate(170%)',
        WebkitBackdropFilter: 'blur(26px) saturate(170%)',
      }}
    >
      {/* Lit bottom edge with a tick ruler, brightest under the title. */}
      <span
        aria-hidden
        className="pointer-events-none absolute inset-x-0 bottom-0 h-px"
        style={{ background: 'linear-gradient(90deg, rgba(var(--accent-rgb),0.15), rgba(var(--accent-rgb),0.85) 18%, rgba(var(--accent-rgb),0.25) 55%, rgba(var(--accent-rgb),0.06))', boxShadow: '0 0 10px rgba(var(--accent-rgb),0.6)' }}
      />
      <span
        aria-hidden
        className="pointer-events-none absolute bottom-px h-[4px]"
        style={{
          left: 'calc(var(--chrome-left) + 14px)', width: 240,
          background: 'repeating-linear-gradient(90deg, rgba(var(--accent-rgb),0.55) 0 1px, transparent 1px 10px)',
          WebkitMaskImage: 'linear-gradient(90deg, #000, transparent)',
          maskImage: 'linear-gradient(90deg, #000, transparent)',
        }}
      />

      <div className="flex min-w-0 items-center gap-4">
        <button
          type="button"
          onClick={onNavigateHome}
          className="jv-btn sm"
          aria-label="Back to home"
          style={{ paddingLeft: 10 }}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M10 3L5 8l5 5" />
          </svg>
          Home
        </button>

        <div className="flex min-w-0 items-center gap-3">
          <span
            className="h-2 w-2 shrink-0"
            style={{
              background: DOT[accent],
              boxShadow: `0 0 10px ${DOT[accent]}`,
              clipPath: 'polygon(50% 0, 100% 50%, 50% 100%, 0 50%)',
            }}
          />
          <div className="min-w-0">
            <h1 className="jv-title truncate text-[16px] font-semibold uppercase leading-tight tracking-[0.14em] text-[var(--jv-ink)]" style={{ textShadow: '0 0 14px rgba(var(--accent-rgb),0.45)' }}>
              {title}
            </h1>
            {subtitle && <p className="truncate text-[12px] leading-tight text-[var(--jv-faint)]">{subtitle}</p>}
          </div>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-4">
        {right}
        <HudClock className="hidden text-[var(--jv-mist)] md:inline" />
      </div>
    </header>
  );
}
