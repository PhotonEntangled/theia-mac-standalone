'use client';

/**
 * The two layers a look can add to the home screen, both behind the widgets
 * and neither taking the pointer:
 *
 *  - ThemeBackdrop: the field behind everything (floor grid, hex cells,
 *    blueprint paper, a lens edge, stars, slow light, circuit traces). It is
 *    two empty elements; app/themes.css draws them from the chosen backdrop.
 *  - HudAmbient: instruments. Every reading on them is real: the clock, how
 *    long the app has been open, memory in use, battery, the window size and
 *    whether the computer is online. Nothing is invented to look busy.
 */

import { useEffect, useState } from 'react';
import type { ThemeLook } from '../../lib/theme';

export function ThemeBackdrop({ backdrop }: { backdrop: ThemeLook['backdrop'] }) {
  if (backdrop === 'none') return null;
  return (
    <div className="jv-backdrop" aria-hidden>
      <i />
      <i />
    </div>
  );
}

const two = (n: number) => String(n).padStart(2, '0');

function span(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${two(Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
}

interface BatteryLike extends EventTarget { level: number; charging: boolean }

/** Memory this window is using, as a share of what it may use. Chromium only; null elsewhere. */
function heapShare(): number | null {
  const memory = (performance as Performance & { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }).memory;
  if (!memory || !memory.jsHeapSizeLimit) return null;
  return Math.min(1, memory.usedJSHeapSize / memory.jsHeapSizeLimit);
}

interface Box { x: number; y: number; size: number }

/** Follows the core wherever the layout puts it. */
function useCoreBox(active: boolean): Box | null {
  const [box, setBox] = useState<Box | null>(null);
  useEffect(() => {
    if (!active) return;
    let last = '';
    const measure = () => {
      const core = document.querySelector<HTMLElement>('[data-jarvis-core] button') ?? document.querySelector<HTMLElement>('[data-jarvis-core]');
      const r = core?.getBoundingClientRect();
      if (!r || r.width < 40) { if (last) { last = ''; setBox(null); } return; }
      const next = { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), size: Math.round(Math.max(r.width, r.height)) };
      const key = `${next.x},${next.y},${next.size}`;
      if (key !== last) { last = key; setBox(next); }
    };
    measure();
    // The core slides when its position setting or the page changes; a slow check keeps up with that.
    const timer = window.setInterval(measure, 700);
    window.addEventListener('resize', measure);
    return () => { window.clearInterval(timer); window.removeEventListener('resize', measure); };
  }, [active]);
  return active ? box : null;
}

export function HudAmbient({ look, name }: { look: Pick<ThemeLook, 'compass' | 'telemetry' | 'rulers' | 'reticle'>; name: string }) {
  const { compass, telemetry, rulers, reticle } = look;
  const any = compass || telemetry || rulers || reticle;
  const [started] = useState(() => Date.now());
  const [now, setNow] = useState<Date | null>(null);
  const [online, setOnline] = useState(true);
  const [size, setSize] = useState('');
  const [heap, setHeap] = useState<number | null>(null);
  const [battery, setBattery] = useState<{ level: number; charging: boolean } | null>(null);
  const core = useCoreBox(reticle);

  // The clock: every second while seconds are on screen, otherwise often enough for the tape.
  const needClock = compass || telemetry || rulers;
  useEffect(() => {
    if (!needClock) return;
    const tick = () => { setNow(new Date()); setHeap(heapShare()); };
    tick();
    const timer = window.setInterval(tick, telemetry ? 1000 : 15000);
    return () => window.clearInterval(timer);
  }, [needClock, telemetry]);

  useEffect(() => {
    if (!telemetry) return;
    const sync = () => { setOnline(navigator.onLine); setSize(`${window.innerWidth}×${window.innerHeight}`); };
    sync();
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    window.addEventListener('resize', sync);
    return () => {
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
      window.removeEventListener('resize', sync);
    };
  }, [telemetry]);

  useEffect(() => {
    if (!rulers) return;
    const getBattery = (navigator as Navigator & { getBattery?: () => Promise<BatteryLike> }).getBattery;
    if (!getBattery) return;
    let source: BatteryLike | null = null;
    let alive = true;
    const read = () => { if (source && alive) setBattery({ level: source.level, charging: source.charging }); };
    getBattery.call(navigator).then((b) => {
      if (!alive) return;
      source = b;
      read();
      b.addEventListener('levelchange', read);
      b.addEventListener('chargingchange', read);
    }).catch(() => { /* no battery to read: the scale shows the minute instead */ });
    return () => {
      alive = false;
      source?.removeEventListener('levelchange', read);
      source?.removeEventListener('chargingchange', read);
    };
  }, [rulers]);

  if (!any) return null;

  const hour = now ? now.getHours() : 0;
  const part = now ? (now.getMinutes() * 60 + now.getSeconds()) / 3600 : 0;
  const minuteShare = now ? (now.getSeconds() + now.getMinutes() * 60) / 3600 : 0;
  const reticleSize = core ? Math.round(core.size * 1.16) : 0;

  return (
    <div className="jv-amb" aria-hidden>
      {compass && now && (
        <>
          <div className="jv-amb-tape">
            <u style={{ transform: `translateX(${(-part * 20).toFixed(3)}%)` }} />
            {[-2, -1, 0, 1, 2, 3].map((j) => (
              <span key={j} style={{ left: `${(50 + (j - part) * 25).toFixed(2)}%` }}>{two((hour + j + 24) % 24)}</span>
            ))}
          </div>
          <i className="jv-amb-caret" />
        </>
      )}

      {rulers && (
        <>
          <div className="jv-amb-ruler left" style={{ ['--p' as string]: (heap ?? minuteShare).toFixed(3) }}>
            <i />
            <em>{heap === null ? 'HOUR' : 'MEM'}</em>
          </div>
          <div className="jv-amb-ruler right" style={{ ['--p' as string]: (battery ? battery.level : minuteShare).toFixed(3) }}>
            <i />
            <em>{battery ? (battery.charging ? 'PWR +' : 'PWR') : 'HOUR'}</em>
          </div>
        </>
      )}

      {telemetry && now && (
        <>
          <div className="jv-amb-tele left">
            <div><b>{two(now.getHours())}:{two(now.getMinutes())}:{two(now.getSeconds())}</b><span>Local</span></div>
            <div><b>{span(now.getTime() - started)}</b><span>{name} up</span></div>
          </div>
          <div className="jv-amb-tele right">
            <div><b>{size}</b><span>Display</span></div>
            <div className={online ? undefined : 'warn'}><b>{online ? 'Online' : 'Offline'}</b><span>Network</span></div>
          </div>
        </>
      )}

      {reticle && core && (
        <svg
          className="jv-amb-reticle"
          viewBox="0 0 200 200"
          fill="none"
          style={{ left: core.x - reticleSize / 2, top: core.y - reticleSize / 2, width: reticleSize, height: reticleSize }}
        >
          <circle className="ring" cx="100" cy="100" r="96" stroke="rgba(var(--accent-rgb),0.32)" strokeWidth="0.7" strokeDasharray="2 5" />
          <circle className="ring rev" cx="100" cy="100" r="90" stroke="rgb(var(--accent2-rgb))" strokeWidth="1.2" strokeDasharray="24 96" opacity="0.72" />
          <path d="M100 2v7M100 191v7M2 100h7M191 100h7" stroke="rgb(var(--accent2-rgb))" strokeWidth="1.1" opacity="0.65" />
        </svg>
      )}
    </div>
  );
}
