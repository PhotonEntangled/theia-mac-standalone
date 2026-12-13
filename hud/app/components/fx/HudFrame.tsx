'use client';

/**
 * The outline around the home screen.
 *
 * One continuous line runs round the window with its corners cut, and
 * trapezoid notches pressed into it. Nothing on it is lettered; the shapes
 * are the readout:
 *
 *   A notch on an edge        a widget is open nearest that spot. The notch
 *                             is as wide as the widget is, slides with it as
 *                             it is dragged, and closes when it does.
 *   ...with slashes           that widget is live picture: a camera, a map,
 *                             an image.
 *   The wide notch, top       Jarvis's voice. Hollow when he is asleep,
 *                             slashes drifting while he listens, running
 *                             fast for a moment when he answers, red and
 *                             flickering when the voice link has failed.
 *   Notches rising, bottom    work in hand: one per tool Jarvis is running,
 *                             slashes marching. It fills and drops away when
 *                             the tool succeeds, and holds red when it fails.
 *   Top-left corner           the network: filled when this computer is
 *                             online, a red blinking outline when it is not.
 *   Top-right corner          the voice link: filled while a conversation is
 *                             open.
 *   Slashes by the bottom     processor (left) and memory (right) in use, six
 *   corners                   marks each, turning amber when nearly full.
 *   The pointer under the     the time of day, midnight at the left corner
 *   bottom edge               and midnight again at the right, with a tick
 *                             at each quarter of the day.
 *
 * A glint runs round the line whenever Jarvis says something.
 *
 * It is one canvas, drawn only as often as something on it is moving, and it
 * never takes the pointer.
 */

import { useEffect, useRef } from 'react';
import { hudFrameState, onHudFrameChange } from '../../lib/hudFrame';
import { subscribeAgentActivity } from '../../lib/agentActivity';

// ── Geometry (CSS pixels) ───────────────────────────────────────────────────
const INSET = 10;        // gap between the window edge and the line
const TOP = 38;          // the line's top edge sits under the title rail
const CUT = 18;          // how much is cut off each corner
const GAP = 10;          // least room between two notches
const EDGE_PAD = 26;     // notches keep this far from a corner

type Edge = 0 | 1 | 2 | 3; // top, right, bottom, left
type Tone = 'accent' | 'warn' | 'bad';

interface Notch {
  key: string;
  edge: Edge;
  /** Centre along the edge, in screen coordinates (x for top/bottom, y for the sides). */
  pos: number;
  width: number;
  depth: number;
  /** 0 = open notch, up to 1 = fully slashed. */
  hatch: number;
  /** Slash travel in px per second; 0 stands still. */
  march: number;
  tone: Tone;
  /** How strongly the inner edge is lit, 0 to 1. */
  glow: number;
  /** 1 fills the notch solid (a tool that has just succeeded). */
  fill: number;
  /** Stays where it is when notches crowd; the others move round it. */
  fixed?: boolean;
}

interface Live extends Notch {
  // The drawn values, easing toward the wanted ones above.
  cPos: number; cWidth: number; cDepth: number; cHatch: number; cGlow: number; cFill: number;
  phase: number;
  leaving: boolean;
  bornAt: number;
}

interface Tool { id: string; phase: 'run' | 'ok' | 'fail'; until: number; slot: number }

const TONES: Record<Exclude<Tone, 'accent'>, string> = { warn: '251,191,36', bad: '248,113,113' };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const easeOut = (t: number) => 1 - Math.pow(1 - clamp(t, 0, 1), 3);

export function HudFrame() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let W = 0, H = 0, dpr = 1;
    let accent = '34,211,238';
    let raf = 0;
    let alive = true;
    let last = performance.now();
    let lastDraw = 0;
    let introAt = performance.now();
    const INTRO_MS = reduce ? 0 : 1500;

    const notches = new Map<string, Live>();
    const tools = new Map<string, Tool>();
    let glints: Array<{ at: number; dir: 1 | -1; tone: Tone }> = [];
    let voiceBurstUntil = 0;
    let heardUntil = 0;
    let cpu = 0, mem = 0;
    let online = navigator.onLine;

    // ── Sources ───────────────────────────────────────────────────────────
    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = window.innerWidth;
      H = window.innerHeight;
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      lastDraw = 0;
    };
    resize();
    window.addEventListener('resize', resize);

    const readAccent = () => {
      const value = getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb').trim();
      if (/^\d+\s*,\s*\d+\s*,\s*\d+$/.test(value)) accent = value.replace(/\s+/g, '');
    };
    readAccent();
    const accentTimer = window.setInterval(readAccent, 2000);

    const onTool = (detail: { id: string; phase: 'start' | 'end'; ok?: boolean }) => {
      if (!detail.id) return;
      if (detail.phase === 'start') {
        const used = new Set([...tools.values()].map((t) => t.slot));
        let slot = 0;
        while (used.has(slot)) slot++;
        tools.set(detail.id, { id: detail.id, phase: 'run', until: 0, slot });
      } else {
        const tool = tools.get(detail.id);
        if (!tool) return;
        tool.phase = detail.ok === false ? 'fail' : 'ok';
        tool.until = performance.now() + (detail.ok === false ? 1500 : 420);
        glints.push({ at: performance.now(), dir: 1, tone: detail.ok === false ? 'bad' : 'accent' });
      }
    };
    const onTranscript = (event: Event) => {
      const role = (event as CustomEvent<{ role?: string }>).detail?.role;
      const now = performance.now();
      if (role === 'user') heardUntil = now + 700;
      else {
        voiceBurstUntil = now + 1400;
        glints.push({ at: now, dir: 1, tone: 'accent' }, { at: now, dir: -1, tone: 'accent' });
      }
    };
    const onNet = () => { online = navigator.onLine; };
    const onIntro = () => { introAt = performance.now(); };
    const unsubscribeActivity = subscribeAgentActivity((event) => {
      if (event.kind === 'tool') onTool({ id: event.id, phase: event.phase === 'end' ? 'end' : 'start', ok: event.ok });
    });
    window.addEventListener('jarvis:transcript', onTranscript);
    window.addEventListener('online', onNet);
    window.addEventListener('offline', onNet);
    window.addEventListener('jarvis:hud-frame-intro', onIntro);
    const stopVoice = onHudFrameChange(() => { lastDraw = 0; });

    const readStats = async () => {
      try {
        const res = await fetch('/api/system-stats', { cache: 'no-store' });
        if (!res.ok) return;
        const stats = (await res.json()) as { cpu?: number; memory?: { used: number; total: number } };
        cpu = clamp((stats.cpu ?? 0) / 100, 0, 1);
        mem = stats.memory && stats.memory.total > 0 ? clamp(stats.memory.used / stats.memory.total, 0, 1) : 0;
      } catch { /* the marks stay where they were */ }
    };
    void readStats();
    const statsTimer = window.setInterval(() => { if (!document.hidden) void readStats(); }, 5000);

    // ── What should be on the line right now ──────────────────────────────
    const want = (now: number): Notch[] => {
      const out: Notch[] = [];
      const left = INSET, right = W - INSET, bottom = H - INSET;
      const voice = hudFrameState().voice;
      const answering = now < voiceBurstUntil;

      out.push({
        key: 'voice', edge: 0, pos: W / 2, fixed: true,
        width: clamp(W * 0.2, 150, 260) + (answering ? 18 : 0),
        depth: voice === 'idle' ? 8 : 12,
        hatch: voice === 'idle' ? 0 : voice === 'listening' ? 0.5 : 0.85,
        march: voice === 'error' || voice === 'idle' ? 0 : answering ? 150 : now < heardUntil ? -90 : voice === 'active' ? 26 : 12,
        tone: voice === 'error' ? 'bad' : 'accent',
        glow: voice === 'idle' ? 0.25 : answering ? 1 : 0.6,
        fill: 0,
      });

      // Work in hand, side by side at the middle of the bottom edge.
      const running = [...tools.values()];
      const slots = running.length ? Math.max(...running.map((t) => t.slot)) + 1 : 0;
      for (const tool of running) {
        out.push({
          key: `tool:${tool.id}`, edge: 2, fixed: true,
          pos: W / 2 + (tool.slot - (slots - 1) / 2) * 72,
          width: 58, depth: 12,
          hatch: tool.phase === 'run' ? 1 : tool.phase === 'fail' ? 1 : 0,
          march: tool.phase === 'run' ? 70 : 0,
          tone: tool.phase === 'fail' ? 'bad' : 'accent',
          glow: 1,
          fill: tool.phase === 'ok' ? 1 : 0,
        });
      }

      // One notch per widget, on the edge it sits nearest.
      for (const el of document.querySelectorAll<HTMLElement>('[data-hud-id]')) {
        const rect = el.getBoundingClientRect();
        if (rect.width < 24 || rect.height < 24) continue;
        if (rect.right < 0 || rect.left > W || rect.bottom < 0 || rect.top > H) continue;
        const gaps = [rect.top - TOP, right - rect.right, bottom - rect.bottom, rect.left - left];
        let edge: Edge = 0;
        for (let i = 1; i < 4; i++) if (gaps[i] < gaps[edge]) edge = i as Edge;
        const along = edge === 0 || edge === 2;
        const media = el.dataset.hudFrame === 'media';
        out.push({
          // Keyed by edge too: a widget carried to another side closes its notch here and opens one there.
          key: `w:${el.dataset.hudId}:${edge}`, edge,
          pos: along ? rect.left + rect.width / 2 : rect.top + rect.height / 2,
          width: clamp((along ? rect.width : rect.height) * 0.46, 44, 210),
          depth: 9,
          hatch: media ? 0.7 : 0,
          march: 0,
          tone: 'accent',
          glow: 0.45,
          fill: 0,
        });
      }
      return out;
    };

    // ── Edges: where a point `t` along one, `n` pixels inward, lands ──────
    const span = (edge: Edge) => (edge === 0 || edge === 2 ? W - 2 * INSET - 2 * CUT : H - INSET - TOP - 2 * CUT);
    const place = (edge: Edge, t: number, n: number): [number, number] => {
      const left = INSET, right = W - INSET, bottom = H - INSET;
      if (edge === 0) return [left + CUT + t, TOP + n];
      if (edge === 1) return [right - n, TOP + CUT + t];
      if (edge === 2) return [right - CUT - t, bottom - n];
      return [left + n, bottom - CUT - t];
    };
    /** A screen position along an edge, as a distance along it in the direction the line is drawn. */
    const along = (edge: Edge, pos: number) => {
      if (edge === 0) return pos - INSET - CUT;
      if (edge === 1) return pos - TOP - CUT;
      if (edge === 2) return W - INSET - CUT - pos;
      return H - INSET - CUT - pos;
    };

    /** Each edge's notches in drawing order, moved apart where they would touch. */
    const arrange = (edge: Edge): Array<{ n: Live; t: number }> => {
      const length = span(edge);
      const list = [...notches.values()]
        .filter((n) => n.edge === edge && n.cDepth > 0.15)
        .map((n) => ({ n, t: along(edge, n.cPos) }))
        .sort((a, b) => a.t - b.t);
      const half = (n: Live) => n.cWidth / 2;
      for (const item of list) item.t = clamp(item.t, EDGE_PAD + half(item.n), length - EDGE_PAD - half(item.n));
      // Fixed notches hold their place; the rest are pushed clear of whatever is before them, then after them.
      for (let pass = 0; pass < 2; pass++) {
        for (let i = 1; i < list.length; i++) {
          const prev = list[i - 1], cur = list[i];
          const need = prev.t + half(prev.n) + GAP + half(cur.n);
          if (cur.t >= need) continue;
          if (cur.n.fixed && !prev.n.fixed) prev.t = cur.t - half(cur.n) - GAP - half(prev.n);
          else cur.t = need;
        }
        for (let i = list.length - 2; i >= 0; i--) {
          const next = list[i + 1], cur = list[i];
          const most = next.t - half(next.n) - GAP - half(cur.n);
          if (cur.t > most && !cur.n.fixed) cur.t = most;
        }
      }
      return list.filter((item) => item.t - half(item.n) >= 4 && item.t + half(item.n) <= length - 4);
    };

    // ── Drawing ───────────────────────────────────────────────────────────
    const rgb = (tone: Tone) => (tone === 'accent' ? accent : TONES[tone]);

    const draw = (now: number) => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      if (W < 320 || H < 260) return;

      const intro = INTRO_MS ? clamp((now - introAt) / INTRO_MS, 0, 1) : 1;
      const lineIn = easeOut(intro / 0.62);
      const left = INSET, right = W - INSET, bottom = H - INSET;

      // The line itself, started at the middle of the bottom edge so the
      // opening can draw it both ways round at once.
      const points: Array<[number, number]> = [];
      const shapes: Array<{ n: Live; quad: Array<[number, number]> }> = [];
      const edgePoints = (edge: Edge, from: number, to: number, list: Array<{ n: Live; t: number }>, order: number) => {
        for (const { n, t } of list) {
          const a = t - n.cWidth / 2, b = t + n.cWidth / 2;
          if (b <= from || a >= to) continue;
          // Notches arrive after the line has been drawn, one after another.
          const stagger = clamp((intro - 0.5 - order * 0.012 - (Math.abs(t - span(edge) / 2) / span(edge)) * 0.16) / 0.3, 0, 1);
          const d = n.cDepth * (INTRO_MS ? easeOut(stagger) : 1);
          if (d < 0.2) continue;
          const quad: Array<[number, number]> = [place(edge, a, 0), place(edge, a + d, d), place(edge, b - d, d), place(edge, b, 0)];
          points.push(...quad);
          shapes.push({ n, quad });
        }
      };
      const lists = [arrange(0), arrange(1), arrange(2), arrange(3)] as const;
      const mid = span(2) / 2;
      points.push(place(2, mid, 0));
      edgePoints(2, mid, span(2), lists[2].filter((i) => i.t >= mid), 0);
      points.push(place(2, span(2), 0), place(3, 0, 0));
      edgePoints(3, 0, span(3), lists[3], 1);
      points.push(place(3, span(3), 0), place(0, 0, 0));
      edgePoints(0, 0, span(0), lists[0], 2);
      points.push(place(0, span(0), 0), place(1, 0, 0));
      edgePoints(1, 0, span(1), lists[1], 3);
      points.push(place(1, span(1), 0), place(2, 0, 0));
      edgePoints(2, 0, mid, lists[2].filter((i) => i.t < mid), 4);
      points.push(place(2, mid, 0));

      let length = 0;
      for (let i = 1; i < points.length; i++) length += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);

      const trace = () => {
        ctx.beginPath();
        ctx.moveTo(points[0][0], points[0][1]);
        for (let i = 1; i < points.length; i++) ctx.lineTo(points[i][0], points[i][1]);
      };

      // Slashes and fills sit under the line.
      for (const { n, quad } of shapes) {
        const tone = rgb(n.tone);
        const flicker = n.tone === 'bad' && n.key === 'voice' ? 0.55 + 0.45 * Math.round((Math.sin(now / 90) + 1) / 2) : 1;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(quad[0][0], quad[0][1]);
        for (let i = 1; i < 4; i++) ctx.lineTo(quad[i][0], quad[i][1]);
        ctx.closePath();
        if (n.cFill > 0.02) {
          ctx.fillStyle = `rgba(${tone},${0.55 * n.cFill})`;
          ctx.fill();
        }
        if (n.cHatch > 0.02) {
          ctx.clip();
          const xs = quad.map((p) => p[0]), ys = quad.map((p) => p[1]);
          const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
          const reach = y1 - y0 + (x1 - x0);
          const step = 7;
          ctx.strokeStyle = `rgba(${tone},${0.75 * n.cHatch * flicker})`;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          const shift = ((n.phase % step) + step) % step;
          for (let s = -reach + shift; s < x1 - x0 + reach; s += step) {
            ctx.moveTo(x0 + s, y1 + 2);
            ctx.lineTo(x0 + s + (y1 - y0) + 4, y0 - 2);
          }
          ctx.stroke();
        }
        ctx.restore();
      }

      // The line.
      ctx.lineJoin = 'miter';
      ctx.lineCap = 'butt';
      if (lineIn < 1) ctx.setLineDash([(length * lineIn) / 2, length * (1 - lineIn), (length * lineIn) / 2]);
      ctx.shadowColor = `rgba(${accent},0.75)`;
      ctx.shadowBlur = 10;
      ctx.strokeStyle = `rgba(${accent},0.78)`;
      ctx.lineWidth = 1.5;
      trace();
      ctx.stroke();
      ctx.setLineDash([]);

      // Each notch's inner edge, lit in its own colour.
      for (const { n, quad } of shapes) {
        if (n.cGlow < 0.03) continue;
        const tone = rgb(n.tone);
        ctx.shadowColor = `rgba(${tone},0.9)`;
        ctx.shadowBlur = 9;
        ctx.strokeStyle = `rgba(${tone},${0.35 + 0.65 * n.cGlow})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(quad[0][0], quad[0][1]);
        for (let i = 1; i < 4; i++) ctx.lineTo(quad[i][0], quad[i][1]);
        ctx.stroke();
      }

      // Glints: a bright stretch that runs once round the line.
      const GLINT_MS = 1100;
      glints = glints.filter((g) => now - g.at < GLINT_MS);
      for (const g of glints) {
        const p = easeOut((now - g.at) / GLINT_MS);
        const head = g.dir === 1 ? p * length : (1 - p) * length;
        const size = 70 * (1 - p) + 18;
        ctx.setLineDash([size, length]);
        ctx.lineDashOffset = -(head - size / 2);
        ctx.shadowColor = `rgba(${rgb(g.tone)},1)`;
        ctx.shadowBlur = 14;
        ctx.strokeStyle = `rgba(${rgb(g.tone)},${0.95 * (1 - p)})`;
        ctx.lineWidth = 2;
        trace();
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.lineDashOffset = 0;
      ctx.shadowBlur = 0;

      const marks = easeOut((intro - 0.7) / 0.3);
      if (marks <= 0) return;
      ctx.globalAlpha = marks;

      // Top corners: network (left) and voice link (right), as the cut-off corner itself.
      const corner = (x: number, y: number, dx: 1 | -1, on: boolean, bad: boolean) => {
        const tone = bad ? TONES.bad : accent;
        // A small triangle tucked inside the cut corner, its long side along the cut.
        const far = CUT + 3;
        ctx.beginPath();
        ctx.moveTo(x + dx * far, y + 5);
        ctx.lineTo(x + dx * 5, y + far);
        ctx.lineTo(x + dx * far, y + far);
        ctx.closePath();
        if (on) {
          ctx.fillStyle = `rgba(${tone},0.85)`;
          ctx.shadowColor = `rgba(${tone},0.9)`;
          ctx.shadowBlur = 8;
          ctx.fill();
          ctx.shadowBlur = 0;
        } else {
          ctx.strokeStyle = `rgba(${tone},${bad ? 0.35 + 0.6 * Math.round((Math.sin(now / 260) + 1) / 2) : 0.4})`;
          ctx.lineWidth = 1.1;
          ctx.stroke();
        }
      };
      const voice = hudFrameState().voice;
      corner(left, TOP, 1, online, !online);
      corner(right, TOP, -1, voice === 'active' || voice === 'listening', voice === 'error');

      // Bottom corners: processor (left) and memory (right), six slashes each.
      const gauge = (x: number, dx: 1 | -1, level: number) => {
        const lit = Math.round(clamp(level, 0, 1) * 6);
        const tone = level > 0.88 ? TONES.warn : accent;
        for (let i = 0; i < 6; i++) {
          const on = i < lit;
          const sx = x + dx * (CUT + 12 + i * 8);
          ctx.strokeStyle = on ? `rgba(${tone},0.9)` : `rgba(${accent},0.2)`;
          ctx.lineWidth = on ? 1.8 : 1.2;
          ctx.beginPath();
          ctx.moveTo(sx, bottom - 5);
          ctx.lineTo(sx + dx * 7, bottom - 14);
          ctx.stroke();
        }
      };
      gauge(left, 1, cpu);
      gauge(right, -1, mem);

      // The day, under the bottom edge: a tick at each quarter and a pointer at now.
      const day = new Date();
      const fraction = (day.getHours() * 3600 + day.getMinutes() * 60 + day.getSeconds()) / 86_400;
      const dayLeft = left + CUT, dayWidth = right - left - 2 * CUT;
      const y = bottom + 4;
      ctx.strokeStyle = `rgba(${accent},0.22)`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let q = 0; q <= 4; q++) {
        const x = Math.round(dayLeft + (dayWidth * q) / 4) + 0.5;
        ctx.moveTo(x, y - 1);
        ctx.lineTo(x, y + (q === 2 ? 4 : 2.5));
      }
      ctx.stroke();
      ctx.strokeStyle = `rgba(${accent},0.4)`;
      ctx.beginPath();
      ctx.moveTo(dayLeft, y + 0.5);
      ctx.lineTo(dayLeft + dayWidth * fraction, y + 0.5);
      ctx.stroke();
      const px = dayLeft + dayWidth * fraction;
      ctx.fillStyle = `rgba(${accent},0.95)`;
      ctx.beginPath();
      ctx.moveTo(px, y - 2.5);
      ctx.lineTo(px + 3.5, y + 3.5);
      ctx.lineTo(px - 3.5, y + 3.5);
      ctx.closePath();
      ctx.fill();
      ctx.globalAlpha = 1;
    };

    // ── The loop ──────────────────────────────────────────────────────────
    let lastScan = 0;
    let wanted: Notch[] = [];
    const frame = (now: number) => {
      if (!alive) return;
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;

      // Tools that have finished showing their result leave.
      for (const [id, tool] of tools) if (tool.phase !== 'run' && now > tool.until) tools.delete(id);

      // Widgets are looked for a dozen times a second; that is as fast as a drag needs.
      if (now - lastScan > 80) {
        lastScan = now;
        wanted = want(now);
        const keys = new Set(wanted.map((n) => n.key));
        for (const n of wanted) {
          const live = notches.get(n.key);
          if (live) Object.assign(live, n, { leaving: false });
          else notches.set(n.key, { ...n, cPos: n.pos, cWidth: n.width * 0.4, cDepth: 0, cHatch: 0, cGlow: 1, cFill: 0, phase: 0, leaving: false, bornAt: now });
        }
        for (const live of notches.values()) if (!keys.has(live.key)) live.leaving = true;
      }

      // Ease everything toward where it should be.
      let moving = false;
      const k = reduce ? 1 : 1 - Math.exp(-dt * 13);
      for (const [key, n] of notches) {
        const depth = n.leaving ? 0 : n.depth;
        const step = (cur: number, to: number, eps: number) => {
          const next = cur + (to - cur) * k;
          if (Math.abs(to - next) > eps) moving = true;
          return Math.abs(to - next) > eps / 4 ? next : to;
        };
        n.cPos = step(n.cPos, n.pos, 0.4);
        n.cWidth = step(n.cWidth, n.leaving ? n.width * 0.5 : n.width, 0.4);
        n.cDepth = step(n.cDepth, depth, 0.1);
        n.cHatch = step(n.cHatch, n.leaving ? 0 : n.hatch, 0.02);
        n.cGlow = step(n.cGlow, n.glow, 0.02);
        n.cFill = step(n.cFill, n.fill, 0.03);
        if (n.march && !reduce) { n.phase += n.march * dt; moving = true; }
        if (n.leaving && n.cDepth < 0.15) notches.delete(key);
      }

      const intro = INTRO_MS && now - introAt < INTRO_MS + 80;
      const busy = moving || intro || glints.length > 0 || !online || hudFrameState().voice === 'error';
      // Still: once a second, for the clock pointer. Moving: every frame, or 30 a second for a slow drift.
      const slow = busy && !intro && glints.length === 0 && [...notches.values()].every((n) => Math.abs(n.march) < 40 && Math.abs(n.cDepth - (n.leaving ? 0 : n.depth)) < 0.1 && Math.abs(n.cPos - n.pos) < 0.5);
      const every = !busy ? 1000 : slow ? 33 : 0;
      if (now - lastDraw >= every) {
        lastDraw = now;
        draw(now);
      }
    };
    raf = requestAnimationFrame(frame);

    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      window.clearInterval(accentTimer);
      window.clearInterval(statsTimer);
      stopVoice();
      window.removeEventListener('resize', resize);
      unsubscribeActivity();
      window.removeEventListener('jarvis:transcript', onTranscript);
      window.removeEventListener('online', onNet);
      window.removeEventListener('offline', onNet);
      window.removeEventListener('jarvis:hud-frame-intro', onIntro);
    };
  }, []);

  return <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden />;
}
