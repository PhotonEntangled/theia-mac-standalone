'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { AnimatePresence, motion } from 'framer-motion';
import { useIsMobile } from '../../lib/useIsMobile';
import { sfx } from '../../lib/sfx';
import { arrivalSequenceDue, startArrivalSequence } from '../../lib/arrivalSequence';
import { HUDModule, type HudFrame, type HudTone } from './HUDModule';
import { WidgetBoundary } from './WidgetBoundary';
import { SystemStatusWidget } from './widgets/SystemStatusWidget';
import { NetworkGraphWidget } from './widgets/NetworkGraphWidget';
import { MapWidget } from './widgets/MapWidget';
import { ClockWidget } from './widgets/ClockWidget';
import { MusicWidget } from './widgets/MusicWidget';
import { TextWidget } from './widgets/TextWidget';
import { PdfWidget } from './widgets/PdfWidget';
import { ImageWidget } from './widgets/ImageWidget';
import { TerminalWidget } from './widgets/TerminalWidget';
import { TVWidget } from './widgets/TVWidget';
import { PrinterWidget } from './widgets/PrinterWidget';
import { PrinterCameraWidget } from './widgets/PrinterCameraWidget';
import { CodingWidget } from './widgets/CodingWidget';
import { AgentTasksWidget } from './widgets/AgentTasksWidget';
import { AgentTeamWidget } from './widgets/AgentTeamWidget';
import { ExecutiveBriefWidget } from './widgets/ExecutiveBriefWidget';
import { KurzgesagtStudioWidget } from './widgets/KurzgesagtStudioWidget';
import { WeatherHomeWidget } from './widgets/WeatherHomeWidget';
import { HADeviceWidget } from './widgets/HADeviceWidget';
import { AgendaWidget } from './widgets/AgendaWidget';
import { TodoWidget } from './widgets/TodoWidget';
import { StocksWidget } from './widgets/StocksWidget';
import { HeadlinesWidget } from './widgets/HeadlinesWidget';
import { TimerWidget } from './widgets/TimerWidget';
import { WeatherRadarWidget } from './widgets/WeatherRadarWidget';
import { CameraFeedWidget } from './widgets/CameraFeedWidget';
import { UptimeWidget } from './widgets/UptimeWidget';
import { OrbitWidget } from './widgets/OrbitWidget';
import { CalculatorWidget } from './widgets/CalculatorWidget';
import { DynamicWidget } from './widgets/DynamicWidget';
import { CustomWidget, type CustomWidgetConfig } from './widgets/CustomWidget';
import { estimateSpecSize, getSavedWidget, type WidgetSpec } from '../../lib/widgets';
import { getCachedSetting, loadServerSettings } from '../../lib/serverSettings';
import { notify } from '../../lib/notify';
import { setHudWidgets } from '../../lib/hudRegistry';
import { addMemoryFiles, createMemoryText, overCore, signalAbsorb, signalMemoryHover } from '../../lib/memoryFiles';

// The two 3D widgets pull in three.js (about 2 MB of script). Loading them on
// demand keeps it out of the home page until a suit or model widget is opened (A76).
const Widget3DLoading = () => (
  <div className="flex h-full w-full items-center justify-center text-[10px] uppercase tracking-[0.2em] text-white/40">
    Loading 3D view
  </div>
);
const SuitWidget = dynamic(
  () => import('./widgets/SuitWidget').then((m) => ({ default: m.SuitWidget })),
  { ssr: false, loading: Widget3DLoading }
);
const ModelHudWidget = dynamic(
  () => import('./widgets/ModelHudWidget').then((m) => ({ default: m.ModelHudWidget })),
  { ssr: false, loading: Widget3DLoading }
);

type WidgetType =
  | 'system' | 'network' | 'map' | 'clock' | 'suit' | 'music' | 'text' | 'pdf' | 'image'
  | 'terminal' | 'tv' | 'printer' | 'weather-home' | 'ha-device' | 'ha-toggle' | 'model-viewer'
  | 'agenda' | 'todo' | 'stocks' | 'headlines' | 'timer' | 'weather-radar' | 'camera-feed'
  | 'transcript' | 'uptime' | 'orbit' | 'calculator' | 'printer-camera' | 'coding' | 'agent-tasks' | 'agent-team' | 'executive-brief' | 'kurzgesagt-studio' | 'dynamic' | 'custom';

interface ModuleData {
  id: string;
  type: WidgetType;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Body copy for the text note widget */
  textContent?: string;
  /** URL or filesystem path for the PDF viewer */
  pdfSource?: string;
  /** PNG base64 from image generation */
  imageBase64?: string;
  imageLoading?: boolean;
  imageError?: string;
  /** Short prompt preview */
  imageCaption?: string;
  /** If set, x is recomputed as (windowWidth - rightOffset) on resize */
  rightOffset?: number;
  /**
   * Where the panel belongs, measured from the window edges nearest to it:
   * a panel on the right keeps its distance from the right edge, one at the
   * bottom from the bottom edge. x and y are worked out from this whenever
   * the window changes size, so a panel squeezed inward by a small window
   * goes back out when the window grows. `x`/`y` here are the position this
   * last produced; if the panel is anywhere else, something has moved it and
   * its home is taken again from where it now is.
   */
  home?: { right: boolean; bottom: boolean; dx: number; dy: number; x: number; y: number };
  /** Extra config for dynamic widgets (tv, printer, ha-device) */
  widgetConfig?: Record<string, unknown>;
  /** Path for model-viewer widget */
  modelPath?: string;
  /** Set once the user resizes the panel by hand; it then stops fitting its content. */
  userSized?: boolean;
  /** Panels opened together by `present` share a deck: tiled, flipped through and dismissed as one. */
  deckId?: string;
  /**
   * True while the panel is where Jarvis put it. Such a panel is moved aside
   * if the core later ends up underneath it; one the user has dragged or
   * resized is theirs and is left alone, even on top of the core.
   */
  autoPlaced?: boolean;
  /** Overrides the frame this kind of widget normally wears. */
  frame?: HudFrame;
  tone?: HudTone;
  /** How much room the panel wants within its deck, relative to the others. */
  deckWeight?: number;
}

/** Gap kept between a panel and the window edge. */
const SCREEN_EDGE = 8;

/**
 * Pulls a panel back inside the window. A panel bigger than the window keeps
 * its top-left corner on screen, so its header (and close button) is always
 * reachable. `reanchor` also moves a right-anchored panel's anchor to where it
 * now sits (after a drag); a window resize leaves the anchor alone, so the
 * panel returns to its spot when the window grows back.
 */
function keepOnScreen(m: ModuleData, vw: number, vh: number, reanchor = false): ModuleData {
  const w = Math.min(m.width || 300, vw - SCREEN_EDGE * 2);
  const h = Math.min(m.height || 200, vh - SCREEN_EDGE * 2);
  const x = Math.round(Math.max(SCREEN_EDGE, Math.min(m.x, vw - w - SCREEN_EDGE)));
  const y = Math.round(Math.max(SCREEN_EDGE, Math.min(m.y, vh - h - SCREEN_EDGE)));
  if (x === m.x && y === m.y && !reanchor) return m;
  return { ...m, x, y, ...(reanchor && m.rightOffset !== undefined ? { rightOffset: vw - x } : {}) };
}

const atHome = (m: ModuleData) => !!m.home && m.x === m.home.x && m.y === m.home.y;

/** Takes the panel's home from where it sits now, in a window of the size given. */
function withHome(m: ModuleData, vw: number, vh: number): ModuleData {
  const right = m.x + (m.width || 300) / 2 > vw / 2;
  const bottom = m.y + (m.height || 200) / 2 > vh / 2;
  return { ...m, home: { right, bottom, dx: right ? vw - m.x : m.x, dy: bottom ? vh - m.y : m.y, x: m.x, y: m.y } };
}

/** Puts the panel where its home says for this window, kept on screen. */
function settleHome(m: ModuleData, vw: number, vh: number): ModuleData {
  if (!m.home) return m;
  const placed = keepOnScreen({ ...m, x: m.home.right ? vw - m.home.dx : m.home.dx, y: m.home.bottom ? vh - m.home.dy : m.home.dy }, vw, vh);
  return { ...placed, home: { ...m.home, x: placed.x, y: placed.y } };
}

/**
 * Moves every standing panel for a window that has changed from one size to
 * another. A panel that has been moved since its home was taken (dragged,
 * tidied, pushed off the core) has it taken again first, as the window was.
 */
function rehomeAll(list: ModuleData[], from: { w: number; h: number }, vw: number, vh: number): ModuleData[] {
  return list.map((m) => {
    if (m.deckId) return m;
    return settleHome(atHome(m) ? m : withHome(m, from.w, from.h), vw, vh);
  });
}

const allOnScreen = (list: ModuleData[]) => {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let changed = false;
  const next = list.map((m) => {
    const kept = keepOnScreen(m, vw, vh);
    if (kept !== m) changed = true;
    return kept;
  });
  return changed ? next : list;
};

interface DeckState {
  id: string;
  title: string;
  /** More panels are still being gathered. */
  loading: boolean;
}

/** A panel as the `present` composer describes it. */
interface DeckPanel {
  key: string;
  title: string;
  kind: 'dynamic' | 'pdf';
  spec?: WidgetSpec;
  pdfSource?: string;
  weight?: number;
  frame?: HudFrame;
  tone?: HudTone;
}

/** Panels with fixed artwork or their own layout keep their size. */
const NO_FIT: WidgetType[] = ['suit', 'map', 'network', 'terminal', 'calculator', 'tv', 'music', 'clock', 'printer-camera', 'coding', 'kurzgesagt-studio'];

const WIDGET_META: Record<WidgetType, { title: string; width: number; height: number }> = {
  clock:        { title: 'LOCAL TIME',      width: 300, height: 150 },
  system:       { title: 'SYSTEM STATUS',   width: 300, height: 250 },
  network:      { title: 'NETWORK TRAFFIC', width: 300, height: 200 },
  map:          { title: 'GEO-LOCATION',    width: 400, height: 250 },
  suit:         { title: 'MK.2 ARMOR',      width: 240, height: 500 },
  music:        { title: 'NOW PLAYING',     width: 280, height: 340 },
  text:         { title: 'TEXT NOTE',       width: 380, height: 280 },
  pdf:          { title: 'DOCUMENT',        width: 440, height: 340 },
  image:        { title: 'IMAGE',           width: 440, height: 330 },
  terminal:     { title: 'JARVIS TRACE',    width: 640, height: 460 },
  tv:           { title: 'TV CONTROL',      width: 320, height: 260 },
  printer:      { title: '3D PRINTER',      width: 300, height: 340 },
  'printer-camera': { title: 'PRINTER CAMERA', width: 440, height: 248 },
  coding:       { title: 'CODING AGENT',    width: 620, height: 440 },
  'agent-tasks': { title: 'AGENT TASKS',    width: 330, height: 132 },
  'agent-team':  { title: 'AGENT TEAM',     width: 390, height: 330 },
  'executive-brief': { title: 'EXECUTIVE BRIEF', width: 420, height: 380 },
  'kurzgesagt-studio': { title: 'KURZGESAGT STUDIO', width: 680, height: 560 },
  'weather-home': { title: 'WEATHER',       width: 280, height: 120 },
  'ha-device':  { title: 'DEVICES',         width: 280, height: 260 },
  'ha-toggle':  { title: 'TOGGLE',          width: 80,  height: 80  },
  'model-viewer': { title: '3D MODEL',      width: 360, height: 360 },
  agenda:       { title: 'AGENDA',          width: 320, height: 260 },
  todo:         { title: 'TASKS',           width: 300, height: 280 },
  stocks:       { title: 'MARKETS',         width: 320, height: 240 },
  headlines:    { title: 'HEADLINES',       width: 320, height: 210 },
  timer:        { title: 'TIMERS',          width: 280, height: 240 },
  'weather-radar': { title: 'WEATHER RADAR', width: 340, height: 300 },
  'camera-feed': { title: 'CAMERA FEED',    width: 360, height: 280 },
  transcript:   { title: 'COMMS LOG',       width: 340, height: 300 },
  uptime:       { title: 'HOST MONITOR',    width: 300, height: 220 },
  orbit:        { title: 'ORBITAL TRACKER', width: 340, height: 290 },
  calculator:   { title: 'COMPUTE',         width: 280, height: 380 },
  dynamic:      { title: 'DISPLAY',         width: 340, height: 320 },
  custom:       { title: 'CUSTOM WIDGET',   width: 340, height: 300 },
};

/**
 * What each widget wears. A clock is not a document and a camera is not a
 * list, so they do not share a box: readouts float bare, pictures and maps
 * run edge to edge, everyday widgets sit on glass with no title, and only
 * the dense instrument panels keep the titled plate. The title of anything
 * without a header still shows in its hover strip.
 */
const WIDGET_FRAME: Record<WidgetType, HudFrame> = {
  clock: 'bare',
  'weather-home': 'bare',
  suit: 'bare',
  'model-viewer': 'bare',
  map: 'media',
  pdf: 'media',
  image: 'media',
  'weather-radar': 'media',
  'camera-feed': 'media',
  'printer-camera': 'media',
  // A working console, like the trace: the plate with its rail, which is also the handle to drag it by on a touch screen.
  coding: 'panel',
  // The tracker is a stack of strips, one per task; they are their own shape and need no plate.
  'agent-tasks': 'bare',
  'agent-team': 'card',
  'executive-brief': 'card',
  'kurzgesagt-studio': 'panel',
  orbit: 'media',
  system: 'panel',
  terminal: 'panel',
  transcript: 'panel',
  network: 'card',
  text: 'card',
  tv: 'card',
  printer: 'card',
  'ha-device': 'card',
  'ha-toggle': 'bare',
  music: 'bare',
  timer: 'card',
  agenda: 'card',
  todo: 'card',
  stocks: 'card',
  headlines: 'card',
  uptime: 'card',
  calculator: 'card',
  dynamic: 'card',
  custom: 'card',
};

const FRAMES: HudFrame[] = ['panel', 'card', 'bare', 'media'];
const asFrame = (value: unknown): HudFrame | undefined => (FRAMES.includes(value as HudFrame) ? (value as HudFrame) : undefined);

/** The frame that suits a generated widget, from what it shows. */
function frameForSpec(spec: WidgetSpec | undefined): HudFrame {
  const explicit = asFrame(spec?.frame);
  if (explicit) return explicit;
  const types = (spec?.blocks ?? []).map(b => b.type);
  if (!types.length) return 'card';
  // Pictures and video stand on their own.
  if (types.every(t => t === 'gallery' || t === 'image' || t === 'video')) return 'bare';
  // One or two big readouts: a number floating on the HUD, not a form.
  const readouts = ['stat', 'stats', 'gauge', 'gauges', 'countdown', 'progress'];
  if (types.length <= 3 && types.some(t => readouts.includes(t)) && types.every(t => readouts.includes(t) || t === 'heading' || t === 'text')) return 'bare';
  // A data sheet reads best as an instrument panel with its name on the rail.
  if (types.includes('table') && !types.includes('chart')) return 'panel';
  return 'card';
}

function frameOf(m: ModuleData): HudFrame {
  if (m.frame) return m.frame;
  if (m.type === 'dynamic') return frameForSpec(m.widgetConfig?.spec as WidgetSpec | undefined);
  if (m.type === 'custom') {
    return asFrame(getSavedWidget(String(m.widgetConfig?.widgetId ?? m.id))?.frame) ?? 'card';
  }
  return WIDGET_FRAME[m.type] ?? 'panel';
}

/** Widget types that can have several panels open at once. */
const MULTI_INSTANCE: WidgetType[] = ['text', 'pdf', 'image', 'printer', 'printer-camera', 'ha-device', 'ha-toggle', 'stocks', 'uptime', 'dynamic', 'custom'];

// ── HUD layout persistence ───────────────────────────────────────────────────
// The live layout (positions + sizes) is saved to localStorage so it survives
// reloads. Named presets ("workshop", "monitoring"…) are stored separately and
// can be saved/loaded via the jarvis:hud event (voice + command palette).

const LAYOUT_KEY = 'jarvis_hud_layout_current';
const PRESETS_KEY = 'jarvis_hud_layouts';

/** Widgets whose state can't meaningfully survive a reload (large base64
 *  payloads or one-shot content) are excluded from persistence. */
const NON_PERSISTED_TYPES: WidgetType[] = ['image'];

function sanitizeForStorage(modules: ModuleData[]): ModuleData[] {
  return modules
    .filter(m => !NON_PERSISTED_TYPES.includes(m.type))
    // A deck is a one-off answer to a question, not part of the standing layout.
    .filter(m => !m.deckId)
    // A custom widget mid-build has nothing saved yet to come back to.
    .filter(m => m.type !== 'custom' || !!getSavedWidget(String(m.widgetConfig?.widgetId ?? m.id)))
    .map(m => {
      // Saved with its home, so it returns to the same distance from the edges
      // however big the window is when the app next opens.
      const copy = { ...(atHome(m) ? m : withHome(m, window.innerWidth, window.innerHeight)) };
      delete copy.imageBase64;
      delete copy.imageLoading;
      delete copy.imageError;
      if (copy.type === 'custom') copy.widgetConfig = { widgetId: m.widgetConfig?.widgetId ?? m.id };
      return copy;
    });
}

function loadSavedLayout(w: number): ModuleData[] | null {
  try {
    const raw = localStorage.getItem(LAYOUT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ModuleData[];
    if (!Array.isArray(parsed)) return null;
    return parsed
      .filter(m => m && typeof m.id === 'string' && WIDGET_META[m.type])
      .map(m => m.home ? settleHome(m, w, window.innerHeight) : m.rightOffset !== undefined ? { ...m, x: w - m.rightOffset } : m);
  } catch {
    return null;
  }
}

function loadPresets(): Record<string, ModuleData[]> {
  try {
    const raw = localStorage.getItem(PRESETS_KEY);
    return raw ? (JSON.parse(raw) as Record<string, ModuleData[]>) : {};
  } catch {
    return {};
  }
}

// ── Placement ────────────────────────────────────────────────────────────────
// Panels are spawned around the Jarvis core, never on top of it. The user can
// still drag a panel anywhere, the core included: only automatic placement
// keeps clear.

interface Rect { x: number; y: number; width: number; height: number }

/** Breathing room kept between the core and any panel placed for the user. */
const CORE_MARGIN = 18;

/**
 * The part of the screen the Jarvis core occupies, wherever it currently is
 * (centre, a corner, or the small corner dock on other pages). Null when it is
 * not on screen.
 */
function coreKeepOut(): Rect | null {
  if (typeof document === 'undefined') return null;
  const el = document.querySelector('[data-jarvis-core]');
  if (!el) return null;
  const b = el.getBoundingClientRect();
  if (b.width < 40 || b.height < 40) return null;
  // The rings are round, so the corners of the box are empty; trim a little.
  const inset = Math.min(b.width, b.height) * 0.05;
  const rect = {
    x: b.left + inset - CORE_MARGIN,
    y: b.top + inset - CORE_MARGIN,
    width: b.width - inset * 2 + CORE_MARGIN * 2,
    height: b.height - inset * 2 + CORE_MARGIN * 2,
  };
  // A core that fills the window (round-display mode) leaves nowhere to go around.
  if (rect.width * rect.height > window.innerWidth * window.innerHeight * 0.6) return null;
  return rect;
}

const rectsOverlap = (a: Rect, b: Rect, pad = 0) =>
  a.x < b.x + b.width + pad && a.x + a.width + pad > b.x && a.y < b.y + b.height + pad && a.y + a.height + pad > b.y;

const overlapArea = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

/**
 * Where a new panel should appear. Looks at every free position and picks the
 * one that sits best around the core: beside it and level with it first, then
 * spreading outwards, keeping the two sides balanced, with the bands above
 * and below as the next choice. It never returns a spot over the core, and
 * avoids other panels whenever there is room.
 */
function scanForSpot(newW: number, newH: number, existing: Rect[], keep: Rect | null): { x: number; y: number } | null {
  const PAD = 20;
  const STEP = 20;
  const area = layoutArea();
  const maxX = area.left + area.width - newW;
  const maxY = area.top + area.height - newH;

  const coreX = keep ? keep.x + keep.width / 2 : 0;
  const coreY = keep ? keep.y + keep.height / 2 : 0;
  // How much is already on each side, so new panels even the layout out.
  let leftLoad = 0;
  let rightLoad = 0;
  if (keep) {
    for (const m of existing) {
      if (m.x + m.width / 2 < coreX) leftLoad += m.width * m.height;
      else rightLoad += m.width * m.height;
    }
  }

  const score = (x: number, y: number): number => {
    // With no core on screen: fill from the top-left, row by row.
    if (!keep) return y * 10_000 + x;
    const midY = y + newH / 2;
    if (x + newW <= keep.x || x >= keep.x + keep.width) {
      const left = x + newW <= keep.x;
      const gap = left ? keep.x - (x + newW) : x - (keep.x + keep.width);
      const heavier = left ? leftLoad > rightLoad : rightLoad > leftLoad;
      return gap + Math.abs(midY - coreY) * 0.8 + (heavier ? 260 : 0);
    }
    // Directly above or below the core: fine, but the sides come first.
    const gap = y + newH <= keep.y ? keep.y - (y + newH) : y - (keep.y + keep.height);
    return 140 + gap + Math.abs(x + newW / 2 - coreX) * 0.8;
  };

  let best: { x: number; y: number; score: number } | null = null;
  let leastBad: { x: number; y: number; cost: number } | null = null;
  for (let y = area.top; y <= maxY; y += STEP) {
    for (let x = area.left; x <= maxX; x += STEP) {
      const rect = { x, y, width: newW, height: newH };
      if (keep && rectsOverlap(rect, keep)) continue;
      const s = score(x, y);
      if (!existing.some(m => rectsOverlap(rect, m, PAD))) {
        if (!best || s < best.score) best = { x, y, score: s };
      } else if (!best) {
        // Crowded screen: remember the spot that covers the least of the others.
        const cost = existing.reduce((sum, m) => sum + overlapArea(rect, m), 0) + s;
        if (!leastBad || cost < leastBad.cost) leastBad = { x, y, cost };
      }
    }
  }
  if (best) return { x: best.x, y: best.y };
  if (leastBad) return { x: leastBad.x, y: leastBad.y };
  return null;
}

/**
 * Finds the place for a new panel, and the size it can have there. A panel
 * that is too big for any gap beside the core is made smaller rather than
 * laid over it; the user can resize it or open it large from there.
 */
function findOpenSpot(newW: number, newH: number, existing: Rect[]): Rect {
  const keep = coreKeepOut();
  const full = scanForSpot(newW, newH, existing, keep);
  if (full) return { ...full, width: newW, height: newH };

  const a = layoutArea();
  const area: Rect = { x: a.left, y: a.top, width: a.width, height: a.height };
  if (keep) {
    // Every free rectangle around the core, largest fit first.
    const fits = freeRects(area, keep)
      .map(r => ({ width: Math.min(newW, Math.floor(r.width)), height: Math.min(newH, Math.floor(r.height)) }))
      .filter(f => f.width >= 200 && f.height >= 140)
      .sort((p, q) => q.width * q.height - p.width * p.height);
    for (const fit of fits) {
      const spot = scanForSpot(fit.width, fit.height, existing, keep);
      if (spot) return { ...spot, ...fit };
    }
  }
  // Nowhere at all beside the core (a very small window): the top-left corner.
  return { x: area.x, y: area.y, width: Math.min(newW, area.width), height: Math.min(newH, area.height) };
}

/** The four full-length rectangles left around the core: beside it, above it and below it. */
function freeRects(area: Rect, keep: Rect): Rect[] {
  const right = area.x + area.width;
  const bottom = area.y + area.height;
  return [
    { x: area.x, y: area.y, width: keep.x - area.x, height: area.height },
    { x: keep.x + keep.width, y: area.y, width: right - (keep.x + keep.width), height: area.height },
    { x: area.x, y: area.y, width: area.width, height: keep.y - area.y },
    { x: area.x, y: keep.y + keep.height, width: area.width, height: bottom - (keep.y + keep.height) },
  ].filter(r => r.width > 0 && r.height > 0);
}

// ── Auto-layout ──────────────────────────────────────────────────────────────

/** The part of the screen panels may occupy: clear of the top rail and the edges. */
function layoutArea(bottomReserve = 24) {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const left = vw < 700 ? 12 : 60;
  const top = 72;
  return { left, top, width: Math.max(240, vw - left - 24), height: Math.max(200, vh - top - bottomReserve) };
}

const TILE_GAP = 16;
const MIN_TILE_W = 230;
const MIN_TILE_H = 170;

/**
 * The free space around the core, as rectangles that do not overlap it or
 * each other. Two ways to cut it: tall columns either side with short bands
 * above and below the core, or wide bands above and below with short columns
 * beside it. Whichever leaves more usable room wins, so it works with the
 * core in the centre, in a corner, or docked small.
 */
function regionsAround(area: Rect, keep: Rect): Rect[] {
  const right = area.x + area.width;
  const bottom = area.y + area.height;
  const kl = Math.max(area.x, keep.x);
  const kr = Math.min(right, keep.x + keep.width);
  const kt = Math.max(area.y, keep.y);
  const kb = Math.min(bottom, keep.y + keep.height);
  const usable = (r: Rect) => r.width >= MIN_TILE_W && r.height >= MIN_TILE_H;

  const columns = [
    { x: area.x, y: area.y, width: kl - TILE_GAP - area.x, height: area.height },
    { x: kr + TILE_GAP, y: area.y, width: right - kr - TILE_GAP, height: area.height },
    { x: kl, y: area.y, width: kr - kl, height: kt - TILE_GAP - area.y },
    { x: kl, y: kb + TILE_GAP, width: kr - kl, height: bottom - kb - TILE_GAP },
  ].filter(usable);
  const bands = [
    { x: area.x, y: area.y, width: area.width, height: kt - TILE_GAP - area.y },
    { x: area.x, y: kb + TILE_GAP, width: area.width, height: bottom - kb - TILE_GAP },
    { x: area.x, y: kt, width: kl - TILE_GAP - area.x, height: kb - kt },
    { x: kr + TILE_GAP, y: kt, width: right - kr - TILE_GAP, height: kb - kt },
  ].filter(usable);

  const total = (rs: Rect[]) => rs.reduce((sum, r) => sum + r.width * r.height, 0);
  return total(columns) >= total(bands) ? columns : bands;
}

interface Tile { id: string; weight: number }

/** Shares a length between tiles by weight, without letting any fall below `min`. */
function shareOut(total: number, weights: number[], min: number): number[] {
  const n = weights.length;
  if (total <= n * min) return weights.map(() => total / n);
  const sizes = new Array<number>(n).fill(0);
  const fixed = new Array<boolean>(n).fill(false);
  for (let pass = 0; pass < n; pass++) {
    const free = total - sizes.reduce((sum, v, i) => sum + (fixed[i] ? v : 0), 0);
    const weight = weights.reduce((sum, w, i) => sum + (fixed[i] ? 0 : w), 0) || 1;
    let changed = false;
    weights.forEach((w, i) => {
      if (fixed[i]) return;
      sizes[i] = (free * w) / weight;
      if (sizes[i] < min) { sizes[i] = min; fixed[i] = true; changed = true; }
    });
    if (!changed) break;
  }
  return sizes;
}

/**
 * Arranges tiles in a region as a mosaic rather than a grid: columns of
 * different widths (the wider one nearer the core), each tile as tall as its
 * weight asks for, light tiles pulled in narrower, and a short stack centred
 * instead of stretched. No two decks, and no two tiles, come out the same.
 */
function mosaic(region: Rect, tiles: Tile[], coreOnRight: boolean): Map<string, Rect> {
  const out = new Map<string, Rect>();
  const k = tiles.length;
  if (!k) return out;
  const cols = region.width >= 1000 && k >= 5 ? 3 : region.width >= 600 && k >= 3 ? 2 : 1;
  const shares = cols === 3 ? [0.27, 0.33, 0.4] : cols === 2 ? [0.42, 0.58] : [1];
  if (!coreOnRight) shares.reverse();
  const usable = region.width - TILE_GAP * (cols - 1);
  const widths = shares.map(f => Math.floor(usable * f));

  // Deal the tiles out so each column carries weight in proportion to its width.
  const columns: Tile[][] = shares.map(() => []);
  const load = shares.map(() => 0);
  for (const tile of tiles) {
    let pick = 0;
    let least = Infinity;
    shares.forEach((f, c) => {
      const after = (load[c] + tile.weight) / f;
      if (after < least) { least = after; pick = c; }
    });
    columns[pick].push(tile);
    load[pick] += tile.weight;
  }

  let x = region.x;
  columns.forEach((column, c) => {
    const colW = widths[c];
    if (column.length) {
      const room = region.height - TILE_GAP * (column.length - 1);
      const heights = shareOut(room, column.map(t => t.weight), MIN_TILE_H)
        // A lone tile is not stretched into a tower.
        .map(h => Math.floor(Math.min(h, colW * 1.35)));
      const used = heights.reduce((sum, h) => sum + h, 0) + TILE_GAP * (column.length - 1);
      let y = region.y + Math.max(0, Math.round((region.height - used) / 2));
      column.forEach((tile, i) => {
        // Light tiles sit narrower, tucked against the side nearer the core.
        const narrow = tile.weight < 1 && colW >= 300 && column.length > 1;
        const w = narrow ? Math.round(colW * 0.78) : colW;
        out.set(tile.id, { x: Math.round(coreOnRight ? x + colW - w : x), y, width: w, height: heights[i] });
        y += heights[i] + TILE_GAP;
      });
    }
    x += colW + TILE_GAP;
  });
  return out;
}

/**
 * Lays a deck out around the core. Each free region takes the panels it has
 * room for, by weight, and arranges them as a mosaic. With no core on screen
 * the deck has the whole area.
 */
function tileDeck(modules: ModuleData[], deckId: string): ModuleData[] {
  const tiles: Tile[] = modules.filter(m => m.deckId === deckId).map(m => ({ id: m.id, weight: m.deckWeight ?? 1 }));
  if (!tiles.length) return modules;
  const a = layoutArea(76); // room for the deck bar
  const area: Rect = { x: a.left, y: a.top, width: a.width, height: a.height };
  const keep = coreKeepOut();
  let regions = keep && rectsOverlap(area, keep) ? regionsAround(area, keep) : [area];
  // A window too small to fit anything beside the core: use all of it.
  if (!regions.length) regions = [area];
  const coreX = keep ? keep.x + keep.width / 2 : Infinity;

  // Hand panels out one at a time to whichever region has the most room per unit of weight.
  const groups: Tile[][] = regions.map(() => []);
  const load = regions.map(() => 0);
  for (const tile of tiles) {
    let pick = 0;
    let room = -1;
    regions.forEach((r, j) => {
      const each = (r.width * r.height) / (load[j] + tile.weight);
      if (each > room) { room = each; pick = j; }
    });
    groups[pick].push(tile);
    load[pick] += tile.weight;
  }

  const place = new Map<string, Rect>();
  regions.forEach((r, j) => {
    for (const [id, cell] of mosaic(r, groups[j], r.x + r.width / 2 < coreX)) place.set(id, cell);
  });
  return modules.map(m => {
    const cell = place.get(m.id);
    return cell ? { ...m, ...cell, userSized: true, rightOffset: undefined } : m;
  });
}

/** Re-places the standing panels around the core, largest first, keeping each one's size. */
function tidyModules(modules: ModuleData[]): ModuleData[] {
  const movable = modules.filter(m => !m.deckId && m.type !== 'music' && m.type !== 'ha-toggle');
  const placed: Rect[] = [];
  const spots = new Map<string, Rect>();
  for (const m of [...movable].sort((p, q) => q.width * q.height - p.width * p.height)) {
    const spot = findOpenSpot(m.width, m.height, placed);
    spots.set(m.id, spot);
    placed.push(spot);
  }
  return modules.map(m => {
    const spot = spots.get(m.id);
    return spot ? { ...m, ...spot, rightOffset: undefined } : m;
  });
}

/** Moves panels Jarvis placed off the core, if it has come to rest under them. */
function clearOfCore(modules: ModuleData[]): ModuleData[] {
  const keep = coreKeepOut();
  if (!keep) return modules;
  let next = modules;
  for (const m of modules) {
    if (!m.autoPlaced || m.deckId || m.type === 'music' || m.type === 'ha-toggle') continue;
    const current = next.find(x => x.id === m.id)!;
    if (!rectsOverlap(current, keep)) continue;
    const others = next.filter(x => x.id !== m.id && !x.deckId);
    const spot = findOpenSpot(current.width, current.height, others);
    if (spot.x === current.x && spot.y === current.y) continue;
    // Still on the core after looking: nothing better exists, so leave it be.
    if (rectsOverlap(spot, keep)) continue;
    next = next.map(x => (x.id === m.id ? { ...x, ...spot, rightOffset: undefined } : x));
  }
  return next;
}

function buildDefaultModules(w: number): ModuleData[] {
  return defaultModules(w).map(m => ({ ...m, autoPlaced: true }));
}

function defaultModules(w: number): ModuleData[] {
  if (process.env.NEXT_PUBLIC_THEIA_STANDALONE === 'true') {
    return [
      { id: '1', type: 'clock', ...WIDGET_META.clock, x: 50, y: 50 },
      { id: '2', type: 'system', ...WIDGET_META.system, x: 50, y: 250 },
      {
        id: 'aletheia-paste-receiver',
        type: 'custom',
        title: 'PASTE RECEIVER',
        x: Math.max(360, w - 450),
        y: 50,
        rightOffset: 450,
        width: 400,
        height: 380,
        widgetConfig: { widgetId: 'aletheia-paste-receiver' },
      },
      { id: '4', type: 'terminal', ...WIDGET_META.terminal, title: 'COMMS LOG', x: Math.max(360, w - 450), y: 450, rightOffset: 450 },
    ];
  }
  return [
    { id: '1', type: 'clock',   ...WIDGET_META.clock,   x: 50,       y: 50  },
    { id: '2', type: 'system',  ...WIDGET_META.system,  x: 50,       y: 250 },
    { id: '3', type: 'network', ...WIDGET_META.network, x: 50,       y: 520 },
    { id: '4', type: 'map',     ...WIDGET_META.map,     x: w - 450,  y: 50,  rightOffset: 450 },
    { id: '5', type: 'suit',    ...WIDGET_META.suit,    x: w - 300,  y: 320, rightOffset: 300 },
  ];
}

/**
 * The panels the HUD is about to show, for the boot intro to draw its frames
 * over. Reads the same saved layout HUDLayer restores, so a rearranged or
 * customised HUD gets an intro that matches it, not the factory defaults.
 * Floaters (music, power buttons) are not panels and have no frame.
 */
export function hudIntroFrames(w: number): Array<{ id: string; label: string; x: number; y: number; w: number; h: number }> {
  const modules = loadSavedLayout(w) ?? buildDefaultModules(w);
  return modules
    .filter(m => m.type !== 'music' && m.type !== 'ha-toggle')
    .map(m => ({ id: m.id, label: m.title, x: m.x, y: m.y, w: m.width, h: m.height }));
}

export function HUDLayer({ scanReady = true }: { scanReady?: boolean }) {
  const isMobile = useIsMobile();
  const [modules, setModules] = useState<ModuleData[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  /** Panel ids, back to front. */
  const [order, setOrder] = useState<string[]>([]);
  /** The deck on screen, if any. While one is up the standing panels step aside. */
  const [deck, setDeck] = useState<DeckState | null>(null);
  /** The same deck for event handlers, which outlive the render that made them. */
  const deckRef = useRef<DeckState | null>(null);
  const hydratedRef = useRef(false);

  const bringToFront = (id: string) => {
    setOrder(prev => (prev[prev.length - 1] === id ? prev : [...prev.filter(x => x !== id), id]));
  };

  useEffect(() => {
    // On mobile, start with no default widgets — keeps the UI clean
    if (isMobile) return;
    // Restore the persisted layout; fall back to defaults on first run
    // A layout saved on a bigger window may not fit this one.
    const saved = loadSavedLayout(window.innerWidth);
    // A108: on the first arrival after setup the dashboard starts empty and
    // the arrival sequence opens the panels one at a time.
    const arriving = arrivalSequenceDue();
    setModules(arriving ? [] : allOnScreen(saved ?? buildDefaultModules(window.innerWidth)));
    hydratedRef.current = true;
    if (arriving) startArrivalSequence();

    // The window often opens small and is made full size a moment later, so
    // the size it had is kept to tell where each panel was sitting in it.
    let viewport = { w: window.innerWidth, h: window.innerHeight };
    const handleResize = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      const from = viewport;
      viewport = { w, h };
      setModules(prev => {
        const moved = rehomeAll(prev, from, w, h);
        const current = deckRef.current;
        // Nothing is left out past the edge when the window shrinks.
        return allOnScreen(current ? tileDeck(moved, current.id) : moved);
      });
    };

    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // The core moves: it docks small in a corner on other pages, returns to its
  // place on the home screen, and shifts when the window is resized. Once it
  // has settled, re-tile the deck around it and move aside any panel Jarvis
  // placed that it has ended up underneath.
  useEffect(() => {
    if (isMobile) return;
    let settleTimer: number | undefined;
    let observed: Element | null = null;
    const apply = () => {
      setModules(prev => {
        const current = deckRef.current;
        return clearOfCore(current ? tileDeck(prev, current.id) : prev);
      });
    };
    const settle = () => {
      window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(apply, 550);
    };
    const ro = new ResizeObserver(settle);
    // The core mounts after this layer, and is replaced when the page changes.
    const attach = () => {
      const el = document.querySelector('[data-jarvis-core]');
      if (el === observed) return;
      if (observed) ro.unobserve(observed);
      if (el) ro.observe(el);
      observed = el;
    };
    const onNavigate = () => { attach(); settle(); };
    attach();
    const finder = window.setInterval(attach, 3000);
    window.addEventListener('jarvis:navigate', onNavigate);
    window.addEventListener('resize', settle);
    return () => {
      ro.disconnect();
      window.clearInterval(finder);
      window.clearTimeout(settleTimer);
      window.removeEventListener('jarvis:navigate', onNavigate);
      window.removeEventListener('resize', settle);
    };
  }, [isMobile]);

  // Persist the live layout so widgets survive reloads (debounced)
  useEffect(() => {
    if (!hydratedRef.current || isMobile) return;
    const t = window.setTimeout(() => {
      try {
        localStorage.setItem(LAYOUT_KEY, JSON.stringify(sanitizeForStorage(modules)));
      } catch { /* storage full — non-critical */ }
    }, 400);
    return () => window.clearTimeout(t);
  }, [modules, isMobile]);

  // Tell the registry what is on screen, so Jarvis can see and close panels by
  // what they were opened for, not only by type.
  useEffect(() => {
    if (!hydratedRef.current) return;
    setHudWidgets(modules.map(m => ({ id: m.id, type: m.type, title: m.title, deckId: m.deckId })));
  }, [modules]);

  // Listen for Jarvis HUD control events
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{
        command: string;
        widget?: string;
        text?: string;
        title?: string;
        pdf_source?: string;
        module_id?: string;
        image_loading?: boolean;
        image_base64?: string;
        image_caption?: string;
        image_error?: string;
        id?: string;
        widget_config?: Record<string, unknown>;
        layout_name?: string;
      }>).detail;

      const { command, widget, text, title, pdf_source, module_id, image_loading, image_base64, image_caption, widget_config, layout_name } =
        detail;

      // ── Decks: a set of panels opened, tiled and dismissed together ───────
      if (command === 'open_deck' || command === 'deck_add') {
        const d = detail as typeof detail & { deck?: { id?: string; title?: string; loading?: boolean }; panels?: DeckPanel[] };
        const deckId = d.deck?.id?.trim();
        if (!deckId) return;
        // Late panels for a deck that has since been dismissed or replaced are dropped.
        if (command === 'deck_add' && deckRef.current?.id !== deckId) return;
        const panels = (Array.isArray(d.panels) ? d.panels : []).filter(p => p && typeof p.key === 'string' && (p.kind === 'pdf' ? !!p.pdfSource : !!p.spec));
        const incoming: ModuleData[] = panels.map(p => ({
          id: `${deckId}-${p.key}`,
          type: p.kind === 'pdf' ? 'pdf' : 'dynamic',
          title: (p.title || 'Display').toUpperCase(),
          x: 0, y: 0, width: 340, height: 300,
          deckId,
          userSized: true,
          frame: asFrame(p.frame),
          tone: p.tone,
          deckWeight: typeof p.weight === 'number' && p.weight > 0 ? p.weight : 1,
          ...(p.kind === 'pdf' ? { pdfSource: p.pdfSource } : { widgetConfig: { spec: p.spec } }),
        }));
        if (command === 'open_deck') {
          const next = { id: deckId, title: (d.deck?.title ?? 'Deck').trim() || 'Deck', loading: d.deck?.loading !== false };
          deckRef.current = next;
          setDeck(next);
          setExpandedId(null);
          // One deck at a time: a new one replaces the last.
          setModules(prev => tileDeck([...prev.filter(m => !m.deckId), ...incoming], deckId));
          if (incoming.length) sfx('app_open', 0.5);
        } else {
          const updated = { ...deckRef.current!, loading: d.deck?.loading === true };
          deckRef.current = updated;
          setDeck(updated);
          if (incoming.length) {
            setModules(prev => {
              const have = new Set(prev.map(m => m.id));
              return tileDeck([...prev, ...incoming.filter(m => !have.has(m.id))], deckId);
            });
          }
        }
        return;
      }

      if (command === 'close_deck') {
        if (!deckRef.current) return;
        deckRef.current = null;
        setDeck(null);
        setExpandedId(null);
        setModules(prev => prev.filter(m => !m.deckId));
        sfx('app_close', 0.6);
        return;
      }

      if (command === 'tidy') {
        setExpandedId(null);
        setModules(prev => tidyModules(prev));
        return;
      }

      // ── Named layout presets ──────────────────────────────────────────────
      if (command === 'save_layout') {
        const name = (layout_name ?? '').trim().toLowerCase();
        if (!name) return;
        setModules(prev => {
          const presets = loadPresets();
          presets[name] = sanitizeForStorage(prev);
          try { localStorage.setItem(PRESETS_KEY, JSON.stringify(presets)); } catch { /* non-critical */ }
          notify('LAYOUT SAVED', `Preset "${name.toUpperCase()}" stored (${prev.length} widgets).`, 'success');
          return prev;
        });
        return;
      }

      if (command === 'load_layout') {
        const name = (layout_name ?? '').trim().toLowerCase();
        if (!name) return;
        const presets = loadPresets();
        const preset = presets[name];
        if (!preset) {
          notify('LAYOUT NOT FOUND', `No preset named "${name.toUpperCase()}".`, 'warn');
          return;
        }
        const w = window.innerWidth;
        deckRef.current = null;
        setDeck(null);
        setModules(preset
          .filter(m => WIDGET_META[m.type])
          .map(m => m.home ? settleHome(m, w, window.innerHeight) : m.rightOffset !== undefined ? { ...m, x: w - m.rightOffset } : m));
        setExpandedId(null);
        notify('LAYOUT LOADED', `Preset "${name.toUpperCase()}" active.`, 'info');
        return;
      }

      if (command === 'delete_layout') {
        const name = (layout_name ?? '').trim().toLowerCase();
        if (!name) return;
        const presets = loadPresets();
        if (presets[name]) {
          delete presets[name];
          try { localStorage.setItem(PRESETS_KEY, JSON.stringify(presets)); } catch { /* non-critical */ }
          notify('LAYOUT DELETED', `Preset "${name.toUpperCase()}" removed.`, 'info');
        }
        return;
      }

      if (command === 'set_image') {
        const targetId = detail.id;
        if (!targetId) return;
        setModules((prev) =>
          prev.map((m) =>
            m.id === targetId
              ? {
                  ...m,
                  imageBase64: detail.image_base64,
                  imageLoading: false,
                  imageError: detail.image_error,
                  ...(detail.title?.trim()
                    ? { title: detail.title.trim().toUpperCase() }
                    : {}),
                }
              : m
          )
        );
        return;
      }

      // ── Generated widgets: update in place by id ─────────────────────────
      if (command === 'set_custom') {
        const targetId = detail.id;
        if (!targetId) return;
        const d = detail as typeof detail & { width?: number; height?: number; error?: string };
        setModules(prev => prev.map(m => {
          if (m.id !== targetId) return m;
          const grow = typeof d.width === 'number' && typeof d.height === 'number' && m.widgetConfig?.building;
          let place = {};
          if (grow) {
            const w = d.width!, h = d.height! + 30;
            const others = prev.filter(o => o.id !== targetId);
            const grown = { x: m.x, y: m.y, width: w, height: h };
            const keep = coreKeepOut();
            const collides = others.some(o => rectsOverlap(grown, o)) || (!!keep && !!m.autoPlaced && rectsOverlap(grown, keep));
            const offscreen = m.x + w > window.innerWidth || m.y + h > window.innerHeight;
            place = collides || offscreen ? findOpenSpot(w, h, others) : { width: w, height: h };
          }
          return {
              ...m,
              ...(d.title?.trim() ? { title: d.title.trim().toUpperCase() } : {}),
              ...place,
              widgetConfig: {
                ...m.widgetConfig,
                building: false,
                error: d.error,
                version: Date.now(),
              },
            };
        }));
        return;
      }

      // Several panels at once, from manage_widgets. A deck left with no panels is over.
      if (command === 'close_ids') {
        const ids = new Set(((detail as typeof detail & { ids?: unknown }).ids as string[] | undefined) ?? []);
        if (!ids.size) return;
        setModules(prev => {
          const rest = prev.filter(m => !ids.has(m.id));
          if (rest.length === prev.length) return prev;
          sfx('app_close', 0.6);
          const openDeck = deckRef.current;
          if (openDeck && !rest.some(m => m.deckId === openDeck.id)) {
            deckRef.current = null;
            setTimeout(() => setDeck(null), 0);
            return rest;
          }
          return openDeck ? tileDeck(rest, openDeck.id) : rest;
        });
        if (expandedId && ids.has(expandedId)) setExpandedId(null);
        return;
      }

      if (command === 'close_id') {
        const targetId = detail.id;
        if (!targetId) return;
        setModules(prev => prev.filter(m => m.id !== targetId));
        if (expandedId === targetId) setExpandedId(null);
        return;
      }

      if (command === 'clear') {
        deckRef.current = null;
        setDeck(null);
        setModules([]);
        setExpandedId(null);
        return;
      }

      if (command === 'reset') {
        deckRef.current = null;
        setDeck(null);
        if (!isMobile) setModules(buildDefaultModules(window.innerWidth));
        setExpandedId(null);
        return;
      }

      const rawType = String(widget ?? '').trim().toLowerCase();
      if (command === 'open' && (rawType === 'paste' || rawType === 'paste-receiver' || rawType === 'paste receiver')) {
        window.dispatchEvent(
          new CustomEvent('jarvis:hud', {
            detail: {
              command: 'open',
              widget: 'custom',
              module_id: 'aletheia-paste-receiver',
              title: 'PASTE RECEIVER',
              widget_config: { widgetId: 'aletheia-paste-receiver' },
            },
          }),
        );
        return;
      }
      const type = (
        rawType === 'jarvis-trace' || rawType === 'jarvis trace' || rawType === 'trace' || rawType === 'transcript' || rawType === 'comms-log'
          ? 'terminal'
          : rawType === 'brief' || rawType === 'triage' || rawType === 'executive-overview' || rawType === 'executive brief'
            ? 'executive-brief'
            : rawType === 'studio' || rawType === 'kurzgesagt' || rawType === 'video-studio' || rawType === 'kurzgesagt studio' || rawType === 'video-player' || rawType === 'sozo-video'
              ? 'kurzgesagt-studio'
              : widget
      ) as WidgetType;
      if (!type || !WIDGET_META[type]) return;

      // A deck has the screen to itself. Anything else the user asks to open
      // would land behind it, so the deck makes way first.
      if (command === 'open' && deckRef.current) {
        deckRef.current = null;
        setDeck(null);
        setExpandedId(null);
        setModules(prev => prev.filter(m => !m.deckId));
      }

      if (command === 'open' && (type === 'dynamic' || type === 'custom')) {
        const id = module_id?.trim() || `${type}-${Date.now()}`;
        const cfg = widget_config ?? {};
        setModules(prev => {
          const existing = prev.find(m => m.id === id);
          if (existing) {
            return prev.map(m => m.id === id
              ? {
                  ...m,
                  ...(title?.trim() ? { title: title.trim().toUpperCase() } : {}),
                  widgetConfig: type === 'custom'
                    ? { ...m.widgetConfig, ...cfg, version: Date.now() }
                    : cfg,
                }
              : m);
          }
          let size = WIDGET_META[type];
          if (type === 'dynamic' && cfg.spec) {
            const est = estimateSpecSize(cfg.spec as WidgetSpec);
            size = { ...size, width: est.width, height: est.height };
          }
          if (type === 'custom') {
            const saved = getSavedWidget(String(cfg.widgetId ?? id));
            if (saved) size = { ...size, width: saved.width, height: saved.height + 30 };
            else if (cfg.building) size = { ...size, width: 340, height: 280 };
          }
          const spot = findOpenSpot(size.width, size.height, prev);
          return [...prev, {
            id,
            type,
            title: title?.trim() ? title.trim().toUpperCase() : size.title,
            ...spot,
            widgetConfig: { ...cfg, ...(type === 'custom' ? { widgetId: cfg.widgetId ?? id } : {}) },
            autoPlaced: true,
          }];
        });
        bringToFront(id);
        return;
      }

      if (command === 'open') {
        if (type === 'pdf' && !(pdf_source ?? '').trim()) return;

        const newModuleId =
          type === 'image' && module_id?.trim() ? module_id.trim() : String(Date.now());
        setModules(prev => {
          const multiInstance = MULTI_INSTANCE.includes(type);
          if (!multiInstance && prev.some(m => m.type === type)) {
            const already = prev.find(m => m.type === type);
            if (already) setTimeout(() => bringToFront(already.id), 0);
            return prev;
          }
          const meta = WIDGET_META[type];
          // A document opens beside the core at a readable size, not over it.
          const wanted = type === 'pdf' ? { width: 560, height: 720 } : meta;
          const spot = findOpenSpot(wanted.width, wanted.height, prev);
          const moduleTitle = title?.trim()
            ? title.trim().toUpperCase()
            : meta.title;
          const textContent = type === 'text' ? (text ?? '') : undefined;
          const pdfSource = type === 'pdf' ? (pdf_source ?? '').trim() : undefined;
          if (type === 'pdf' && !pdfSource) return prev;

          const imageCaption =
            type === 'image' && typeof image_caption === 'string' ? image_caption : undefined;

          return [
            ...prev,
            {
              id: newModuleId,
              type,
              title: moduleTitle,
              ...spot,
              ...(type === 'pdf' ? { userSized: true } : {}),
              textContent,
              pdfSource,
              widgetConfig: widget_config,
              ...(type === 'image'
                ? {
                    imageLoading: !!image_loading,
                    imageBase64: typeof image_base64 === 'string' ? image_base64 : undefined,
                    imageCaption,
                    imageError: undefined,
                  }
                : {}),
              autoPlaced: true,
            },
          ];
        });
        bringToFront(newModuleId);
      }

      if (command === 'close') {
        setModules(prev => {
          const targets = prev.filter(m => m.type === type);
          if (targets.length === 0) return prev;
          const closingExpanded = targets.some(m => m.id === expandedId);
          if (closingExpanded) setExpandedId(null);
          sfx('app_close', 0.6);
          return prev.filter(m => m.type !== type);
        });
      }
    };

    window.addEventListener('jarvis:hud', handler);
    return () => window.removeEventListener('jarvis:hud', handler);
  }, [expandedId]);

  useEffect(() => {
    const onOpenTriage = (e: Event) => {
      const detail = (e as CustomEvent<{ text?: string; contextLabel?: string }>).detail;
      if (!detail?.text) return;
      (window as unknown as { __aletheiaPendingTriage?: { text: string; contextLabel?: string } }).__aletheiaPendingTriage = {
        text: detail.text,
        contextLabel: detail.contextLabel,
      };
      window.dispatchEvent(new CustomEvent('jarvis:hud', { detail: { command: 'open', widget: 'executive-brief' } }));
    };
    window.addEventListener('jarvis:open-triage', onOpenTriage);
    return () => window.removeEventListener('jarvis:open-triage', onOpenTriage);
  }, []);

  // Listen for open-model events from function calls
  useEffect(() => {
    const handler = (e: Event) => {
      const { path, name } = (e as CustomEvent<{ path: string; name: string }>).detail;
      const meta = WIDGET_META['model-viewer'];
      const spot = findOpenSpot(meta.width, meta.height, modules.filter(m => !m.deckId));
      deckRef.current = null;
      setDeck(null);
      setModules(prev => [...prev.filter(m => !m.deckId), {
        id: `model-${Date.now()}`,
        type: 'model-viewer',
        title: name.toUpperCase(),
        ...spot,
        modelPath: path,
        autoPlaced: true,
      }]);
    };
    window.addEventListener('jarvis:open-model', handler);
    return () => window.removeEventListener('jarvis:open-model', handler);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modules]);

  const removeModule = (id: string) => {
    setModules(prev => {
      const gone = prev.find(m => m.id === id);
      const rest = prev.filter(m => m.id !== id);
      // Closing one panel of a deck closes the gap it leaves.
      return gone?.deckId ? tileDeck(rest, gone.deckId) : rest;
    });
    if (expandedId === id) setExpandedId(null);
  };

  // ── Deck controls ─────────────────────────────────────────────────────────
  const deckPanels = deck ? modules.filter(m => m.deckId === deck.id) : [];
  // A deck whose last panel was closed, and that is not waiting on more, is over.
  const liveDeck = deck && (deck.loading || deckPanels.length > 0) ? deck : null;
  const deckIndex = deckPanels.findIndex(m => m.id === expandedId);

  const closeDeck = useCallback(() => {
    window.dispatchEvent(new CustomEvent('jarvis:hud', { detail: { command: 'close_deck' } }));
  }, []);

  /** Flip to the next or previous panel, opened large. */
  const flipDeck = (by: number) => {
    if (!deckPanels.length) return;
    const from = deckIndex < 0 ? (by > 0 ? -1 : 0) : deckIndex;
    const next = deckPanels[(from + by + deckPanels.length) % deckPanels.length];
    sfx('click', 0.4);
    setExpandedId(next.id);
    bringToFront(next.id);
  };
  const flipDeckRef = useRef(flipDeck);
  useEffect(() => { flipDeckRef.current = flipDeck; });

  // Arrow keys flip through the deck while a panel is open large.
  const flipping = !!liveDeck && deckIndex >= 0;
  useEffect(() => {
    if (!flipping) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable)) return;
      if (e.key === 'ArrowRight') flipDeckRef.current(1);
      if (e.key === 'ArrowLeft') flipDeckRef.current(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [flipping]);

  const toggleExpand = (id: string) => {
    setExpandedId(prev => prev === id ? null : id);
  };

  const handleResize = (id: string, width: number, height: number) => {
    setModules(prev => prev.map(m => 
      m.id === id ? { ...m, width, height, userSized: true, autoPlaced: false } : m
    ));
  };

  /** Fit a panel to its content, unless the user sized it themselves. */
  const handleContentHeight = useCallback((id: string, needed: number) => {
    const cap = Math.min(620, window.innerHeight - 96);
    const h = Math.max(110, Math.min(cap, needed));
    setModules(prev => {
      const m = prev.find(x => x.id === id);
      if (!m || m.userSized || NO_FIT.includes(m.type)) return prev;
      // A panel placed clear of the core must not grow down onto it.
      let fit = h;
      const keep = coreKeepOut();
      if (keep && !rectsOverlap(m, keep) && rectsOverlap({ ...m, height: h }, keep)) {
        fit = Math.max(110, Math.min(h, Math.floor(keep.y - m.y)));
      }
      if (Math.abs(m.height - fit) < 6) return prev;
      // A panel that grows near the bottom edge moves up rather than spilling off.
      return prev.map(x => (x.id === id ? keepOnScreen({ ...x, height: fit }, window.innerWidth, window.innerHeight) : x));
    });
  }, []);

  /** Remember where a panel was dragged to, so the layout survives reloads. */
  const handleMove = (id: string, x: number, y: number) => {
    setModules(prev => prev.map(m => {
      if (m.id !== id) return m;
      // Panels anchored to the right edge stay anchored, at their new offset.
      // Where the user puts a panel is their call, the core included, as long
      // as it stays on screen.
      // Its home is wherever it was let go.
      return withHome(keepOnScreen({ ...m, x, y, autoPlaced: false }, window.innerWidth, window.innerHeight, true), window.innerWidth, window.innerHeight);
    }));
  };

  // ── Dragging a panel onto the core puts what it holds into Jarvis's memory ──
  /** A note, a picture or a document can be kept; a clock or a chart has nothing to keep. */
  const keepable = (m: ModuleData | undefined) =>
    !!m && ((m.type === 'text' && !!m.textContent?.trim()) || (m.type === 'image' && !!m.imageBase64) || (m.type === 'pdf' && /^(https?:\/\/|\/)/.test(m.pdfSource ?? '')));
  const armedRef = useRef<string | null>(null);

  const handleDragPoint = (id: string, x: number, y: number) => {
    const on = keepable(modules.find(m => m.id === id)) && overCore(x, y);
    if (on === (armedRef.current === id)) return;
    armedRef.current = on ? id : null;
    signalMemoryHover(on);
  };

  const handleDropPoint = (id: string, x: number, y: number): boolean => {
    const wasArmed = armedRef.current === id;
    armedRef.current = null;
    signalMemoryHover(false);
    const m = modules.find(mod => mod.id === id);
    if (!wasArmed || !m || !keepable(m)) return false;
    const base = (m.title || 'Untitled').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/\b\w/g, c => c.toUpperCase()) || 'Untitled';
    void (async () => {
      try {
        if (m.type === 'text') {
          await createMemoryText(`${base}.md`, m.textContent ?? '', 'A note from the dashboard');
        } else if (m.type === 'image') {
          const bytes = Uint8Array.from(atob(m.imageBase64!), c => c.charCodeAt(0));
          await addMemoryFiles([new File([bytes], `${m.imageCaption?.slice(0, 60) || base}.png`, { type: 'image/png' })]);
        } else {
          const res = await fetch(m.pdfSource!);
          if (!res.ok) throw new Error('The document could not be fetched.');
          await addMemoryFiles([new File([await res.blob()], `${base}.pdf`, { type: 'application/pdf' })]);
        }
        signalAbsorb(x, y, 1);
        sfx('select_confirm', 0.7);
        removeModule(id);
      } catch (e) {
        notify('That could not be kept', e instanceof Error ? e.message : String(e), 'error');
      }
    })();
    // The panel stays where it was until it is safely in memory.
    return false;
  };

  const setModuleTitle = (id: string, title: string) => {
    if (!title.trim()) return;
    setModules(prev => prev.map(m => (m.id === id ? { ...m, title: title.trim().toUpperCase() } : m)));
  };

  return (
    <div className="fixed inset-0 pointer-events-none z-10 overflow-hidden">
      {/* Backdrop when expanded - Blurs background */}
      <AnimatePresence>
        {expandedId && (
          <motion.div
            key="hud-backdrop"
            className="absolute inset-0 bg-black/75 backdrop-blur-md pointer-events-auto z-40"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.25 }}
            onClick={() => setExpandedId(null)}
          />
        )}
      </AnimatePresence>

      {/* Music floater — bare draggable, no HUDModule chrome */}
      {modules.filter(m => m.type === 'music').map(module => (
        <WidgetBoundary key={module.id} name="music" onRemove={() => removeModule(module.id)}>
          <MusicFloater initialX={module.x} initialY={module.y} onClose={() => removeModule(module.id)} />
        </WidgetBoundary>
      ))}

      {/* HA power button floaters — bare draggable glowing icons */}
      {modules.filter(m => m.type === 'ha-toggle').map(module => (
        <WidgetBoundary key={module.id} name="ha-toggle" onRemove={() => removeModule(module.id)}>
          <HAPowerButtonFloater initialX={module.x} initialY={module.y} config={module.widgetConfig} onClose={() => removeModule(module.id)} />
        </WidgetBoundary>
      ))}

      <AnimatePresence>
      {modules
        .filter(m => m.type !== 'music' && m.type !== 'ha-toggle')
        // While a deck is up it has the screen; the standing panels return when it is dismissed.
        .filter(m => (liveDeck ? m.deckId === liveDeck.id : !m.deckId))
        .map((module, index) => (
        <HUDModule
          key={module.id}
          // At boot the core builds the panels one after another.
          revealDelay={0.15 + index * 0.13}
          id={module.id}
          frame={frameOf(module)}
          tone={module.tone}
          title={module.title}
          initialX={module.x}
          initialY={module.y}
          width={module.width}
          height={module.height}
          onDelete={removeModule}
          isExpanded={expandedId === module.id}
          onToggleExpand={toggleExpand}
          onResize={handleResize}
          onMove={handleMove}
          onDragPoint={handleDragPoint}
          onDropPoint={handleDropPoint}
          onFocus={bringToFront}
          onContentHeight={handleContentHeight}
          zIndex={10 + Math.max(0, order.indexOf(module.id))}
          status={module.type === 'custom' && module.widgetConfig?.building ? 'building' : undefined}
          busy={module.type === 'custom' && !!module.widgetConfig?.building}
          scanReady={scanReady}
          expandedSize={module.type === 'pdf' ? 'large' : 'standard'}
          embedContent={module.type === 'image' || module.type === 'model-viewer' || module.type === 'weather-radar' || module.type === 'camera-feed' || module.type === 'printer-camera' || module.type === 'coding' || module.type === 'custom'}
        >
          {/* One widget failing to draw must not take the others, or the app, with it. */}
          <WidgetBoundary name={module.type} onRemove={() => removeModule(module.id)}>
          {module.type === 'clock' && <ClockWidget />}
          {module.type === 'system' && <SystemStatusWidget />}
          {module.type === 'network' && <NetworkGraphWidget />}
          {module.type === 'map' && <MapWidget />}
          {module.type === 'suit' && <SuitWidget />}
          {module.type === 'text' && (
            <TextWidget content={module.textContent ?? ''} />
          )}
          {module.type === 'pdf' && (
            <PdfWidget source={module.pdfSource ?? ''} />
          )}
          {module.type === 'image' && (
            <ImageWidget
              imageBase64={module.imageBase64}
              loading={module.imageLoading ?? false}
              error={module.imageError}
              caption={module.imageCaption}
            />
          )}
          {module.type === 'terminal' && <TerminalWidget />}
          {module.type === 'tv' && <TVWidget />}
          {module.type === 'printer' && <PrinterWidget config={module.widgetConfig} />}
          {module.type === 'printer-camera' && <PrinterCameraWidget config={module.widgetConfig} />}
          {module.type === 'coding' && <CodingWidget />}
          {module.type === 'agent-tasks' && <AgentTasksWidget />}
          {module.type === 'agent-team' && <AgentTeamWidget />}
          {module.type === 'executive-brief' && <ExecutiveBriefWidget />}
          {module.type === 'kurzgesagt-studio' && <KurzgesagtStudioWidget />}
          {module.type === 'weather-home' && <WeatherHomeWidget />}
          {module.type === 'ha-device' && <HADeviceWidget config={module.widgetConfig} />}
          {module.type === 'model-viewer' && <ModelHudWidget modelPath={module.modelPath ?? ''} />}
          {module.type === 'agenda' && <AgendaWidget />}
          {module.type === 'todo' && <TodoWidget />}
          {module.type === 'stocks' && <StocksWidget config={module.widgetConfig} />}
          {module.type === 'headlines' && <HeadlinesWidget />}
          {module.type === 'timer' && <TimerWidget />}
          {module.type === 'weather-radar' && <WeatherRadarWidget />}
          {module.type === 'camera-feed' && <CameraFeedWidget />}
          {module.type === 'transcript' && <TerminalWidget />}
          {module.type === 'uptime' && <UptimeWidget config={module.widgetConfig} />}
          {module.type === 'orbit' && <OrbitWidget />}
          {module.type === 'calculator' && <CalculatorWidget />}
          {module.type === 'dynamic' && (
            <DynamicWidget
              moduleId={module.id}
              spec={module.widgetConfig?.spec as WidgetSpec | undefined}
              // With no header rail the widget names itself, quietly.
              showLabel={frameOf(module) === 'card'}
            />
          )}
          {module.type === 'custom' && (
            <CustomWidget
              moduleId={module.id}
              config={module.widgetConfig as CustomWidgetConfig | undefined}
              onTitle={(t) => setModuleTitle(module.id, t)}
              onResize={(w, h) => handleResize(module.id, w, h + 30)}
              onClose={() => removeModule(module.id)}
            />
          )}
          </WidgetBoundary>
        </HUDModule>
      ))}
      </AnimatePresence>

      {/* Deck bar: what is being shown, flip through it, dismiss it all */}
      <AnimatePresence>
        {liveDeck && (
          <motion.div
            key="deck-bar"
            role="toolbar"
            aria-label={`${liveDeck.title} deck`}
            className="pointer-events-auto absolute bottom-5 left-1/2 z-[70] flex max-w-[calc(100vw-32px)] -translate-x-1/2 items-center gap-1.5 rounded-full py-1.5 pl-4 pr-1.5"
            style={{
              background: 'linear-gradient(160deg, rgba(255,255,255,0.12), rgba(255,255,255,0.03)), var(--hud-glass)',
              border: '1px solid rgba(var(--accent-rgb), 0.35)',
              boxShadow: '0 12px 40px rgba(0,0,0,0.5), inset 0 0 0 1px rgba(255,255,255,0.05)',
              backdropFilter: 'blur(20px) saturate(140%)',
              WebkitBackdropFilter: 'blur(20px) saturate(140%)',
            }}
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 16 }}
            transition={{ duration: 0.22 }}
          >
            <span className="hud-font min-w-0 truncate text-[12px] font-semibold uppercase tracking-[0.14em]" style={{ color: 'var(--hud-ink)' }}>
              {liveDeck.title}
            </span>
            <span className="hud-font shrink-0 px-1 text-[11px] tabular-nums" style={{ color: 'var(--hud-ink-dim)' }} aria-live="polite">
              {deckIndex >= 0 ? `${deckIndex + 1} / ${deckPanels.length}` : `${deckPanels.length} panel${deckPanels.length === 1 ? '' : 's'}`}
              {liveDeck.loading ? ' · gathering more…' : ''}
            </span>
            <button type="button" className="hud-iconbtn" aria-label="Previous panel" disabled={!deckPanels.length} onClick={() => flipDeck(-1)}>
              <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M10 3 5 8l5 5" /></svg>
            </button>
            <button type="button" className="hud-iconbtn" aria-label="Next panel" disabled={!deckPanels.length} onClick={() => flipDeck(1)}>
              <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m6 3 5 5-5 5" /></svg>
            </button>
            {deckIndex >= 0 && (
              <button type="button" className="hud-iconbtn" aria-label="Show all panels" onClick={() => setExpandedId(null)}>
                <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6"><rect x="2.5" y="2.5" width="4.5" height="4.5" /><rect x="9" y="2.5" width="4.5" height="4.5" /><rect x="2.5" y="9" width="4.5" height="4.5" /><rect x="9" y="9" width="4.5" height="4.5" /></svg>
              </button>
            )}
            <button type="button" className="hud-btn" style={{ minHeight: 28, padding: '0 12px' }} onClick={closeDeck}>
              Dismiss
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

// ── Bare draggable HA power-button floater ──────────────────────────────────
function HAPowerButtonFloater({
  initialX, initialY, config, onClose,
}: { initialX: number; initialY: number; config?: Record<string, unknown>; onClose: () => void }) {
  const [isOn, setIsOn]       = useState(false);
  const [loading, setLoading] = useState(true);
  const [entity, setEntity]   = useState<{ id: string } | null>(null);
  // Store credentials in state so toggle is always reliable (not dependent on cache at click time)
  const [haUrl, setHaUrl]     = useState('');
  const [haToken, setHaToken] = useState('');
  const constraintsRef = useRef<HTMLDivElement>(null);

  const nameFilter = config?.name       as string | undefined;
  const entityIds  = config?.entity_ids as string[] | undefined;
  const domain     = config?.domain     as string | undefined;
  // Label: prefer explicit label > name_filter (what the user called it) > HA friendly_name fallback
  const configLabel = (config?.label as string | undefined) ?? nameFilter;
  const [displayName, setDisplayName] = useState(configLabel ?? '…');

  useEffect(() => {
    (async () => {
      // Always ensure server settings are loaded before reading credentials —
      // the cache may be cold if the voice added this widget before the page
      // finished its own loadServerSettings() call.
      let url   = getCachedSetting('jarvis_ha_url');
      let token = getCachedSetting('jarvis_ha_token');
      if (!url || !token) {
        const s = await loadServerSettings();
        url   = s.jarvis_ha_url   ?? '';
        token = s.jarvis_ha_token ?? '';
      }
      if (!url || !token) { setLoading(false); return; }
      setHaUrl(url);
      setHaToken(token);

      try {
        const r = await fetch(`/api/home-assistant?url=${encodeURIComponent(url)}&token=${encodeURIComponent(token)}&path=/api/states`);
        const all = await r.json() as Array<{ entity_id: string; state: string; attributes: Record<string, unknown> }>;
        let found: typeof all[0] | null = null;
        if (entityIds?.length) {
          found = all.find(e => entityIds.includes(e.entity_id)) ?? null;
        } else if (nameFilter) {
          found = all.find(e =>
            (e.attributes.friendly_name as string ?? '').toLowerCase().includes(nameFilter.toLowerCase())
          ) ?? null;
          // Alias: "Light N" smart plugs may live in switch domain
          if (!found) {
            found = all.find(e =>
              e.entity_id.startsWith('switch.') &&
              (e.attributes.friendly_name as string ?? '').toLowerCase().includes(nameFilter.toLowerCase())
            ) ?? null;
          }
        } else if (domain) {
          found = all.find(e => e.entity_id.startsWith(domain + '.')) ?? null;
          if (!found && domain === 'light') {
            found = all.find(e =>
              e.entity_id.startsWith('switch.') &&
              (e.attributes.friendly_name as string ?? '').toLowerCase().includes('light')
            ) ?? null;
          }
        }
        if (found) {
          setEntity({ id: found.entity_id });
          setIsOn(['on', 'playing', 'open', 'unlocked'].includes(found.state));
          if (!configLabel) {
            setDisplayName((found.attributes.friendly_name as string) ?? found.entity_id);
          }
        }
      } catch { /* swallow — shows NOT FOUND */ }
      setLoading(false);
    })();
  }, [nameFilter, domain, entityIds]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = async () => {
    if (!entity || !haUrl || !haToken) return;
    const d    = entity.id.split('.')[0];
    const next = !isOn;
    setIsOn(next);
    const res = await fetch('/api/home-assistant', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: haUrl, token: haToken, domain: d, service: next ? 'turn_on' : 'turn_off', serviceData: { entity_id: entity.id } }),
    });
    // Roll back optimistic update if the call failed
    if (!res.ok) setIsOn(!next);
  };

  return (
    <div ref={constraintsRef} className="fixed inset-0 pointer-events-none z-20">
      <motion.div
        drag dragMomentum={false} dragConstraints={constraintsRef} dragElastic={0}
        initial={{ x: initialX, y: initialY, opacity: 0, scale: 0.8 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.7 }}
        transition={{ duration: 0.2 }}
        className="absolute pointer-events-auto group flex flex-col items-center gap-1.5"
        style={{ top: 0, left: 0, cursor: 'grab' }}
      >
        {/* Close on hover */}
        <button
          onClick={onClose}
          className="absolute -top-2 -right-2 z-10 w-4 h-4 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
          style={{ background: 'rgba(0,0,0,0.8)', border: '1px solid rgba(255,255,255,0.2)' }}
        >
          <svg viewBox="0 0 10 10" width="6" height="6" fill="none" stroke="rgba(255,255,255,0.6)" strokeWidth="1.8" strokeLinecap="round">
            <path d="M2 2l6 6M8 2l-6 6"/>
          </svg>
        </button>

        {/* Power button */}
        <button
          onClick={toggle}
          disabled={loading || !entity}
          className="relative flex items-center justify-center rounded-full transition-all duration-300 active:scale-95"
          style={{
            width: 56, height: 56,
            background: isOn ? 'rgba(34,211,238,0.12)' : 'rgba(255,255,255,0.04)',
            border: `2px solid ${isOn ? 'rgba(34,211,238,0.8)' : 'rgba(255,255,255,0.2)'}`,
            boxShadow: isOn ? '0 0 20px rgba(34,211,238,0.5), 0 0 40px rgba(34,211,238,0.2), inset 0 0 12px rgba(34,211,238,0.08)' : 'none',
          }}
        >
          {loading ? (
            <div className="w-4 h-4 rounded-full border border-white/30 border-t-white/70 animate-spin" />
          ) : (
            <svg viewBox="0 0 24 24" width="26" height="26" fill="none" strokeLinecap="round" strokeLinejoin="round">
              {/* Power arc */}
              <path
                d="M6.34 6.34a8 8 0 1 0 11.32 0"
                stroke={isOn ? '#22d3ee' : 'rgba(255,255,255,0.35)'}
                strokeWidth="2"
                style={{ filter: isOn ? 'drop-shadow(0 0 4px #22d3ee)' : 'none' }}
              />
              {/* Power stem */}
              <line
                x1="12" y1="2" x2="12" y2="12"
                stroke={isOn ? '#22d3ee' : 'rgba(255,255,255,0.35)'}
                strokeWidth="2"
                style={{ filter: isOn ? 'drop-shadow(0 0 4px #22d3ee)' : 'none' }}
              />
            </svg>
          )}
        </button>

        {/* Label */}
        <span
          className="font-mono text-[9px] tracking-widest uppercase max-w-[80px] text-center truncate transition-colors duration-300"
          style={{ color: isOn ? 'rgba(34,211,238,0.9)' : 'rgba(255,255,255,0.3)' }}
        >
          {loading ? '…' : (!entity ? 'NOT FOUND' : displayName)}
        </span>
      </motion.div>
    </div>
  );
}

// ── Bare draggable music floater (no HUDModule chrome) ─────────────────────
function MusicFloater({ initialX, initialY, onClose }: { initialX: number; initialY: number; onClose: () => void }) {
  const constraintsRef = useRef<HTMLDivElement>(null);
  return (
    <div ref={constraintsRef} className="fixed inset-0 pointer-events-none z-20">
      <motion.div
        drag
        dragMomentum={false}
        // Kept inside the window, including when it is resized smaller.
        dragConstraints={constraintsRef}
        dragElastic={0}
        initial={{ x: initialX, y: initialY, opacity: 0, scale: 0.92 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.88 }}
        transition={{ duration: 0.25 }}
        className="absolute pointer-events-auto group"
        style={{ width: 280, top: 0, left: 0, cursor: 'grab' }}
      >
        {/* Close button — only visible on hover */}
        <button
          onClick={onClose}
          className="absolute top-2 right-2 z-10 w-5 h-5 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity hover:bg-white/15"
          style={{ background: 'rgba(255,255,255,0.07)', border: '1px solid rgba(255,255,255,0.12)' }}
        >
          <svg viewBox="0 0 10 10" width="8" height="8" fill="none" stroke="rgba(255,255,255,0.5)" strokeWidth="1.5" strokeLinecap="round">
            <path d="M2 2l6 6M8 2l-6 6"/>
          </svg>
        </button>
        <MusicWidget />
      </motion.div>
    </div>
  );
}
