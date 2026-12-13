'use client';

/**
 * The one canvas every particle effect is drawn on. It sits above the HUD and
 * the pages, ignores the pointer, and only runs its frame loop while there is
 * something to draw. See app/lib/fx.ts for the calls that feed it.
 */

import { useEffect, useRef } from 'react';
import { onWindowShown, windowShown } from '../../lib/windowActivity';
import { fxAttach, fxEnabled, fxSetHomeVisible, accentRgb, type FxPoint, type FxRenderer, fxIntensity } from '../../lib/fx';

interface Particle {
  x0: number; y0: number;
  cx: number; cy: number;
  x1: number; y1: number;
  t0: number;
  travel: number;
  hold: number;
  rgb: string;
  size: number;
}

interface Spark {
  x: number; y: number;
  vx: number; vy: number;
  born: number;
  life: number;
  rgb: string;
  size: number;
}

interface Emitter {
  from: () => FxPoint | null;
  to: () => FxPoint | null;
  rgb: string;
  next: number;
  stopped: boolean;
}

interface Mote { x: number; y: number; vx: number; vy: number; phase: number; size: number }

const MAX_PARTICLES = 2600;
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

function controlPoint(x0: number, y0: number, x1: number, y1: number, curve: number): [number, number] {
  const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
  const dx = x1 - x0, dy = y1 - y0;
  const k = (Math.random() - 0.5) * 2 * curve;
  return [mx - dy * k, my + dx * k];
}

export function ParticleLayer({ home }: { home: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const homeRef = useRef(home);

  useEffect(() => {
    homeRef.current = home;
    fxSetHomeVisible(home);
    // Wake the loop so the ambient field starts or clears.
    window.dispatchEvent(new Event('jarvis:fx-wake'));
  }, [home]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    const particles: Particle[] = [];
    const sparks: Spark[] = [];
    const emitters: Emitter[] = [];
    const motes: Mote[] = [];
    let raf = 0;
    let running = false;
    let w = 0, h = 0, dpr = 1;
    let ambientRgb = accentRgb();
    let ambientRgbAt = 0;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const seedMotes = () => {
      motes.length = 0;
      const n = Math.round(Math.min(46, (w * h) / 42000));
      for (let i = 0; i < n; i++) {
        motes.push({
          x: Math.random() * w, y: Math.random() * h,
          vx: (Math.random() - 0.5) * 0.12, vy: -0.04 - Math.random() * 0.1,
          phase: Math.random() * Math.PI * 2, size: 0.6 + Math.random() * 1.1,
        });
      }
    };
    seedMotes();

    const dot = (x: number, y: number, radius: number, rgb: string, a: number) => {
      if (a <= 0.01) return;
      const r = radius * fxIntensity();
      ctx.fillStyle = `rgba(${rgb},${(a * 0.22).toFixed(3)})`;
      ctx.beginPath(); ctx.arc(x, y, r * 3.2, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = `rgba(${rgb},${a.toFixed(3)})`;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = `rgba(255,255,255,${(a * 0.85).toFixed(3)})`;
      ctx.beginPath(); ctx.arc(x, y, r * 0.45, 0, Math.PI * 2); ctx.fill();
    };

    const bez = (p: Particle, t: number): [number, number] => {
      const u = 1 - t;
      return [
        u * u * p.x0 + 2 * u * t * p.cx + t * t * p.x1,
        u * u * p.y0 + 2 * u * t * p.cy + t * t * p.y1,
      ];
    };

    const frame = (now: number) => {
      ctx.clearRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'lighter';

      // Ambient dust, home screen only.
      const ambient = homeRef.current && !reduce.matches && fxEnabled();
      if (ambient) {
        if (now - ambientRgbAt > 1500) { ambientRgb = accentRgb(); ambientRgbAt = now; }
        for (const m of motes) {
          m.x += m.vx; m.y += m.vy;
          if (m.y < -4) { m.y = h + 4; m.x = Math.random() * w; }
          if (m.x < -4) m.x = w + 4; else if (m.x > w + 4) m.x = -4;
          const k = fxIntensity();
          const a = Math.min(1, (0.1 + 0.12 * Math.sin(now / 1400 + m.phase)) * (k > 1 ? 1.8 : 1));
          ctx.fillStyle = `rgba(${ambientRgb},${a.toFixed(3)})`;
          ctx.fillRect(m.x, m.y, m.size * k, m.size * k);
        }
      }

      // Flows spawn a steady trickle.
      for (let i = emitters.length - 1; i >= 0; i--) {
        const e = emitters[i];
        if (e.stopped) { emitters.splice(i, 1); continue; }
        if (now >= e.next) {
          e.next = now + 34 + Math.random() * 30;
          const a = e.from(), b = e.to();
          if (a && b && particles.length < MAX_PARTICLES) {
            const jx = (Math.random() - 0.5) * 8, jy = (Math.random() - 0.5) * 8;
            const [cx, cy] = controlPoint(a.x, a.y, b.x, b.y, 0.16);
            particles.push({ x0: a.x + jx, y0: a.y + jy, cx, cy, x1: b.x, y1: b.y, t0: now, travel: 520, hold: 0, rgb: e.rgb, size: 1.3 });
          }
        }
      }

      for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i];
        const t = (now - p.t0) / p.travel;
        if (t < 0) continue;
        if (t < 1) {
          const e = ease(t);
          const [x, y] = bez(p, e);
          const [tx, ty] = bez(p, Math.max(0, e - 0.04));
          ctx.strokeStyle = `rgba(${p.rgb},0.55)`;
          ctx.lineWidth = p.size * 0.9 * fxIntensity();
          ctx.beginPath(); ctx.moveTo(tx, ty); ctx.lineTo(x, y); ctx.stroke();
          dot(x, y, p.size, p.rgb, 0.95);
        } else {
          const a = p.hold > 0 ? 1 - (now - p.t0 - p.travel) / p.hold : 0;
          if (a <= 0) { particles.splice(i, 1); continue; }
          dot(p.x1, p.y1, p.size * (1 + (1 - a) * 0.6), p.rgb, a);
        }
      }

      for (let i = sparks.length - 1; i >= 0; i--) {
        const s = sparks[i];
        const age = (now - s.born) / s.life;
        if (age >= 1) { sparks.splice(i, 1); continue; }
        s.x += s.vx; s.y += s.vy;
        s.vx *= 0.955; s.vy *= 0.955;
        dot(s.x, s.y, s.size * (1 - age * 0.5), s.rgb, 1 - age);
      }

      ctx.globalCompositeOperation = 'source-over';
      if ((particles.length || sparks.length || emitters.length || ambient) && windowShown()) {
        raf = requestAnimationFrame(frame);
      } else {
        running = false;
      }
    };

    const wake = () => {
      if (running || !windowShown()) return;
      running = true;
      raf = requestAnimationFrame(frame);
    };

    const renderer: FxRenderer = {
      stream(o) {
        const now = performance.now();
        const n = o.targets.length;
        for (let i = 0; i < n && particles.length < MAX_PARTICLES; i++) {
          const tgt = o.targets[i];
          // Leave from a small ring around the source so the stream fans out.
          const a = Math.random() * Math.PI * 2;
          const r = 6 + Math.random() * 18;
          const x0 = o.from.x + Math.cos(a) * r, y0 = o.from.y + Math.sin(a) * r;
          const [cx, cy] = controlPoint(x0, y0, tgt.x, tgt.y, o.curve);
          particles.push({
            x0, y0, cx, cy, x1: tgt.x, y1: tgt.y,
            t0: now + (n > 1 ? (i / (n - 1)) * o.spread : 0),
            travel: o.travel * (0.9 + Math.random() * 0.2),
            hold: o.hold, rgb: o.rgb, size: o.size * (0.8 + Math.random() * 0.5),
          });
        }
        wake();
      },
      absorb(rect, to, rgb) {
        const now = performance.now();
        const n = Math.min(90, Math.max(30, Math.round((rect.width * rect.height) / 1400)));
        for (let i = 0; i < n && particles.length < MAX_PARTICLES; i++) {
          const x0 = rect.left + Math.random() * rect.width;
          const y0 = rect.top + Math.random() * rect.height;
          const [cx, cy] = controlPoint(x0, y0, to.x, to.y, 0.3);
          particles.push({ x0, y0, cx, cy, x1: to.x, y1: to.y, t0: now + Math.random() * 180, travel: 380 + Math.random() * 160, hold: 0, rgb, size: 1.4 });
        }
        wake();
      },
      burst(at, count, rgb, speed) {
        const now = performance.now();
        for (let i = 0; i < count; i++) {
          const a = Math.random() * Math.PI * 2;
          const v = (1.2 + Math.random() * 3.2) * speed;
          sparks.push({ x: at.x, y: at.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, born: now, life: 420 + Math.random() * 380, rgb, size: 1.1 + Math.random() });
        }
        wake();
      },
      flow(from, to, rgb) {
        const e: Emitter = { from, to, rgb, next: 0, stopped: false };
        emitters.push(e);
        wake();
        return () => { e.stopped = true; };
      },
    };

    const detach = fxAttach(renderer);
    const onResize = () => { resize(); seedMotes(); wake(); };
    window.addEventListener('resize', onResize);
    window.addEventListener('jarvis:fx-wake', wake);
    const offShown = onWindowShown((shown) => { if (shown) wake(); });
    wake();

    return () => {
      detach();
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('jarvis:fx-wake', wake);
      offShown();
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      className="pointer-events-none fixed inset-0 z-[65]"
      style={{ width: '100vw', height: '100vh' }}
    />
  );
}
