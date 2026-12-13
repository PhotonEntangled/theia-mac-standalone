'use client';

/**
 * Arc Reactor.
 *
 * A reactor rather than a picture of one: ten coils around the core charge
 * from the inside out as their part of the voice gets louder, plasma runs the
 * inner track, and hard syllables throw electric arcs between the inner ring
 * and the coils and a discharge of light past the housing.
 */

import { useState } from 'react';
import { CoreCanvas, TAU, down, hash, px, py, sector, type CoreFrame, type CoreProps } from './coreKit';

const COILS = 10;
const RAYS = 120;

interface Bolt { pts: Array<[number, number]>; born: number; life: number }

function makeArcReactor() {
  let spin = 0;
  let plasma = 0;
  let struts = 0;
  const bolts: Bolt[] = [];

  return (f: CoreFrame) => {
    const { ctx, R, t, dt, now, A, level, energy, live, band, glow, still } = f;
    const go = still ? 0 : 1;
    spin += dt * go * (0.06 + energy * 0.5);
    plasma += dt * go * (0.8 + energy * 5.5);
    struts -= dt * go * (0.12 + energy * 0.8);

    // ── Core glow ──
    const orb = ctx.createRadialGradient(0, 0, 0, 0, 0, R * 0.72);
    orb.addColorStop(0, A((0.10 + level * 0.3) * live));
    orb.addColorStop(0.6, A((0.04 + level * 0.1) * live));
    orb.addColorStop(1, A(0));
    ctx.fillStyle = orb;
    ctx.beginPath(); ctx.arc(0, 0, R * 0.72, 0, TAU); ctx.fill();

    // ── Discharge: light thrown past the housing, per band ──
    ctx.lineWidth = Math.max(1.5, R * 0.011);
    for (let i = 0; i < RAYS; i++) {
      const theta = (i / RAYS) * TAU - Math.PI;
      const amp = Math.min(1.2, band(theta)) * (0.7 + 0.3 * Math.sin(t * (3 + hash(i) * 5) + hash(i + 9) * TAU));
      if (amp < 0.04) continue;
      const a = down(theta);
      const r0 = R * 1.0, r1 = r0 + R * amp * 0.27;
      const g = ctx.createLinearGradient(px(a, r0), py(a, r0), px(a, r1), py(a, r1));
      g.addColorStop(0, A(amp * 0.85 * live));
      g.addColorStop(1, A(0));
      ctx.strokeStyle = g;
      ctx.beginPath(); ctx.moveTo(px(a, r0), py(a, r0)); ctx.lineTo(px(a, r1), py(a, r1)); ctx.stroke();
    }

    // ── Housing: double ring with bolts ──
    glow(() => ctx.arc(0, 0, R * 0.985, 0, TAU), 1.4, 0.7 * live);
    ctx.strokeStyle = A(0.35 * live); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(0, 0, R * 0.945, 0, TAU); ctx.stroke();
    for (let i = 0; i < COILS; i++) {
      const a = spin + ((i + 0.5) / COILS) * TAU;
      ctx.fillStyle = A(0.9 * live);
      ctx.beginPath(); ctx.arc(px(a, R * 0.965), py(a, R * 0.965), Math.max(1.5, R * 0.012), 0, TAU); ctx.fill();
    }

    // ── Coils ──
    const gap = 0.055;
    const rIn = R * 0.705, rOut = R * 0.915;
    for (let i = 0; i < COILS; i++) {
      const a0 = spin + (i / COILS) * TAU + gap;
      const a1 = spin + ((i + 1) / COILS) * TAU - gap;
      const mid = (a0 + a1) / 2;
      const e = Math.min(1, band(mid - Math.PI / 2) * 1.25);

      // Body
      ctx.fillStyle = A((0.07 + e * 0.2) * live);
      ctx.beginPath(); sector(ctx, rIn, rOut, a0, a1); ctx.fill();
      // Charge rising from the inner edge
      const charge = rIn + (rOut - rIn) * (0.06 + e * 0.94);
      ctx.fillStyle = A((0.16 + e * 0.5) * live);
      ctx.beginPath(); sector(ctx, rIn, charge, a0, a1); ctx.fill();
      // Windings
      ctx.lineWidth = 1;
      for (let k = 1; k <= 5; k++) {
        const r = rIn + ((rOut - rIn) * k) / 6;
        ctx.strokeStyle = A((r <= charge ? 0.75 : 0.2) * live);
        ctx.beginPath(); ctx.arc(0, 0, r, a0 + 0.02, a1 - 0.02); ctx.stroke();
      }
      // Frame, and a hot leading edge on the charge
      ctx.strokeStyle = A((0.45 + e * 0.5) * live); ctx.lineWidth = 1.2;
      ctx.beginPath(); sector(ctx, rIn, rOut, a0, a1); ctx.stroke();
      if (e > 0.05) {
        glow(() => ctx.arc(0, 0, charge, a0, a1), Math.max(1.4, R * 0.008), e * live);
        ctx.strokeStyle = `rgba(255,255,255,${(e * 0.7 * live).toFixed(3)})`; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(0, 0, charge, a0, a1); ctx.stroke();
      }
    }

    // ── Inner ring, struts, and plasma on the inner track ──
    glow(() => ctx.arc(0, 0, R * 0.62, 0, TAU), 1.3, (0.6 + level * 0.4) * live);
    ctx.lineWidth = Math.max(2, R * 0.014);
    for (let k = 0; k < 3; k++) {
      const a = struts + (k / 3) * TAU;
      ctx.strokeStyle = A(0.8 * live);
      ctx.beginPath(); ctx.moveTo(px(a, R * 0.62), py(a, R * 0.62)); ctx.lineTo(px(a, R * 0.695), py(a, R * 0.695)); ctx.stroke();
    }
    if (!still) {
      for (const dir of [1, -1]) {
        for (let k = 0; k < 28; k++) {
          const a = dir * plasma - dir * k * 0.03 + (dir < 0 ? Math.PI : 0);
          ctx.strokeStyle = A((1 - k / 28) * (0.5 + level * 0.5) * live);
          ctx.lineWidth = Math.max(1.5, R * 0.014) * (1 - k / 40);
          ctx.beginPath(); ctx.arc(0, 0, R * 0.66, a - 0.035, a); ctx.stroke();
        }
      }
    }

    // ── Electric arcs on hard syllables ──
    if (!still && level > 0.3 && bolts.length < 5 && Math.random() < level * 0.4) {
      const a = Math.random() * TAU;
      const a2 = a + (Math.random() - 0.5) * 0.5;
      const pts: Array<[number, number]> = [];
      const steps = 7;
      for (let k = 0; k <= steps; k++) {
        const u = k / steps;
        const ang = a + (a2 - a) * u + (k > 0 && k < steps ? (Math.random() - 0.5) * 0.09 : 0);
        const r = R * (0.62 + u * 0.085) + (k > 0 && k < steps ? (Math.random() - 0.5) * R * 0.02 : 0);
        pts.push([px(ang, r), py(ang, r)]);
      }
      bolts.push({ pts, born: now, life: 70 + Math.random() * 90 });
    }
    for (let i = bolts.length - 1; i >= 0; i--) {
      const b = bolts[i];
      const age = (now - b.born) / b.life;
      if (age >= 1) { bolts.splice(i, 1); continue; }
      const trace = () => { ctx.moveTo(b.pts[0][0], b.pts[0][1]); for (let k = 1; k < b.pts.length; k++) ctx.lineTo(b.pts[k][0], b.pts[k][1]); };
      glow(trace, 1.6, 1 - age);
      ctx.strokeStyle = `rgba(255,255,255,${(1 - age).toFixed(3)})`; ctx.lineWidth = 0.9;
      ctx.beginPath(); trace(); ctx.stroke();
    }
  };
}

export function ArcReactorVisualizer({ fftData, status }: CoreProps) {
  const [draw] = useState(makeArcReactor);
  return <CoreCanvas fftData={fftData} status={status} draw={draw} />;
}
