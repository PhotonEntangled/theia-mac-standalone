'use client';

import { useCallback, useEffect, useState } from 'react';
import type { PrinterView } from './types';

/** What the window needs to show and find printers. Server code lives beside this in the same folder. */

export const BRAND_NAMES: Record<PrinterView['brand'], string> = {
  bambu: 'Bambu Lab',
  creality: 'Creality',
  elegoo: 'Elegoo',
  klipper: 'Klipper',
  camera: 'Camera',
};

export function stateLabel(p: Pick<PrinterView, 'state' | 'stateLabel'>): string {
  if (p.stateLabel) return p.stateLabel;
  return { printing: 'Printing', paused: 'Paused', finished: 'Finished', failed: 'Failed', idle: 'Idle', busy: 'Busy', offline: 'Offline' }[p.state];
}

/** r,g,b for a state, to tint a card or a status dot. */
export function stateRgb(state: PrinterView['state']): string {
  return { printing: '74,222,128', paused: '250,204,21', failed: '248,113,113', finished: '34,211,238', idle: '148,163,184', busy: '167,139,250', offline: '100,116,139' }[state];
}

export function formatRemaining(seconds?: number): string {
  if (!seconds || seconds < 0) return '';
  const h = Math.floor(seconds / 3600);
  const m = Math.max(1, Math.round((seconds % 3600) / 60));
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '');

/**
 * The printer someone means by a spoken or typed name: "the H2D", "creality",
 * "centauri". Null when nothing fits, or when several fit equally well.
 */
export function matchPrinter(printers: PrinterView[], query: string | undefined | null): PrinterView | null {
  const want = squash((query ?? '').replace(/\b(the|my|printer|3d|camera|cam)\b/gi, ' '));
  if (!want) return printers.length === 1 ? printers[0] : null;
  const score = (p: PrinterView) => {
    const name = squash(p.name);
    const model = squash(p.model ?? '');
    const brand = squash(BRAND_NAMES[p.brand]);
    if (name === want || model === want) return 5;
    if (name.includes(want) || model.includes(want)) return 4;
    if (want.includes(name) && name.length >= 2) return 3;
    if (want.includes(model) && model.length >= 2) return 3;
    if (brand.includes(want) || want.includes(brand)) return 2;
    return 0;
  };
  const ranked = printers.map((p) => ({ p, s: score(p) })).filter((r) => r.s > 0).sort((a, b) => b.s - a.s);
  if (!ranked.length) return null;
  if (ranked.length > 1 && ranked[0].s === ranked[1].s && ranked[0].s <= 2) return null;
  return ranked[0].p;
}

export async function fetchPrinters(): Promise<PrinterView[]> {
  const res = await fetch('/api/printers', { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return ((await res.json()) as { printers?: PrinterView[] }).printers ?? [];
}

export async function sendPrinterCommand(id: string, command: 'pause' | 'resume' | 'stop'): Promise<string | null> {
  const res = await fetch('/api/printers/command', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, command }),
  });
  if (res.ok) return null;
  return ((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'The printer did not take the command.';
}

/**
 * Keeps the printer connections open while the app is, so the first thing
 * asked of a printer gets a current answer instead of "still connecting".
 * Does nothing for someone with no printers beyond one small request a minute.
 */
let warming = false;
export function keepPrintersWarm(): void {
  if (warming || typeof window === 'undefined') return;
  warming = true;
  const ping = () => { void fetchPrinters().catch(() => {}); };
  setTimeout(ping, 4000);
  setInterval(ping, 60_000);
}

// One poll for the whole window. Every widget and page that shows printers
// reads the same list, so five camera widgets cost one request, not five.
type PrinterSub = { everyMs: number; onChange: () => void };
const printerSubs = new Set<PrinterSub>();
let sharedPrinters: PrinterView[] = [];
let sharedLoaded = false;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let pollEveryMs = 0;
let pollInFlight: Promise<void> | null = null;

function pollPrinters(): Promise<void> {
  if (pollInFlight) return pollInFlight;
  pollInFlight = fetchPrinters()
    .then((list) => { sharedPrinters = list; })
    .catch(() => { /* keep the last list */ })
    .finally(() => {
      sharedLoaded = true;
      pollInFlight = null;
      for (const sub of printerSubs) sub.onChange();
    });
  return pollInFlight;
}

/** Runs the shared timer at the fastest rate any subscriber asked for, or not at all. */
function retimePrinterPoll() {
  let want = 0;
  for (const sub of printerSubs) want = want ? Math.min(want, sub.everyMs) : sub.everyMs;
  if (want === pollEveryMs) return;
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = want ? setInterval(() => void pollPrinters(), want) : null;
  pollEveryMs = want;
}

/** Every printer, refreshed on a shared timer. `loaded` is false until the first answer. */
export function usePrinters(everyMs = 4000): { printers: PrinterView[]; loaded: boolean; refresh: () => void } {
  const [, bump] = useState(0);
  // After a command the list in flight may predate it, so ask again once it lands.
  const refresh = useCallback(() => {
    void (pollInFlight ?? Promise.resolve()).then(() => pollPrinters());
  }, []);
  useEffect(() => {
    const sub: PrinterSub = { everyMs, onChange: () => bump((n) => n + 1) };
    const first = printerSubs.size === 0;
    printerSubs.add(sub);
    retimePrinterPoll();
    // The first subscriber fetches at once; later ones start from the shared list.
    if (first || !sharedLoaded) void pollPrinters();
    return () => {
      printerSubs.delete(sub);
      retimePrinterPoll();
    };
  }, [everyMs]);
  return { printers: sharedPrinters, loaded: sharedLoaded, refresh };
}
