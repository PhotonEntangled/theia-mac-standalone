/**
 * The arrival sequence in the running app (A108): the real sounds, recorded
 * clips and `jarvis:hud` open events behind the rules in `arrival.ts`.
 *
 * Engage calls `requestArrivalSequence()`. The HUD, when it mounts, asks
 * `arrivalSequenceDue()` and, if so, starts empty and calls
 * `startArrivalSequence()`. Panels are opened by the same event a voice
 * request uses, so they are placed by the HUD's own rules (on screen, clear
 * of the core, not on top of each other).
 */

import {
  ARRIVAL_CHECK_MS, ARRIVAL_TEXT, arrivalPending, checkLive, markArrivalShown, requestArrival, runArrival,
  type ArrivalLine,
} from './arrival';
import { holdForIntroSpeech } from './introGate';
import { sfx } from './sfx';
import { playTourLine, stopTourLine } from './tourVoice';

/** Fired as each line starts (`{ text }`) and when the sequence is over (`{ text: null }`). */
export const ARRIVAL_CAPTION_EVENT = 'jarvis:arrival-caption';
export interface ArrivalCaptionDetail {
  text: string | null;
}

/** The symbols the markets widget asks for when it opens with no configuration (StocksWidget.tsx). */
const MARKET_SYMBOLS = 'AAPL,TSLA,NVDA,MSFT,SPY';

/** True from the start of the sequence until the page is closed: React may mount the HUD twice in development. */
let started = false;

export function requestArrivalSequence(): void {
  if (typeof window === 'undefined') return;
  requestArrival(window.localStorage);
}

/** Whether the HUD should start empty and let the sequence fill it. */
export function arrivalSequenceDue(): boolean {
  if (typeof window === 'undefined') return false;
  return started || arrivalPending(window.localStorage);
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(ARRIVAL_CHECK_MS) });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.json();
}

function caption(text: string | null): void {
  window.dispatchEvent(new CustomEvent<ArrivalCaptionDetail>(ARRIVAL_CAPTION_EVENT, { detail: { text } }));
}

export function startArrivalSequence(): void {
  if (typeof window === 'undefined' || started) return;
  started = true;

  let skip: () => void = () => undefined;
  const skipped = new Promise<void>((resolve) => { skip = resolve; });
  // Capture phase, so a click on a panel that stops the event still counts. The click itself goes on to do what it does.
  const listen: AddEventListenerOptions = { capture: true, passive: true };
  window.addEventListener('pointerdown', skip, listen);
  window.addEventListener('keydown', skip, listen);

  let location = '';
  try { location = window.localStorage.getItem('jarvis_weather_location') ?? ''; } catch { /* no place: weather is left out */ }

  const run = runArrival({
    open: (widget) => window.dispatchEvent(new CustomEvent('jarvis:hud', { detail: { command: 'open', widget } })),
    // The same tick the boot intro gives each panel, climbing a little with each one.
    sound: (position) => sfx('tick', 0.5, 1 + Math.min(0.3, position * 0.06)),
    say: (line: ArrivalLine) => {
      caption(ARRIVAL_TEXT[line]);
      return playTourLine(line);
    },
    hush: stopTourLine,
    check: () => checkLive(getJson, location, MARKET_SYMBOLS),
    wait: (ms) => new Promise<void>((resolve) => { window.setTimeout(resolve, ms); }),
    skipped,
    instant: !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
  })
    .then(() => undefined, () => undefined)
    .finally(() => {
      window.removeEventListener('pointerdown', skip, listen);
      window.removeEventListener('keydown', skip, listen);
      caption(null);
      markArrivalShown(window.localStorage);
    });

  // The live Jarvis says nothing until the whole sequence is over, not only while a clip is playing.
  holdForIntroSpeech(run);
}
