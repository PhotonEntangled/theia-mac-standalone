/**
 * Particle effects bus.
 *
 * Anything in the interface can ask for particles without knowing about the
 * canvas that draws them: a widget asks the core to "build" its frame, a chart
 * asks for its line to be traced, a tool call asks for a data flow into the
 * core. ParticleLayer attaches itself as the one renderer. With no renderer
 * (or with reduced motion on) every call is a no-op that reports 0 ms, so
 * callers simply reveal their content straight away.
 */

import { windowShown } from './windowActivity';
import { emitAgentActivity } from './agentActivity';

export interface FxPoint { x: number; y: number }

export interface FxStreamOptions {
  /** Screen points the particles land on, in the order they should arrive. */
  targets: FxPoint[];
  /** Where they come from. Defaults to the Jarvis core. */
  from?: FxPoint;
  /** Flight time of one particle, ms. */
  travel?: number;
  /** Time between the first and the last particle leaving, ms. */
  spread?: number;
  /** How long a landed particle keeps glowing, ms. */
  hold?: number;
  /** "r, g, b". Defaults to the theme accent. */
  rgb?: string;
  size?: number;
  /** How far the flight path bows away from a straight line (0–1). */
  curve?: number;
}

export interface FxRenderer {
  stream(opts: Required<Omit<FxStreamOptions, 'from' | 'rgb'>> & { from: FxPoint; rgb: string }): void;
  absorb(rect: DOMRect, to: FxPoint, rgb: string): void;
  burst(at: FxPoint, count: number, rgb: string, speed: number): void;
  flow(from: () => FxPoint | null, to: () => FxPoint | null, rgb: string): () => void;
}

let renderer: FxRenderer | null = null;
/** Settings → Appearance → Particle effects. */
let enabled = true;
/** Widget-building effects only make sense while the home screen is in view. */
let homeVisible = true;

export function fxAttach(r: FxRenderer): () => void {
  renderer = r;
  return () => { if (renderer === r) renderer = null; };
}

export function fxSetHomeVisible(v: boolean): void { homeVisible = v; }

/** Turns every particle effect on or off (content then simply appears). */
export function fxSetEnabled(v: boolean): void {
  enabled = v;
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('jarvis:fx-wake'));
}
export function fxEnabled(): boolean { return enabled; }

/**
 * How big and bright particles are drawn: 1 normally, more in Bold visuals
 * (Settings → Appearance). The layer reads it every frame.
 */
let intensity = 1;
export function fxSetIntensity(v: number): void {
  intensity = Math.max(0.5, Math.min(3, v));
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('jarvis:fx-wake'));
}
export function fxIntensity(): number { return intensity; }

function reducedMotion(): boolean {
  return typeof window !== 'undefined'
    && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

export function fxActive(): boolean {
  return enabled && !!renderer && !reducedMotion() && typeof document !== 'undefined' && windowShown();
}

/** The theme accent as "r, g, b". */
export function accentRgb(): string {
  if (typeof document === 'undefined') return '34, 211, 238';
  const v = getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb').trim();
  return v || '34, 211, 238';
}

/** Centre and radius of the Jarvis core on screen (viewport centre if it is not mounted). */
export function coreCenter(): FxPoint & { r: number } {
  if (typeof document !== 'undefined') {
    const el = document.querySelector('[data-jarvis-core]');
    if (el) {
      const b = el.getBoundingClientRect();
      if (b.width > 0) return { x: b.left + b.width / 2, y: b.top + b.height / 2, r: b.width / 2 };
    }
  }
  if (typeof window === 'undefined') return { x: 0, y: 0, r: 0 };
  return { x: window.innerWidth / 2, y: window.innerHeight / 2, r: 120 };
}

/** Makes the core flash a ring: something left it, or something arrived. */
let lastPulseAt = 0;
export function corePulse(strength = 1): void {
  if (typeof window === 'undefined' || !enabled) return;
  // Several streams leaving together read as one pulse, not a stack of rings.
  const now = performance.now();
  if (now - lastPulseAt < 220) return;
  lastPulseAt = now;
  window.dispatchEvent(new CustomEvent('jarvis:core-pulse', { detail: { strength } }));
}

/**
 * Sends particles from the core to `targets`. Returns the ms until the first
 * one lands and until the last one lands; both 0 when effects are off.
 */
export function fxStream(opts: FxStreamOptions): { first: number; last: number } {
  if (!fxActive() || opts.targets.length === 0) return { first: 0, last: 0 };
  const c = coreCenter();
  const travel = opts.travel ?? 460;
  const spread = opts.spread ?? 260;
  renderer!.stream({
    targets: opts.targets,
    from: opts.from ?? { x: c.x, y: c.y },
    travel,
    spread,
    hold: opts.hold ?? 260,
    rgb: opts.rgb ?? accentRgb(),
    size: opts.size ?? 1.6,
    curve: opts.curve ?? 0.22,
  });
  if (!opts.from) corePulse(0.6);
  return { first: travel, last: travel + spread };
}

/** Points around a rectangle's edge, starting top-left and running both ways to bottom-right. */
export function outlinePoints(rect: DOMRect, step = 14): FxPoint[] {
  const { left: l, top: t, width: w, height: h } = rect;
  const a: FxPoint[] = [];
  const b: FxPoint[] = [];
  for (let d = 0; d <= w; d += step) a.push({ x: l + d, y: t });
  for (let d = step; d <= h; d += step) a.push({ x: l + w, y: t + d });
  for (let d = step; d <= h; d += step) b.push({ x: l, y: t + d });
  for (let d = step; d <= w; d += step) b.push({ x: l + d, y: t + h });
  // Interleave so both runs advance together.
  const out: FxPoint[] = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i]) out.push(a[i]);
    if (b[i]) out.push(b[i]);
  }
  return out;
}

/** The core draws a widget's frame. Returns ms until the frame is complete (0 = reveal now). */
export function fxBuildFrame(rect: DOMRect): number {
  if (!homeVisible || rect.width < 8) return 0;
  const perimeter = 2 * (rect.width + rect.height);
  const step = Math.max(10, perimeter / 110);
  const { last } = fxStream({
    targets: outlinePoints(rect, step),
    travel: 420,
    spread: 240,
    hold: 320,
    size: 1.5,
  });
  return last;
}

/** A closing widget breaks up and is drawn back into the core. */
export function fxAbsorb(rect: DOMRect): void {
  if (!fxActive() || !homeVisible || rect.width < 8) return;
  const c = coreCenter();
  renderer!.absorb(rect, { x: c.x, y: c.y }, accentRgb());
  window.setTimeout(() => corePulse(0.8), 420);
}

export function fxBurst(at: FxPoint, count = 18, speed = 1, rgb?: string): void {
  if (!fxActive()) return;
  renderer!.burst(at, count, rgb ?? accentRgb(), speed);
}

/** A steady trickle of particles from one moving point to another until stopped. */
export function fxFlow(from: () => FxPoint | null, to: () => FxPoint | null, rgb?: string): () => void {
  if (!fxActive()) return () => {};
  return renderer!.flow(from, to, rgb ?? accentRgb());
}

// ── Tool activity ───────────────────────────────────────────────────────────

export interface ToolEvent {
  id: string;
  phase: 'start' | 'end';
  name: string;
  label?: string;
  /** For app_skill and friends: which connected app. */
  toolkit?: string;
  ok?: boolean;
}

let toolSeq = 0;

/** Announces that Jarvis started using a tool; call the result when it finishes. */
export function toolActivityStart(name: string, label?: string, toolkit?: string): (ok: boolean) => void {
  if (typeof window === 'undefined') return () => {};
  const id = `t${++toolSeq}`;
  emitAgentActivity({ kind: 'tool', phase: 'start', id, title: label ?? name, name, label, toolkit });
  let done = false;
  return (ok: boolean) => {
    if (done) return;
    done = true;
    emitAgentActivity({ kind: 'tool', phase: 'end', id, title: label ?? name, name, label, toolkit, ok });
  };
}
