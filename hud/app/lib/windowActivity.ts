// Whether the window can be seen, and how often a drawing loop should draw (A77).
//
// One answer for every loop in the page. In the desktop app the answer comes
// from the main process (window shown / hidden / minimised), because the
// windows run with background throttling off and `document.hidden` does not
// reliably change there. `document.hidden` is still honoured, and is the only
// source in a plain browser.

type Listener = (shown: boolean) => void;

interface VisibilityBridge {
  onWindowVisibility?: (callback: (visible: boolean) => void) => unknown;
  getWindowVisibility?: () => Promise<boolean>;
}

let fromMain = true;
let wired = false;
let last = true;
const listeners = new Set<Listener>();

function documentShown(): boolean {
  return typeof document === 'undefined' || !document.hidden;
}

function publish(): void {
  const now = fromMain && documentShown();
  if (now === last) return;
  last = now;
  for (const fn of [...listeners]) fn(now);
}

/** What the main process last said. Exported for the bridge and for tests. */
export function setWindowShownFromMain(visible: boolean): void {
  fromMain = !!visible;
  publish();
}

function wire(): void {
  if (wired || typeof window === 'undefined') return;
  wired = true;
  last = fromMain && documentShown();
  document.addEventListener('visibilitychange', publish);
  const bridge = (window as unknown as { electron?: VisibilityBridge }).electron;
  bridge?.onWindowVisibility?.(setWindowShownFromMain);
  void bridge?.getWindowVisibility?.().then(setWindowShownFromMain).catch(() => {});
}

/** True while the window is on screen. Use this in place of `document.hidden`. */
export function windowShown(): boolean {
  wire();
  return fromMain && documentShown();
}

/** Called whenever the window goes out of sight or comes back. Returns the unsubscribe. */
export function onWindowShown(fn: Listener): () => void {
  wire();
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** While nothing is happening a loop draws this often: about 20 frames a second. */
export const CALM_FRAME_MS = 48;

/** Should a loop draw on this frame? Always when busy; every CALM_FRAME_MS when calm. */
export function frameDue(calm: boolean, now: number, lastDrawn: number): boolean {
  return !calm || now - lastDrawn >= CALM_FRAME_MS;
}

export interface LoopEnv {
  request: (cb: (now: number) => void) => number;
  cancel: (id: number) => void;
  shown: () => boolean;
  onShown: (fn: Listener) => () => void;
}

const browserEnv: LoopEnv = {
  request: (cb) => requestAnimationFrame(cb),
  cancel: (id) => cancelAnimationFrame(id),
  shown: windowShown,
  onShown: onWindowShown,
};

/**
 * Run `draw` once per display frame while busy, about 20 times a second while
 * `calm()` is true, and not at all while the window is out of sight: no frame
 * is even requested then, and the loop restarts when the window comes back.
 * Returns the function that stops it for good.
 */
export function pacedLoop(draw: (now: number) => void, calm: () => boolean, env: LoopEnv = browserEnv): () => void {
  let raf = 0;
  let running = false;
  let lastDrawn = -Infinity;
  const frame = (now: number) => {
    if (!env.shown()) { running = false; return; }
    if (frameDue(calm(), now, lastDrawn)) { lastDrawn = now; draw(now); }
    raf = env.request(frame);
  };
  const start = () => {
    if (running || !env.shown()) return;
    running = true;
    raf = env.request(frame);
  };
  const off = env.onShown((shown) => { if (shown) start(); });
  start();
  return () => { off(); if (running) env.cancel(raf); running = false; };
}
