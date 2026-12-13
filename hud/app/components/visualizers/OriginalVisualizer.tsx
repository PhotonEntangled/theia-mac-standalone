'use client';

/**
 * Original — the layered instrument HUD, drawn live instead of from images.
 *
 * The same parts as before: a graduated tick ring, a ring with bump-outs, a
 * slotted ring, the amber arc that swings like a pendulum and a sweep hand
 * that ratchets round. The slotted ring is now a level meter — its slots light
 * with the voice as they pass — and the pendulum and hand are thrown further
 * by louder speech.
 */

import { useState } from 'react';
import { CoreCanvas, TAU, px, py, sector, type CoreFrame, type CoreProps } from './coreKit';

const AMBER = '255, 181, 71';
const SLOTS = 54;

function makeOriginal() {
  let tick = 0, outer = 0, slots = 0;
  let amber = -0.5, amberVel = 0;
  let hand = -0.4, handVel = 0, nextTick = 0, handDir = 1;

  const spring = (pos: number, vel: number, target: number, k: number, d: number, dt: number): [number, number] => {
    const v = vel + (k * (target - pos) - d * vel) * dt;
    return [pos + v * dt, v];
  };

  return (f: CoreFrame) => {
    const { ctx, R, t, dt, A, level, energy, live, band, glow, still, status } = f;
    const pace = still ? 0 : status === 'active' ? 1 + energy * 1.2 : status === 'listening' ? 0.85 : 0.6;
    tick -= dt * pace * 0.14;
    outer += dt * pace * 0.24;
    slots -= dt * pace * 0.38;

    const amberC = (a: number) => `rgba(${status === 'error' ? '255, 90, 110' : AMBER},${Math.max(0, Math.min(1, a)).toFixed(3)})`;

    // ── Tick ring: graduations, slow counter-clockwise ──
    ctx.save();
    ctx.rotate(tick);
    for (let i = 0; i < 180; i++) {
      const a = (i / 180) * TAU;
      const major = i % 15 === 0, mid = i % 5 === 0;
      const r0 = R * (major ? 0.925 : mid ? 0.95 : 0.962), r1 = R * 0.985;
      ctx.strokeStyle = A((major ? 0.9 : mid ? 0.5 : 0.24) * live);
      ctx.lineWidth = major ? 1.8 : 1;
      ctx.beginPath(); ctx.moveTo(px(a, r0), py(a, r0)); ctx.lineTo(px(a, r1), py(a, r1)); ctx.stroke();
    }
    // Three index pointers
    for (let k = 0; k < 3; k++) {
      const a = (k / 3) * TAU + 0.3;
      ctx.fillStyle = A(0.95 * live);
      ctx.beginPath();
      ctx.moveTo(px(a, R * 0.905), py(a, R * 0.905));
      ctx.lineTo(px(a - 0.022, R * 0.945), py(a - 0.022, R * 0.945));
      ctx.lineTo(px(a + 0.022, R * 0.945), py(a + 0.022, R * 0.945));
      ctx.closePath(); ctx.fill();
    }
    ctx.restore();

    // ── Outer ring with bump-outs, slow clockwise ──
    ctx.save();
    ctx.rotate(outer);
    glow(() => ctx.arc(0, 0, R * 0.855, 0, TAU), Math.max(1.4, R * 0.009), 0.8 * live);
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * TAU;
      const w = k % 2 ? 0.2 : 0.11;
      ctx.fillStyle = A(0.55 * live);
      ctx.beginPath(); sector(ctx, R * 0.855, R * 0.895, a - w / 2, a + w / 2); ctx.fill();
      ctx.strokeStyle = A(0.9 * live); ctx.lineWidth = 1;
      ctx.beginPath(); sector(ctx, R * 0.855, R * 0.895, a - w / 2, a + w / 2); ctx.stroke();
      // Short inner dash between bump-outs
      ctx.strokeStyle = A(0.4 * live);
      ctx.beginPath(); ctx.arc(0, 0, R * 0.83, a + 0.28, a + 0.76); ctx.stroke();
    }
    ctx.restore();

    // ── Slotted ring: a level meter the voice lights as the slots pass ──
    {
      const r0 = R * 0.735, r1 = R * 0.80;
      const step = TAU / SLOTS;
      for (let i = 0; i < SLOTS; i++) {
        const a0 = slots + i * step + step * 0.14;
        const a1 = slots + (i + 1) * step - step * 0.14;
        const wide = i % 9 === 0;
        const v = Math.min(1, band((a0 + a1) / 2 - Math.PI / 2) * 1.2);
        ctx.fillStyle = A((0.13 + v * 0.75) * live);
        ctx.beginPath(); sector(ctx, wide ? r0 - R * 0.012 : r0, r0 + (r1 - r0) * (0.45 + v * 0.55), a0, a1); ctx.fill();
        if (v > 0.35) {
          ctx.fillStyle = `rgba(255,255,255,${((v - 0.35) * 0.7 * live).toFixed(3)})`;
          ctx.beginPath(); sector(ctx, r0, r0 + (r1 - r0) * 0.3, a0, a1); ctx.fill();
        }
      }
      ctx.strokeStyle = A(0.35 * live); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(0, 0, R * 0.815, 0, TAU); ctx.stroke();
    }

    // ── Amber arc: a sprung pendulum, thrown further by louder speech ──
    {
      const target = -0.26 + Math.sin(t * 0.28) * (0.84 + level * 0.9);
      if (still) amber = target; else [amber, amberVel] = spring(amber, amberVel, target, 2.6, 3.0, dt);
      const span = 1.9;
      const a0 = amber - Math.PI / 2 - span / 2, a1 = a0 + span;
      const r = R * 0.675, th = R * 0.026;
      ctx.fillStyle = amberC(0.22 * live);
      ctx.beginPath(); sector(ctx, r - th / 2, r + th / 2, a0, a1); ctx.fill();
      glow(() => ctx.arc(0, 0, r + th / 2, a0, a1), 1.5, 0.95 * live, status === 'error' ? '255, 90, 110' : AMBER);
      ctx.strokeStyle = amberC(0.6 * live); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(0, 0, r - th / 2, a0, a1); ctx.stroke();
      for (let k = 0; k <= 8; k++) {
        const a = a0 + (span * k) / 8;
        ctx.strokeStyle = amberC((k === 0 || k === 8 ? 1 : 0.6) * live);
        ctx.lineWidth = k === 0 || k === 8 ? 2 : 1;
        ctx.beginPath(); ctx.moveTo(px(a, r - th / 2), py(a, r - th / 2)); ctx.lineTo(px(a, r + th * (k === 0 || k === 8 ? 1.3 : 0.5)), py(a, r + th * (k === 0 || k === 8 ? 1.3 : 0.5))); ctx.stroke();
      }
    }

    // ── Sweep hand: ratchets round in ticks, with a fading wake ──
    {
      const interval = status === 'active' ? 0.9 - level * 0.4 : status === 'listening' ? 1.3 : 2.0;
      if (!still && t >= nextTick) {
        nextTick = t + interval + (Math.random() * 0.3 - 0.15);
        handDir = Math.sign(Math.sin(t * 0.18)) || 1;
        handVel += handDir * (1.1 + Math.random() * 0.5 + level * 1.6);
      }
      const target = -0.35 + Math.sin(t * 0.22) * 0.96;
      if (still) hand = target; else [hand, handVel] = spring(hand, handVel, target, 1.6, 2.8, dt);
      const a = hand - Math.PI / 2;
      const wake = Math.max(-0.7, Math.min(0.7, -handVel * 0.35));
      for (let k = 0; k < 14; k++) {
        const u0 = k / 14, u1 = (k + 1) / 14;
        ctx.fillStyle = A((1 - u0) * 0.2 * live);
        ctx.beginPath(); sector(ctx, R * 0.605, R * 0.915, Math.min(a + wake * u0, a + wake * u1), Math.max(a + wake * u0, a + wake * u1)); ctx.fill();
      }
      glow(() => { ctx.moveTo(px(a, R * 0.605), py(a, R * 0.605)); ctx.lineTo(px(a, R * 0.915), py(a, R * 0.915)); }, 1.6, live);
      ctx.fillStyle = `rgba(255,255,255,${live.toFixed(3)})`;
      const tip = R * 0.915, d = R * 0.018;
      ctx.beginPath();
      ctx.moveTo(px(a, tip + d), py(a, tip + d));
      ctx.lineTo(px(a + d / tip, tip), py(a + d / tip, tip));
      ctx.lineTo(px(a, tip - d), py(a, tip - d));
      ctx.lineTo(px(a - d / tip, tip), py(a - d / tip, tip));
      ctx.closePath(); ctx.fill();
    }

    // ── Inner hairline around the wordmark ──
    ctx.strokeStyle = A((0.4 + level * 0.4) * live); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(0, 0, R * 0.59, 0, TAU); ctx.stroke();
  };
}

export function OriginalVisualizer({ fftData, status }: CoreProps) {
  const [draw] = useState(makeOriginal);
  return <CoreCanvas fftData={fftData} status={status} draw={draw} />;
}
