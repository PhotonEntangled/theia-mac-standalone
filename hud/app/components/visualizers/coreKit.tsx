'use client';

/**
 * Shared foundation for the canvas reactors (Arc Reactor, Sphere Nodes,
 * Quarter Rings, Original). It owns everything they have in common — the
 * oversized canvas, pixel ratio, theme colour, following the voice spectrum,
 * the pulse the core gives when it builds a widget — and hands each one a
 * frame to draw into. A visualizer is then just its `draw` function.
 */

import { useEffect, useRef } from 'react';
import { pacedLoop } from '../../lib/windowActivity';

export type CoreStatus = 'idle' | 'listening' | 'active' | 'error';

export interface CoreProps {
  fftData: number[];
  status: CoreStatus;
}

export const TAU = Math.PI * 2;

export interface CoreFrame {
  ctx: CanvasRenderingContext2D;
  /** Half the width of the reactor's box, in CSS px. The canvas extends past it. */
  R: number;
  /** Seconds since page load, and seconds since the previous frame. */
  t: number;
  dt: number;
  now: number;
  status: CoreStatus;
  /** Theme accent as "r, g, b" (red while in an error state). */
  rgb: string;
  /** Accent colour at an opacity. */
  A: (alpha: number) => string;
  /** Voice spectrum, 64 bands 0–1: quick follower and slow follower. */
  fast: Float32Array;
  slow: Float32Array;
  /** Loudness right now, and its slower average (use for spin and glow). */
  level: number;
  energy: number;
  /** 1 while speaking, dimmer while connecting or idle. Multiply opacities by it. */
  live: number;
  /** True when the OS asks for reduced motion: draw, but do not animate. */
  still: boolean;
  /**
   * Loudness at an angle measured from straight down, mirrored left/right, so
   * shapes open from the bottom up both sides like a mouth.
   */
  band: (theta: number, arr?: Float32Array) => number;
  /** A stroke with a soft halo, without the cost of canvas shadows. */
  glow: (path: () => void, width: number, alpha: number, color?: string) => void;
}

export const OVERSCAN = 1.32;

/** Deterministic 0–1 noise from an index, so layouts are stable between frames. */
export const hash = (n: number): number => {
  const x = Math.sin(n * 12.9898 + 4.1414) * 43758.5453123;
  return x - Math.floor(x);
};

export function CoreCanvas({
  fftData, status, draw,
}: CoreProps & { draw: (f: CoreFrame) => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fftRef = useRef(fftData);
  const statusRef = useRef(status);
  const drawRef = useRef(draw);

  useEffect(() => { fftRef.current = fftData; }, [fftData]);
  useEffect(() => { statusRef.current = status; }, [status]);
  useEffect(() => { drawRef.current = draw; }, [draw]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    let size = 0;
    let dpr = 1;
    let accent = '34, 211, 238';
    let accentAt = -1e9;
    let last = performance.now();
    let level = 0;
    let energy = 0;
    const fast = new Float32Array(64);
    const slow = new Float32Array(64);
    const pulses: Array<{ born: number; strength: number }> = [];
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');

    const resize = () => {
      // offsetWidth, not getBoundingClientRect: the core grows back from its
      // compact size with a scale animation, and a measurement that includes
      // that scale leaves the canvas with a tiny buffer, drawn blurry when full size.
      size = canvas.offsetWidth;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(size * dpr);
      canvas.height = Math.round(size * dpr);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    const onPulse = (e: Event) => {
      pulses.push({ born: performance.now(), strength: (e as CustomEvent<{ strength?: number }>).detail?.strength ?? 1 });
      if (pulses.length > 6) pulses.shift();
    };
    window.addEventListener('jarvis:core-pulse', onPulse);

    const band = (theta: number, arr: Float32Array = fast) => {
      let a = Math.abs(theta) % TAU;
      if (a > Math.PI) a = TAU - a;
      const f = (a / Math.PI) * 38;
      const i = Math.floor(f);
      const v = arr[i] * (1 - (f - i)) + arr[Math.min(63, i + 1)] * (f - i);
      // Speech sits low in the spectrum; lift the top so the whole circle moves.
      return v * (1 + (a / Math.PI) * 0.9);
    };

    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (now - accentAt > 1200) {
        accent = getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb').trim() || accent;
        accentAt = now;
      }
      const st = statusRef.current;
      const rgb = st === 'error' ? '255, 90, 110' : accent;

      const src = fftRef.current;
      let sum = 0;
      for (let i = 0; i < 64; i++) {
        const v = st === 'active' ? Math.min(1, src[i] ?? 0) : 0;
        fast[i] += (v - fast[i]) * (v > fast[i] ? 0.55 : 0.16);
        slow[i] += (v - slow[i]) * 0.06;
        if (i < 40) sum += fast[i];
      }
      const target = Math.min(1, (sum / 40) * 2.4);
      level += (target - level) * (target > level ? 0.5 : 0.12);
      energy += (level - energy) * 0.04;

      const R = size / OVERSCAN / 2;
      const A = (a: number) => `rgba(${rgb},${Math.max(0, Math.min(1, a)).toFixed(3)})`;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size, size);
      ctx.translate(size / 2, size / 2);
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'round';

      const glow = (path: () => void, width: number, alpha: number, color?: string) => {
        const c = (a: number) => (color ? `rgba(${color},${Math.max(0, Math.min(1, a)).toFixed(3)})` : A(a));
        ctx.strokeStyle = c(alpha * 0.22);
        ctx.lineWidth = width * 3.4;
        ctx.beginPath(); path(); ctx.stroke();
        ctx.strokeStyle = c(alpha);
        ctx.lineWidth = width;
        ctx.beginPath(); path(); ctx.stroke();
      };

      drawRef.current({
        ctx, R, t: now / 1000, dt, now, status: st, rgb, A, fast, slow, level, energy,
        live: st === 'active' ? 1 : st === 'listening' ? 0.75 : st === 'error' ? 0.7 : 0.42,
        still: reduce.matches, band, glow,
      });

      // The ring the core throws when something leaves it or arrives.
      for (let i = pulses.length - 1; i >= 0; i--) {
        const p = pulses[i];
        const age = (now - p.born) / 620;
        if (age >= 1) { pulses.splice(i, 1); continue; }
        const e = 1 - Math.pow(1 - age, 3);
        ctx.strokeStyle = A((1 - age) * 0.8 * p.strength);
        ctx.lineWidth = Math.max(1, R * 0.02 * (1 - age));
        ctx.beginPath(); ctx.arc(0, 0, R * (0.62 + e * 0.62), 0, TAU); ctx.stroke();
      }

      ctx.globalCompositeOperation = 'source-over';
    };

    // Idle cores only drift: about 20 frames a second is enough. Hidden or
    // minimised, the loop stops altogether (A77).
    const stop = pacedLoop(frame, () => statusRef.current === 'idle' && level < 0.02 && pulses.length === 0);
    return () => {
      stop();
      ro.disconnect();
      window.removeEventListener('jarvis:core-pulse', onPulse);
    };
  }, []);

  const pad = ((OVERSCAN - 1) / 2) * 100;
  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      className="pointer-events-none absolute"
      style={{ left: `-${pad}%`, top: `-${pad}%`, width: `${OVERSCAN * 100}%`, height: `${OVERSCAN * 100}%` }}
    />
  );
}

/** Polar helpers: canvas angle for "theta from straight down". */
export const down = (theta: number) => theta + Math.PI / 2;
export const px = (a: number, r: number) => Math.cos(a) * r;
export const py = (a: number, r: number) => Math.sin(a) * r;

/** A ring sector between two radii and two angles, as a closed path (call inside beginPath). */
export function sector(ctx: CanvasRenderingContext2D, r0: number, r1: number, a0: number, a1: number): void {
  ctx.arc(0, 0, r1, a0, a1);
  ctx.arc(0, 0, r0, a1, a0, true);
  ctx.closePath();
}
