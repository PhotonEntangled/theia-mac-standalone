'use client';

/**
 * Quarter Rings.
 *
 * Nine arcs, each about a quarter of a circle, drifting on their own slow
 * courses like a gyroscope finding level. Each listens to one part of the
 * voice: it thickens, stretches and brightens with it, and a hard syllable
 * kicks it round on a spring so the whole instrument snaps and settles as
 * he speaks. Afterimages trail each arc.
 */

import { useState } from 'react';
import { CoreCanvas, TAU, hash, px, py, sector, type CoreFrame, type CoreProps } from './coreKit';

const N = 9;
const GHOSTS = 4;

interface Arc {
  radius: number; thick: number; span: number; base: number;
  s1: number; s2: number; p1: number; p2: number; a1: number; a2: number;
  alpha: number; bin: number; dir: number;
  angle: number; vel: number; prev: number; kick: number;
  ghosts: number[];
}

function makeQuarterRings() {
  const arcs: Arc[] = Array.from({ length: N }, (_, i) => {
    const s1 = 0.12 + hash(i * 4.11) * 0.22;
    const base = hash(i * 5.73) * TAU;
    return {
      radius: 0.635 + (i / (N - 1)) * 0.335,
      thick: 0.008 + hash(i * 7.31) * 0.018,
      span: (Math.PI / 2) * (0.6 + hash(i * 2.89) * 0.7),
      base,
      s1, s2: s1 * 1.6180339887,
      p1: hash(i * 1.93) * TAU, p2: hash(i * 9.17) * TAU,
      a1: Math.PI * (0.65 + hash(i * 6.37) * 0.45),
      a2: Math.PI * (0.08 + hash(i * 2.03) * 0.18),
      alpha: 0.55 + hash(i * 8.71) * 0.45,
      bin: 1 + Math.floor(hash(i * 11.3) * 30),
      dir: i % 2 ? 1 : -1,
      angle: base, vel: 0, prev: 0, kick: 0,
      ghosts: [],
    };
  });
  let ghostAt = 0;

  return (f: CoreFrame) => {
    const { ctx, R, t, dt, now, A, fast, level, energy, live, glow, still } = f;

    // Soft bloom behind the arcs
    const bloom = ctx.createRadialGradient(0, 0, R * 0.5, 0, 0, R * 1.05);
    bloom.addColorStop(0, A((0.03 + level * 0.12) * live));
    bloom.addColorStop(1, A(0));
    ctx.fillStyle = bloom;
    ctx.beginPath(); ctx.arc(0, 0, R * 1.05, 0, TAU); ctx.fill();

    // The still white circle the arcs turn around, and a dotted track
    ctx.strokeStyle = `rgba(255,255,255,${(0.3 + level * 0.4) * live})`; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(0, 0, R * 0.575, 0, TAU); ctx.stroke();
    ctx.strokeStyle = A(0.4 * live);
    ctx.setLineDash([1.5, R * 0.03]);
    ctx.beginPath(); ctx.arc(0, 0, R * 0.605, 0, TAU); ctx.stroke();
    ctx.setLineDash([]);

    const sample = !still && now - ghostAt > 34;
    if (sample) ghostAt = now;
    const pace = still ? 0 : 0.75 + energy * 0.6;

    for (const arc of arcs) {
      const v = Math.min(1, fast[arc.bin] * 1.6);

      // Course: two slow oscillators at a golden-ratio beat, so it never repeats.
      const target = arc.base
        + Math.sin(t * arc.s1 * pace + arc.p1) * arc.a1
        + Math.sin(t * arc.s2 * pace + arc.p2) * arc.a2;

      // A syllable landing in this arc's band kicks it round.
      if (!still && v - arc.prev > 0.16 && now - arc.kick > 160) {
        arc.kick = now;
        arc.vel += arc.dir * (2.2 + v * 5.5);
        arc.dir = -arc.dir;
      }
      arc.prev = v;
      if (still) {
        arc.angle = target;
      } else {
        const acc = 9 * (target - arc.angle) - 3.4 * arc.vel;
        arc.vel += acc * dt;
        arc.angle += arc.vel * dt;
      }
      if (sample) { arc.ghosts.unshift(arc.angle); if (arc.ghosts.length > GHOSTS) arc.ghosts.pop(); }

      const r = R * arc.radius;
      const th = R * arc.thick * (1 + v * 1.9);
      const span = arc.span * (1 + v * 0.4);
      const a0 = arc.angle - span / 2, a1 = arc.angle + span / 2;
      const al = Math.min(1, arc.alpha * (0.75 + v * 0.6)) * live;

      // Afterimages
      arc.ghosts.forEach((g, k) => {
        if (Math.abs(g - arc.angle) < 0.004) return;
        ctx.fillStyle = A(al * 0.16 * (1 - k / GHOSTS));
        ctx.beginPath(); sector(ctx, r - th / 2, r + th / 2, g - span / 2, g + span / 2); ctx.fill();
      });

      // Body, lit outer edge, companion hairline
      ctx.fillStyle = A(al * 0.6);
      ctx.beginPath(); sector(ctx, r - th / 2, r + th / 2, a0, a1); ctx.fill();
      glow(() => ctx.arc(0, 0, r + th / 2, a0, a1), 1.3, al);
      ctx.strokeStyle = A(al * 0.45); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(0, 0, r - th / 2 - R * 0.012, a0 + span * 0.2, a1 - span * 0.2); ctx.stroke();

      // Graduations along the arc
      ctx.strokeStyle = A(al * 0.7); ctx.lineWidth = 1;
      const ticks = Math.max(3, Math.round(span / 0.11));
      for (let k = 0; k <= ticks; k++) {
        const a = a0 + (span * k) / ticks;
        const r0 = r + th / 2 + R * 0.006, r1 = r0 + R * (k % 4 === 0 ? 0.02 : 0.01);
        ctx.beginPath(); ctx.moveTo(px(a, r0), py(a, r0)); ctx.lineTo(px(a, r1), py(a, r1)); ctx.stroke();
      }

      // End nodes, and a tether from the leading end down to the track
      for (const a of [a0, a1]) {
        ctx.fillStyle = A(al * 0.3);
        ctx.beginPath(); ctx.arc(px(a, r), py(a, r), th * 0.9 + 2.5, 0, TAU); ctx.fill();
        ctx.fillStyle = `rgba(255,255,255,${al.toFixed(3)})`;
        ctx.beginPath(); ctx.arc(px(a, r), py(a, r), Math.max(1.3, th * 0.45), 0, TAU); ctx.fill();
      }
      const lead = arc.vel >= 0 ? a1 : a0;
      ctx.strokeStyle = A(al * (0.12 + v * 0.35)); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(px(lead, R * 0.605), py(lead, R * 0.605)); ctx.lineTo(px(lead, r - th / 2), py(lead, r - th / 2)); ctx.stroke();
    }
  };
}

export function QuarterRingsVisualizer({ fftData, status }: CoreProps) {
  const [draw] = useState(makeQuarterRings);
  return <CoreCanvas fftData={fftData} status={status} draw={draw} />;
}
