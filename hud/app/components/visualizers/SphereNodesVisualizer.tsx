'use client';

/**
 * Sphere Nodes.
 *
 * A turning globe of linked nodes around the wordmark — a neural net in
 * three dimensions. Each band of latitude listens to part of the voice and
 * pushes its nodes outward, so the sphere bristles as he speaks. Packets of
 * light travel the links, three electrons circle on tilted orbits, and the
 * wordmark itself is made of particles that assemble on arrival and shiver
 * with each syllable.
 *
 * Plain 2D canvas with its own projection: it no longer loads a 3D engine.
 */

import { useEffect, useState } from 'react';
import { CoreCanvas, TAU, hash, type CoreFrame, type CoreProps } from './coreKit';

const NODES = 150;
const LINKS_PER_NODE = 3;
const PACKETS = 10;
const LOGO_MAX = 7000;

type V3 = [number, number, number];

interface LogoDot { x: number; y: number; sx: number; sy: number; seed: number }

function makeSphere() {
  // Evenly spread points on a unit sphere
  const base: V3[] = Array.from({ length: NODES }, (_, i) => {
    const y = 1 - (2 * (i + 0.5)) / NODES;
    const r = Math.sqrt(1 - y * y);
    const a = i * Math.PI * (3 - Math.sqrt(5));
    return [Math.cos(a) * r, y, Math.sin(a) * r];
  });
  // Each node links to its nearest few neighbours
  const links: Array<[number, number]> = [];
  const neighbours: number[][] = base.map(() => []);
  base.forEach((p, i) => {
    const near = base
      .map((q, j) => ({ j, d: (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2 }))
      .filter((o) => o.j !== i)
      .sort((a, b) => a.d - b.d)
      .slice(0, LINKS_PER_NODE);
    for (const { j } of near) {
      neighbours[i].push(j);
      if (i < j || !neighbours[j]?.includes(i)) links.push([i, j]);
    }
  });
  const packets = Array.from({ length: PACKETS }, (_, k) => ({ from: Math.floor(hash(k) * NODES), to: 0, p: hash(k + 3) }));
  packets.forEach((pk) => { pk.to = neighbours[pk.from][0]; });

  const orbits = [
    { tiltX: 1.15, tiltZ: 0.35, speed: 1.1, phase: 0 },
    { tiltX: 1.25, tiltZ: -0.9, speed: -0.8, phase: 2.1 },
    { tiltX: 0.55, tiltZ: 1.4, speed: 0.65, phase: 4.0 },
  ];

  let yaw = 0;
  let logo: LogoDot[] = [];
  let logoAspect = 0.28;
  let logoBorn = 0;
  const proj = new Float32Array(NODES * 4);   // x, y, depth(0 back … 1 front), amp

  /** Turns the wordmark image into dots. */
  const setLogo = (url: string) => {
    const img = new Image();
    img.onload = () => {
      const w = 300;
      const h = Math.max(1, Math.round((img.height / img.width) * w));
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      const g = c.getContext('2d', { willReadFrequently: true });
      if (!g) return;
      g.drawImage(img, 0, 0, w, h);
      let data: Uint8ClampedArray;
      try { data = g.getImageData(0, 0, w, h).data; } catch { return; }
      const dots: LogoDot[] = [];
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          if (data[(y * w + x) * 4 + 3] > 130) {
            const a = Math.random() * TAU, r = 0.6 + Math.random() * 0.9;
            dots.push({ x: x / w - 0.5, y: (y - h / 2) / w, sx: Math.cos(a) * r, sy: Math.sin(a) * r, seed: Math.random() });
          }
        }
      }
      // Thin evenly if the artwork is dense.
      const keep = Math.max(1, Math.ceil(dots.length / LOGO_MAX));
      logo = dots.filter((_, i) => i % keep === 0);
      logoAspect = h / w;
      logoBorn = performance.now();
    };
    img.src = url;
  };

  const draw = (f: CoreFrame) => {
    const { ctx, R, t, dt, now, A, fast, level, energy, live, glow, still } = f;
    if (!still) yaw += dt * (0.22 + energy * 1.7);
    const pitch = 0.38 + (still ? 0 : Math.sin(t * 0.31) * 0.12);
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const radius = R * 0.80;
    const cam = 3.2;

    /** Rotate, then project with a little perspective. */
    const project = (p: V3, scale: number): [number, number, number] => {
      const x = p[0] * cy + p[2] * sy;
      const z0 = -p[0] * sy + p[2] * cy;
      const y = p[1] * cp - z0 * sp;
      const z = p[1] * sp + z0 * cp;
      const k = (cam / (cam - z * scale)) * radius * scale;
      return [x * k, y * k, (z + 1) / 2];
    };

    /** Keeps the wordmark readable: things in front of it are dimmed. */
    const overLogo = (x: number, y: number, depth: number) => {
      if (depth < 0.5) return 1;
      const dx = Math.abs(x) / (R * 0.62), dyy = Math.abs(y) / (R * 0.2);
      return dx < 1 && dyy < 1 ? 0.18 + 0.82 * Math.max(dx, dyy) ** 3 : 1;
    };

    // Halo
    const halo = ctx.createRadialGradient(0, 0, radius * 0.3, 0, 0, radius * 1.3);
    halo.addColorStop(0, A((0.05 + level * 0.14) * live));
    halo.addColorStop(1, A(0));
    ctx.fillStyle = halo;
    ctx.beginPath(); ctx.arc(0, 0, radius * 1.3, 0, TAU); ctx.fill();

    // Nodes: each latitude band is pushed out by its part of the voice.
    for (let i = 0; i < NODES; i++) {
      const lat = (1 - base[i][1]) / 2;                        // 0 top … 1 bottom
      const amp = Math.min(1, fast[Math.min(63, Math.round((1 - lat) * 30))] * (1 + (1 - lat) * 0.8));
      const wob = still ? 0 : Math.sin(t * 2.2 + i * 1.7) * 0.012;
      const [x, y, d] = project(base[i], 1 + amp * 0.3 + level * 0.05 + wob);
      proj[i * 4] = x; proj[i * 4 + 1] = y; proj[i * 4 + 2] = d; proj[i * 4 + 3] = amp;
    }

    // Links
    ctx.lineWidth = 1;
    for (const [a, b] of links) {
      const d = (proj[a * 4 + 2] + proj[b * 4 + 2]) / 2;
      const amp = (proj[a * 4 + 3] + proj[b * 4 + 3]) / 2;
      const mx = (proj[a * 4] + proj[b * 4]) / 2, my = (proj[a * 4 + 1] + proj[b * 4 + 1]) / 2;
      ctx.strokeStyle = A((0.05 + d * d * 0.42 + amp * 0.4) * live * overLogo(mx, my, d));
      ctx.beginPath(); ctx.moveTo(proj[a * 4], proj[a * 4 + 1]); ctx.lineTo(proj[b * 4], proj[b * 4 + 1]); ctx.stroke();
    }

    // Packets of light running the links
    for (const pk of packets) {
      if (!still) pk.p += dt * (0.9 + energy * 3.5);
      if (pk.p >= 1) {
        pk.p = 0;
        const next = neighbours[pk.to];
        const from = pk.to;
        pk.to = next[Math.floor(Math.random() * next.length)];
        pk.from = from;
      }
      const x = proj[pk.from * 4] + (proj[pk.to * 4] - proj[pk.from * 4]) * pk.p;
      const y = proj[pk.from * 4 + 1] + (proj[pk.to * 4 + 1] - proj[pk.from * 4 + 1]) * pk.p;
      const d = proj[pk.from * 4 + 2];
      const a = (0.35 + d * 0.65) * live * overLogo(x, y, d);
      ctx.fillStyle = A(a * 0.3);
      ctx.beginPath(); ctx.arc(x, y, 5, 0, TAU); ctx.fill();
      ctx.fillStyle = `rgba(255,255,255,${a.toFixed(3)})`;
      ctx.beginPath(); ctx.arc(x, y, 1.5, 0, TAU); ctx.fill();
    }

    // Nodes on top of the links
    for (let i = 0; i < NODES; i++) {
      const x = proj[i * 4], y = proj[i * 4 + 1], d = proj[i * 4 + 2], amp = proj[i * 4 + 3];
      const a = (0.18 + d * 0.82) * live * overLogo(x, y, d);
      const s = 0.9 + d * 1.7 + amp * 3;
      ctx.fillStyle = A(a * 0.22);
      ctx.beginPath(); ctx.arc(x, y, s * 3, 0, TAU); ctx.fill();
      ctx.fillStyle = A(a);
      ctx.beginPath(); ctx.arc(x, y, s, 0, TAU); ctx.fill();
      if (amp > 0.4) {
        ctx.fillStyle = `rgba(255,255,255,${((amp - 0.4) * a).toFixed(3)})`;
        ctx.beginPath(); ctx.arc(x, y, s * 0.5, 0, TAU); ctx.fill();
      }
    }

    // Electrons on tilted orbits
    for (const o of orbits) {
      const ring = (u: number): [number, number, number] => {
        const ox = Math.cos(u), oz = Math.sin(u);
        // tilt about X, then about Z
        const y1 = -oz * Math.sin(o.tiltX), z1 = oz * Math.cos(o.tiltX);
        const x2 = ox * Math.cos(o.tiltZ) - y1 * Math.sin(o.tiltZ);
        const y2 = ox * Math.sin(o.tiltZ) + y1 * Math.cos(o.tiltZ);
        return project([x2, y2, z1], 1.22);
      };
      ctx.lineWidth = 1;
      for (let k = 0; k < 72; k++) {
        const p0 = ring((k / 72) * TAU), p1 = ring(((k + 1) / 72) * TAU);
        ctx.strokeStyle = A((0.06 + p0[2] * 0.3) * live);
        ctx.beginPath(); ctx.moveTo(p0[0], p0[1]); ctx.lineTo(p1[0], p1[1]); ctx.stroke();
      }
      const head = (still ? 0 : t) * o.speed * (1 + energy * 1.5) + o.phase;
      for (let k = 12; k >= 0; k--) {
        const p = ring(head - Math.sign(o.speed) * k * 0.035);
        const a = (1 - k / 13) * (0.3 + p[2] * 0.7) * live;
        ctx.fillStyle = A(a * (k === 0 ? 1 : 0.6));
        ctx.beginPath(); ctx.arc(p[0], p[1], k === 0 ? 2.6 : 1.6 * (1 - k / 16), 0, TAU); ctx.fill();
      }
      const p = ring(head);
      glow(() => ctx.arc(p[0], p[1], 4.5, 0, TAU), 1, (0.3 + p[2] * 0.6) * live);
    }

    // The wordmark, made of particles
    if (logo.length) {
      const w = R * 1.1;                         // same footprint as the image: 55% of the box
      const gather = still ? 1 : Math.min(1, (now - logoBorn) / 1300);
      const e = 1 - Math.pow(1 - gather, 3);
      const dot = Math.max(1, w / 300) * 1.15;
      // A syllable shears a few rows sideways, like a signal glitch.
      const glitchRow = level > 0.45 && !still ? Math.floor(hash(Math.floor(t * 24)) * 12) : -1;
      const glitchDx = (hash(Math.floor(t * 24) + 7) - 0.5) * w * 0.05;
      ctx.fillStyle = `rgba(255,255,255,${(0.55 + 0.4 * live).toFixed(3)})`;
      for (const p of logo) {
        const jitter = still ? 0 : level * 1.3;
        let x = (p.sx * R * (1 - e) + p.x * w * e) + (hash(p.seed * 91 + Math.floor(t * 30)) - 0.5) * jitter;
        const y = (p.sy * R * (1 - e) + p.y * w * e) + (hash(p.seed * 57 + Math.floor(t * 30)) - 0.5) * jitter;
        if (glitchRow >= 0 && Math.floor(((p.y / logoAspect) + 0.5) * 12) === glitchRow) x += glitchDx;
        ctx.fillRect(x - dot / 2, y - dot / 2, dot, dot);
      }
    }
  };

  return { draw, setLogo };
}

export function SphereNodesVisualizer({ fftData, status, logoUrl }: CoreProps & { logoUrl: string }) {
  const [core] = useState(makeSphere);
  useEffect(() => { core.setLogo(logoUrl); }, [core, logoUrl]);
  return <CoreCanvas fftData={fftData} status={status} draw={core.draw} />;
}
