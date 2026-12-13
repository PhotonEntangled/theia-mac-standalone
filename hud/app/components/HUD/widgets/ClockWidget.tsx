'use client';

import { useEffect, useState } from 'react';

/**
 * The time, floating on the HUD with no plate behind it: oversized thin
 * numerals, the seconds as a line that fills across the minute, and the date
 * underneath.
 */
export function ClockWidget() {
  const [time, setTime] = useState(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => setTime(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  const hours = time.getHours().toString().padStart(2, '0');
  const minutes = time.getMinutes().toString().padStart(2, '0');
  const seconds = time.getSeconds();

  return (
    <div className="flex select-none flex-col items-start px-1">
      <div className="flex items-start gap-2 leading-none">
        <time
          dateTime={time.toISOString()}
          className="hud-num text-[76px] font-light tracking-[-0.02em]"
          style={{ color: 'var(--hud-ink)', textShadow: '0 0 28px rgba(var(--accent-rgb),0.55), 0 2px 14px rgba(0,0,0,0.7)' }}
        >
          {hours}
          <span style={{ color: 'rgb(var(--accent-rgb))', opacity: seconds % 2 ? 0.35 : 1, transition: 'opacity .3s' }}>:</span>
          {minutes}
        </time>
        <span className="hud-num mt-2 text-[15px]" style={{ color: 'rgba(var(--accent-rgb),0.85)' }}>
          {seconds.toString().padStart(2, '0')}
        </span>
      </div>
      <div className="mt-2 h-px w-full" style={{ background: 'rgba(255,255,255,0.14)' }} aria-hidden>
        <div
          className="h-px"
          style={{
            width: `${(seconds / 59) * 100}%`,
            background: 'rgb(var(--accent-rgb))',
            boxShadow: '0 0 10px rgba(var(--accent-rgb),0.9)',
            transition: seconds === 0 ? 'none' : 'width 1s linear',
          }}
        />
      </div>
      <div className="hud-font mt-2 text-[11px] uppercase tracking-[0.24em]" style={{ color: 'var(--hud-ink-dim)' }}>
        {time.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}
      </div>
    </div>
  );
}
