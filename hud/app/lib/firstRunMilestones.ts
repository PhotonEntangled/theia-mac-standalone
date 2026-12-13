/**
 * A95: where a new user gets to in the first run, as feature events.
 *
 * Names only, every one written in this file: no account, no app name, no
 * location, nothing typed or said. A replay from Settings records nothing.
 *
 *   firstrun.started              the first run came up on a fresh install
 *   firstrun.reached.<step>       a screen was shown
 *   firstrun.finished.<step>      the user went on from it
 *   firstrun.skipped.<step>       the user passed it by (Skip tour, no sign-in, no app connected)
 *   firstrun.completed            the hand-off into the live interface
 *   firstrun.install              an app connection ended; ok true or false
 *   firstrun.first-call           the first voice call after a first run
 *
 * Each step milestone is recorded once per first run, so going Back and
 * forward again does not count a screen twice. `firstrun.install` is recorded
 * once per app connection that ends.
 */

import { FIRST_CALL_KEY, trackMilestone } from './telemetry';

export const FIRST_RUN_STEPS = ['boot', 'tour-voice', 'tour-hud', 'tour-nav', 'tour-action', 'account', 'suite', 'online'] as const;
export type FirstRunStep = (typeof FIRST_RUN_STEPS)[number];

let active = false;
let seen = new Set<string>();

function once(name: string) {
  if (!active || seen.has(name)) return;
  seen.add(name);
  trackMilestone(name);
}

function isStep(step: string): step is FirstRunStep {
  return (FIRST_RUN_STEPS as readonly string[]).includes(step);
}

/** The first-run screens came up. `replay` is the Settings button: nothing is recorded for it. */
export function firstRunStarted(replay: boolean) {
  if (replay || active) return;
  active = true;
  seen = new Set();
  try {
    localStorage.setItem(FIRST_CALL_KEY, 'pending');
  } catch {
    // No storage: the first call is then not recorded.
  }
  once('firstrun.started');
  once('firstrun.reached.boot');
}

export function firstRunStepReached(step: string) {
  if (isStep(step)) once(`firstrun.reached.${step}`);
}

export function firstRunStepLeft(step: string, how: 'finished' | 'skipped') {
  if (isStep(step) && (how === 'finished' || how === 'skipped')) once(`firstrun.${how}.${step}`);
}

/** The user left the last screen for the live interface. Ends the recording. */
export function firstRunCompleted() {
  once('firstrun.finished.online');
  once('firstrun.completed');
  active = false;
}

/** An app connection in the first run ended: it came online, or could not start. */
export function firstRunInstall(ok: boolean) {
  if (active) trackMilestone('firstrun.install', ok === true);
}

// `firstrun.first-call` is recorded in telemetry.ts, where a call is known to be up.
