// How long the Skills Engine waits for an app to appear or go away, and what it
// says when the wait runs out. No imports, so it can be tested on its own.

/** A slow app (a browser restoring windows, a CAD tool) can take well over 8 s. */
export const APP_START_WAIT_MS = 20_000;
export const APP_CLOSE_WAIT_MS = 8_000;
/** Time for a whole launch task: two methods at APP_START_WAIT_MS each, plus the commands. */
export const LAUNCH_TASK_BUDGET_MS = 50_000;

export interface PollOptions {
  timeoutMs: number;
  intervalMs?: number;
  /** Shorter waits for the first few asks, used in order before `intervalMs`. */
  firstIntervalsMs?: readonly number[];
  /** Throws to stop the wait early (a cancelled task). */
  check?: () => void;
  sleep?: (ms: number) => Promise<unknown>;
  now?: () => number;
}

/** Asks `test` until it says yes or the time is up. Always asks at least once. */
export async function pollUntil(test: () => Promise<boolean>, opts: PollOptions): Promise<boolean> {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const until = now() + opts.timeoutMs;
  let asked = 0;
  for (;;) {
    opts.check?.();
    if (await test()) return true;
    if (now() >= until) return false;
    await sleep(opts.firstIntervalsMs?.[asked++] ?? opts.intervalMs ?? 700);
  }
}

const seconds = (ms: number) => Math.round(ms / 1000);

export function notStartedDetail(appName: string, waitedMs = APP_START_WAIT_MS): string {
  return `${appName} did not appear within ${seconds(waitedMs)} seconds.`;
}

/**
 * Arranging windows needs both apps open. One that is not is launched first
 * (A41); when that fails the message names the app, with the reason if known.
 */
export function arrangeLaunchFailedDetail(appName: string, reason = ''): string {
  const why = reason.trim();
  return `${appName} was not open and could not be started to arrange it${why ? `: ${why}` : '.'}`;
}

/**
 * The app was asked to close, the request itself went through, and it is still
 * open. That is the app waiting on the person (usually unsaved work), not a
 * method that failed. Why it stayed open is not read from the screen, so the
 * wording says "most likely".
 */
export function stillOpenDetail(appName: string, broughtForward = false): string {
  return (
    `${appName} needs you: it did not close when asked, most likely because it is asking whether to save your work.` +
    (broughtForward ? ' It is now in front so you can answer it.' : '')
  );
}

/**
 * An app that quits or starts normally does it well inside a second, so the
 * first looks come quickly (1.2 s in all) before the steady 700 ms step (A86).
 */
export const QUICK_FIRST_POLLS_MS: readonly number[] = [150, 150, 200, 300, 400];

/** The request changed nothing because the app was already in the state asked for. */
export type NoChange = 'already_open' | 'not_open';

export interface AppVerdict {
  outcome: 'success' | 'failure' | 'unverified';
  detail: string;
  needsUser?: boolean;
  noChange?: NoChange;
}

/**
 * What a close request came to. `wasNotOpen` is the quit step's own answer
 * (it found nothing to ask), `closed` is the check afterwards.
 */
export function closeVerdict(appName: string, closed: boolean, wasNotOpen: boolean): AppVerdict {
  if (closed) {
    return wasNotOpen
      ? { outcome: 'success', noChange: 'not_open', detail: `${appName} was not open, so there was nothing to close.` }
      : { outcome: 'success', detail: `${appName} is closed.` };
  }
  // The quit step found nothing to ask, yet the app is there: the request never
  // reached it, so this is a method that failed, not an app waiting on the person.
  if (wasNotOpen) return { outcome: 'failure', detail: `${appName} is open, but the close request did not reach it.` };
  return { outcome: 'unverified', needsUser: true, detail: stillOpenDetail(appName) };
}

/** What a launch came to. `wasOpen` is the look taken before anything was launched. */
export function launchVerdict(appName: string, running: boolean, wasOpen: boolean, seen: string[] = []): AppVerdict {
  if (!running) return { outcome: 'failure', detail: notStartedDetail(appName) };
  return wasOpen
    ? { outcome: 'success', noChange: 'already_open', detail: `${appName} was already open.` }
    : { outcome: 'success', detail: `${appName} is running (${seen.slice(0, 2).join(', ')}).` };
}
