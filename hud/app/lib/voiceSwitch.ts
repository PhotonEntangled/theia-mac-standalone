/**
 * When to leave the Jarvis voice (the local helper) for the backup voice in
 * the middle of a call (A71). Decisions only: nothing here talks to the
 * helper, the microphone or the network, so it can be tested on its own.
 */

/** `/speak` requests refused or unanswered in a row before the helper is taken to have stopped. */
export const SPEAK_FAILURES_MEAN_STOPPED = 2;
/** The same for `/mic`. Higher: one lost request is a dropped fraction of a second and nothing more. */
export const MIC_FAILURES_MEAN_STOPPED = 6;
/** Restarts of the Jarvis voice in a row before the call goes to the backup voice instead. */
export const MAX_HELPER_RESTARTS = 3;
/** The wait before each of those restarts. */
export const HELPER_RESTART_WAITS_MS = [600, 2_000, 5_000] as const;
/** A call that lasted this long was a working one; the count starts again after it. */
export const HEALTHY_CALL_MS = 60_000;
/** How long a restart waits for the helper to be ready before the backup voice takes the call. */
export const RESTART_READY_WAIT_MS = 15_000;

export type HelperPath = '/mic' | '/speak';

/**
 * Counts requests to the helper that failed in a row, per kind. `note` answers
 * with a reason the first time a count reaches its limit, and null otherwise,
 * so the caller ends the session once.
 */
export class HelperHealth {
  private failed: Record<HelperPath, number> = { '/mic': 0, '/speak': 0 };
  private reported = false;

  note(path: HelperPath, ok: boolean, status = 0): string | null {
    if (ok) {
      this.failed[path] = 0;
      return null;
    }
    this.failed[path] += 1;
    const limit = path === '/speak' ? SPEAK_FAILURES_MEAN_STOPPED : MIC_FAILURES_MEAN_STOPPED;
    if (this.reported || this.failed[path] < limit) return null;
    this.reported = true;
    const what = path === '/speak' ? 'speaking' : 'listening';
    const how = status > 0 ? `answered ${status}` : 'did not answer';
    return `The local voice helper stopped ${what} (${how} ${this.failed[path]} times in a row).`;
  }
}

export type RestartDecision =
  | { action: 'restart'; restarts: number; delayMs: number }
  | { action: 'backup'; restarts: number };

/**
 * What to do when the Jarvis voice ends mid-call. `restarts` is how many
 * restarts in a row came before this one; `livedMs` is how long the call that
 * just ended was connected. Keep the returned `restarts` for the next time.
 */
export function afterHelperEnded(restarts: number, livedMs: number): RestartDecision {
  const before = livedMs >= HEALTHY_CALL_MS ? 0 : Math.max(0, restarts);
  if (before >= MAX_HELPER_RESTARTS) return { action: 'backup', restarts: before };
  return { action: 'restart', restarts: before + 1, delayMs: HELPER_RESTART_WAITS_MS[before] };
}

/** Thrown when a call cannot start because the helper refused or did not answer. */
export class LocalVoiceHelperError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LocalVoiceHelperError';
  }
}

/**
 * Why a Jarvis-voice call failed to start: the helper (the backup voice may
 * well work) or anything else, the microphone included (the backup voice would
 * fail the same way, so the error is shown instead).
 */
export function startFailedOnHelper(error: unknown): boolean {
  return error instanceof LocalVoiceHelperError
    || (typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'LocalVoiceHelperError');
}

/** The Trace line for a helper that fell back to its plain loudness gate, or null when the detector is the proper one. */
export function detectorNotice(status: { detector?: unknown }): string | null {
  return status.detector === 'loudness'
    ? 'The voice detector could not load; the Jarvis voice is listening by loudness alone, so it may cut in or miss quiet speech'
    : null;
}
