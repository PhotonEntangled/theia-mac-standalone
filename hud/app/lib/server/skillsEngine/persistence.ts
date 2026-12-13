/**
 * A60: the skills engine gives a method a fair second chance before giving up.
 * The rules live here with no imports, so they can be tested on their own.
 */

/** What the rules need to know about a past run. */
export interface PastRun {
  outcome: string;
  errorCategory?: string;
  at: string;
}

const KNOWN_BROKEN_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Failures that say nothing about whether the method works: the thing asked
 * for was not there, the person stopped it, or the system has not been given
 * a permission (the method works again the moment it is granted).
 */
const NOT_THE_METHODS_FAULT = new Set(['not_found', 'cancelled', 'permission']);

/**
 * Why a method should be left alone, or null if it should be tried. `runs` are
 * this method's runs for this app, oldest first. A method is skipped only when
 * its last two counted runs both failed; one failure is never enough.
 */
export function brokenReason(runs: readonly PastRun[], now = Date.now()): string | null {
  const counted = runs.filter(
    (r) =>
      now - Date.parse(r.at) < KNOWN_BROKEN_WINDOW_MS &&
      r.outcome !== 'unverified' &&
      !NOT_THE_METHODS_FAULT.has(r.errorCategory ?? ''),
  );
  const last = counted.slice(-2);
  if (last.length < 2 || !last.every((r) => r.outcome === 'failure')) return null;
  const sinceMs = now - Date.parse(last[1].at);
  return sinceMs < 10 * 60 * 1000 ? `failed twice, last ${Math.round(sinceMs / 60000)} min ago` : 'failed the last two times';
}

/** How long to wait before trying a failed step again. */
export const STEP_RETRY_WAIT_MS = 1_000;

/**
 * A step is tried a second time only when the failure may pass by itself: it
 * ran out of time, or the launch or command was refused. Never for a missing
 * permission, something not found, an unsupported system or a cancel. A file
 * search is not repeated here: it has its own second search, and two full
 * searches twice over would outlast the task.
 */
export function retryableStep(tool: string, category: string): boolean {
  if (tool === 'search_files' || tool === 'resolve_app' || tool === 'wait') return false;
  return category === 'timeout' || category === 'launch_failed';
}

/** Runs `attempt`, and once more after `wait` if `shouldRetry` says the failure may pass. */
export async function withOneRetry<T>(
  attempt: () => Promise<T>,
  shouldRetry: (err: unknown) => boolean,
  wait: () => Promise<void>,
): Promise<T> {
  try {
    return await attempt();
  } catch (err) {
    if (!shouldRetry(err)) throw err;
    await wait();
    return attempt();
  }
}

/** How long a window, display or volume change is given to settle before it is called a failure. */
export const STATE_SETTLE_WAIT_MS = 3_000;
/** The first looks come quickly, so a change that has already happened is reported at once. */
export const SETTLE_FIRST_POLLS_MS: readonly number[] = [300, 500];

/** The answer for a skill task whose code threw, so the task never reads as running for ever. */
export function thrownTaskResult(taskId: string, capability: string, err: unknown) {
  const why = (err instanceof Error ? err.message : String(err)).slice(0, 200);
  return {
    taskId,
    capability,
    tried: [],
    status: 'failed' as const,
    message: `The skill stopped with an error: ${why}`,
    fallback: true,
    errorCategory: 'internal' as const,
  };
}
