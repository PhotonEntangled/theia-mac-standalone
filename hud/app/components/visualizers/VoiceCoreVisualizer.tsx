'use client';

/**
 * Voice Core — the default Jarvis rings.
 *
 * Built to read as speech rather than as a spectrum analyser: the main ring is
 * a closed waveform that swells from the bottom up both sides at once (the way
 * a mouth opens), a mirrored voice line sits under the wordmark, and louder
 * syllables throw particles outward. Instrument rings around it turn faster
 * while he talks. Everything is one canvas, drawn from refs, so it never asks
 * React to re-render.
 */

import { useEffect, useRef } from 'react';
import { pacedLoop } from '../../lib/windowActivity';

interface Props {
  fftData: number[];
  status: 'idle' | 'listening' | 'active' | 'error';
  /** 0–1 while the boot intro assembles the core; omit once it is running. */
  boot?: number;
  /** The mirrored voice line under the wordmark. Off when something covers the centre. */
  voiceLine?: boolean;
}

interface Breath { a: number; r: number; v: number; w: number; born: number; life: number }
interface Pulse { born: number; strength: number }

const TAU = Math.PI * 2;
/** The canvas is this much larger than its box, so particles can leave the rings. */
const OVERSCAN = 1.32;
const RING_POINTS = 168;
const SPOKES = 96;

export function VoiceCoreVisualizer({ fftData, status, boot, voiceLine = true }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fftRef = useRef(fftData);
  const statusRef = useRef(status);
  const bootRef = useRef(boot);
  const voiceLineRef = useRef(voiceLine);

  useEffect(() => { fftRef.current = fftData; }, [fftData]);
  useEffect(() => { statusRef.current = status; }, [status]);
  useEffect(() => { bootRef.current = boot; }, [boot]);
  useEffect(() => { voiceLineRef.current = voiceLine; }, [voiceLine]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    let size = 0;           // CSS px of the canvas (square)
    let dpr = 1;
    let rgb = '34, 211, 238';
    let rgbAt = -1e9;
    let last = performance.now();
    let spinA = 0, spinB = 0, spinC = 0;
    let level = 0;          // smoothed loudness 0–1
    let energy = 0;         // slower follower, drives glow and spin
    let lastBreath = 0;
    const fast = new Float32Array(64);   // quick follower: the live ring
    const slow = new Float32Array(64);   // slow follower: the echo ring
    const breaths: Breath[] = [];
    const pulses: Pulse[] = [];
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
      const strength = (e as CustomEvent<{ strength?: number }>).detail?.strength ?? 1;
      pulses.push({ born: performance.now(), strength });
      if (pulses.length > 6) pulses.shift();
    };
    window.addEventListener('jarvis:core-pulse', onPulse);

    /** Loudness at an angle: 0 at the bottom, rising symmetrically to the top. */
    const ampAt = (arr: Float32Array, theta: number) => {
      // theta measured from straight down, folded to 0..PI
      let t = Math.abs(theta) % TAU;
      if (t > Math.PI) t = TAU - t;
      const f = (t / Math.PI) * 38;
      const i = Math.floor(f);
      const frac = f - i;
      const v = arr[i] * (1 - frac) + arr[Math.min(63, i + 1)] * frac;
      // Speech sits low in the spectrum; lift the upper half so the top of the ring moves too.
      return v * (1 + (t / Math.PI) * 0.9);
    };

    const draw = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (now - rgbAt > 1200) {
        rgb = getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb').trim() || rgb;
        rgbAt = now;
      }

      const st = statusRef.current;
      const col = st === 'error' ? '255, 90, 110' : rgb;
      const b = bootRef.current;
      const bootT = b === undefined ? 1 : Math.max(0, Math.min(1, b));
      const still = reduce.matches;

      // Follow the spectrum: fast attack, slower release, so syllables punch and settle.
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

      const live = st === 'active' ? 1 : st === 'listening' ? 0.75 : st === 'error' ? 0.7 : 0.42;
      const speed = still ? 0 : 1;
      spinA += dt * speed * (0.10 + energy * 0.9);
      spinB -= dt * speed * (0.16 + energy * 1.4);
      spinC += dt * speed * (st === 'listening' ? 2.6 : 0.05);

      const c = size / 2;
      const R = (size / OVERSCAN) / 2;        // radius of the real box
      const t = now / 1000;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size, size);
      ctx.translate(c, c);
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineCap = 'butt';

      const A = (a: number) => `rgba(${col},${Math.max(0, Math.min(1, a)).toFixed(3)})`;

      // ── Soft core glow, brighter while speaking ──
      const glow = ctx.createRadialGradient(0, 0, R * 0.2, 0, 0, R * 1.05);
      glow.addColorStop(0, A((0.05 + level * 0.14) * live * bootT));
      glow.addColorStop(0.62, A((0.03 + level * 0.08) * live * bootT));
      glow.addColorStop(1, A(0));
      ctx.fillStyle = glow;
      ctx.beginPath(); ctx.arc(0, 0, R * 1.05, 0, TAU); ctx.fill();

      // ── Outer tick ring ──
      {
        const n = 144;
        const shown = Math.round(n * Math.min(1, bootT * 1.4));
        ctx.save();
        ctx.rotate(spinA);
        for (let i = 0; i < shown; i++) {
          const major = i % 12 === 0;
          const mid = i % 4 === 0;
          const a = (i / n) * TAU;
          const r0 = R * (major ? 0.945 : mid ? 0.958 : 0.966);
          const r1 = R * 0.985;
          ctx.strokeStyle = A((major ? 0.85 : mid ? 0.45 : 0.22) * live);
          ctx.lineWidth = major ? 1.6 : 1;
          ctx.beginPath();
          ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
          ctx.lineTo(Math.cos(a) * r1, Math.sin(a) * r1);
          ctx.stroke();
        }
        ctx.restore();
      }

      // ── Segmented instrument arcs ──
      {
        const sweep = Math.min(1, bootT * 1.2);
        ctx.save();
        ctx.rotate(spinB);
        ctx.lineWidth = Math.max(1.5, R * 0.014);
        const segs: Array<[number, number, number]> = [[0.05, 0.27, 0.9], [0.36, 0.52, 0.55], [0.6, 0.93, 0.9]];
        for (const [s, e, a] of segs) {
          ctx.strokeStyle = A(a * live);
          ctx.beginPath();
          ctx.arc(0, 0, R * 0.905, s * TAU, (s + (e - s) * sweep) * TAU);
          ctx.stroke();
        }
        // A thin full ring just inside, with small gaps
        ctx.lineWidth = 1;
        ctx.strokeStyle = A(0.3 * live);
        ctx.setLineDash([R * 0.05, R * 0.012]);
        ctx.beginPath(); ctx.arc(0, 0, R * 0.872, 0, TAU * sweep); ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }

      // ── Connecting: a comet runs the instrument ring ──
      if (st === 'listening' && !still) {
        for (let i = 0; i < 26; i++) {
          const a = spinC - i * 0.035;
          ctx.strokeStyle = A(0.9 * (1 - i / 26));
          ctx.lineWidth = Math.max(2, R * 0.02) * (1 - i / 40);
          ctx.beginPath(); ctx.arc(0, 0, R * 0.905, a - 0.04, a); ctx.stroke();
        }
      }

      // ── Spokes: fine radial lines that jump with each band ──
      {
        const shown = Math.round(SPOKES * Math.min(1, bootT * 1.3));
        ctx.lineWidth = 1.2;
        for (let i = 0; i < shown; i++) {
          const theta = (i / SPOKES) * TAU - Math.PI;      // from straight down
          const amp = ampAt(fast, theta);
          const ang = theta + Math.PI / 2;                 // canvas angle: down = +90°
          const r0 = R * 0.80;
          const r1 = r0 + R * (0.012 + amp * 0.062);
          ctx.strokeStyle = A((0.32 + amp * 0.68) * live);
          ctx.beginPath();
          ctx.moveTo(Math.cos(ang) * r0, Math.sin(ang) * r0);
          ctx.lineTo(Math.cos(ang) * r1, Math.sin(ang) * r1);
          ctx.stroke();
        }
      }

      // ── The voice ring ──
      {
        const base = R * 0.675 * (0.25 + 0.75 * Math.min(1, bootT * 1.15));
        const breathe = still ? 0 : Math.sin(t * 1.3) * R * 0.006;
        const reach = R * 0.135;
        const outer: Array<[number, number]> = [];
        const inner: Array<[number, number]> = [];
        const echo: Array<[number, number]> = [];
        for (let i = 0; i <= RING_POINTS; i++) {
          const theta = (i / RING_POINTS) * TAU - Math.PI;
          const ang = theta + Math.PI / 2;
          const amp = ampAt(fast, theta);
          const ripple = still ? 0 : Math.sin(theta * 7 + t * 5) * R * 0.006 * level;
          const ro = base + breathe + amp * reach + ripple;
          const ri = base + breathe - amp * reach * 0.34;
          const re = base + breathe + ampAt(slow, theta) * reach * 1.45 + R * 0.012;
          const cs = Math.cos(ang), sn = Math.sin(ang);
          outer.push([cs * ro, sn * ro]);
          inner.push([cs * ri, sn * ri]);
          echo.push([cs * re, sn * re]);
        }
        const trace = (pts: Array<[number, number]>, reverse = false) => {
          if (reverse) {
            for (let i = pts.length - 1; i >= 0; i--) ctx.lineTo(pts[i][0], pts[i][1]);
          } else {
            ctx.moveTo(pts[0][0], pts[0][1]);
            for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
          }
        };

        // Band between the inner and outer edge
        ctx.fillStyle = A((0.10 + level * 0.22) * live * bootT);
        ctx.beginPath(); trace(outer); trace(inner, true); ctx.closePath(); ctx.fill();

        // Echo: where the voice was a moment ago
        ctx.strokeStyle = A(0.3 * live * bootT);
        ctx.lineWidth = 1;
        ctx.beginPath(); trace(echo); ctx.stroke();

        // Wide soft pass, then the crisp edge
        ctx.lineJoin = 'round';
        ctx.strokeStyle = A((0.16 + level * 0.25) * live * bootT);
        ctx.lineWidth = Math.max(4, R * 0.03);
        ctx.beginPath(); trace(outer); ctx.stroke();
        ctx.strokeStyle = A((0.75 + level * 0.25) * live * bootT);
        ctx.lineWidth = Math.max(1.4, R * 0.008);
        ctx.beginPath(); trace(outer); ctx.stroke();
        ctx.strokeStyle = `rgba(255,255,255,${(0.25 + level * 0.5) * live * bootT})`;
        ctx.lineWidth = 0.8;
        ctx.beginPath(); trace(outer); ctx.stroke();

        // Inner hairline hugging the wordmark
        ctx.strokeStyle = A(0.35 * live * bootT);
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(0, 0, R * 0.60, 0, TAU); ctx.stroke();
        for (let k = 0; k < 4; k++) {
          const a = (k / 4) * TAU + Math.PI / 4;
          ctx.strokeStyle = A(0.8 * live * bootT);
          ctx.lineWidth = 2;
          ctx.beginPath(); ctx.arc(0, 0, R * 0.60, a - 0.06, a + 0.06); ctx.stroke();
        }

        // Louder syllables throw particles off the ring.
        if (!still && st === 'active' && level > 0.12 && now - lastBreath > 26 && breaths.length < 150) {
          lastBreath = now;
          const count = level > 0.45 ? 3 : 1;
          for (let k = 0; k < count; k++) {
            const theta = (Math.random() - 0.5) * TAU;
            const amp = ampAt(fast, theta);
            if (Math.random() > 0.25 + amp) continue;
            breaths.push({
              a: theta + Math.PI / 2,
              r: base + amp * reach,
              v: R * (0.22 + Math.random() * 0.5 + level * 0.5),
              w: (Math.random() - 0.5) * 0.5,
              born: now,
              life: 520 + Math.random() * 520,
            });
          }
        }
      }

      // ── Breath particles ──
      for (let i = breaths.length - 1; i >= 0; i--) {
        const p = breaths[i];
        const age = (now - p.born) / p.life;
        if (age >= 1) { breaths.splice(i, 1); continue; }
        p.r += p.v * dt * (1 - age * 0.6);
        p.a += p.w * dt;
        const x = Math.cos(p.a) * p.r, y = Math.sin(p.a) * p.r;
        const a = (1 - age) * 0.9;
        ctx.fillStyle = A(a * 0.25);
        ctx.beginPath(); ctx.arc(x, y, 3.6, 0, TAU); ctx.fill();
        ctx.fillStyle = A(a);
        ctx.beginPath(); ctx.arc(x, y, 1.2, 0, TAU); ctx.fill();
      }

      // ── Voice line under the wordmark ──
      if (voiceLineRef.current && bootT > 0.6) {
        const n = 25;                       // bars each side of centre
        const y = R * 0.335;
        const half = R * 0.36;
        const gap = half / n;
        const bw = Math.max(1.2, gap * 0.46);
        const fade = (bootT - 0.6) / 0.4;
        for (let i = -n; i <= n; i++) {
          const d = Math.abs(i) / n;                       // 0 centre → 1 edge
          const v = fast[Math.min(63, Math.round(d * 30))] * (1 - d * 0.55);
          const wob = still ? 0 : (0.5 + 0.5 * Math.sin(t * 9 + i * 0.9)) * level * 0.25;
          const hgt = Math.max(1.4, (v + wob) * R * 0.15);
          ctx.fillStyle = A((0.28 + v * 0.72) * live * fade * (1 - d * 0.5));
          ctx.fillRect(i * gap - bw / 2, y - hgt / 2, bw, hgt);
        }
      }

      // ── Pulses: something left the core, or arrived ──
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

    // Nothing to follow while idle: the rings only drift, so about 20 frames a
    // second is enough. Hidden or minimised, the loop stops altogether (A77).
    const calm = () => statusRef.current === 'idle' && level < 0.02 && pulses.length === 0
      && (bootRef.current === undefined || bootRef.current >= 1);
    const stop = pacedLoop(draw, calm);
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
