/**
 * The rules for recovering when the coding engine is slow or dies while it is
 * being started. Kept free of imports so they can be tested by themselves.
 *
 * None of this sends anything to the model: it covers looking for the engine
 * and opening a conversation, both of which are free to do twice.
 */

export interface BriefRun {
  code: number | null;
  out: string;
  timedOut: boolean;
}

/** How long a first look at an engine may take, and how long the one second look may. */
export const PROBE_MS = 8_000;
export const SLOW_PROBE_MS = 25_000;

/** How long an answer that might be wrong only because the computer was busy is kept. */
export const UNSURE_CACHE_MS = 30_000;
export const SURE_CACHE_MS = 10 * 60_000;

export type ProbeVerdict =
  | { kind: 'ok' }
  /** It answered, and the answer shows it cannot do the job. */
  | { kind: 'unusable' }
  /** It runs, but hangs on the one command Jarvis needs: an old copy does exactly this. */
  | { kind: 'too_old' }
  /** Nothing came back at all, not even its version: the computer may just be slow right now. */
  | { kind: 'slow' };

/**
 * Reads the two short runs made against a candidate engine (`--version` and
 * `app-server --help`, started together).
 */
export function probeVerdict(version: BriefRun, help: BriefRun): ProbeVerdict {
  if (help.timedOut) return version.timedOut ? { kind: 'slow' } : { kind: 'too_old' };
  if (help.code !== 0 || !/app-server/i.test(help.out)) return { kind: 'unusable' };
  return { kind: 'ok' };
}

/**
 * How long a finished search may be reused. One that found an engine, or that
 * turned every copy down for a definite reason, is good for ten minutes. One
 * that gave up on a copy only because it was slow is kept just long enough that
 * a burst of callers does not start a search each.
 */
export function cacheMsFor(search: { engine: unknown; rejected: { unsure?: boolean }[] }): number {
  if (search.engine) return SURE_CACHE_MS;
  return search.rejected.some((r) => r.unsure) ? UNSURE_CACHE_MS : SURE_CACHE_MS;
}

/**
 * Whether starting the engine and opening the conversation is worth one more
 * go. Yes when the engine died or never answered; no when it answered with a
 * refusal (it would refuse again) or when Jarvis itself decided to stop.
 */
export function worthAnotherStart(err: unknown, stopped: boolean): boolean {
  if (stopped) return false;
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; status?: unknown };
  // The engine's own refusals carry a JSON-RPC code; Jarvis's own errors carry an HTTP status.
  if (typeof e.code === 'number' || typeof e.status === 'number') return false;
  return err instanceof Error;
}

/** One line for the session's feed when git could not be asked what changed. */
export function gitFailureNote(message: string): string {
  const first = message.split('\n').map((l) => l.trim()).filter(Boolean).pop() ?? '';
  if (/ENOENT/.test(message)) return 'Git is not installed on this computer, so the changes cannot be shown line by line.';
  if (/not a git repository/i.test(message)) return 'This folder is not a git repository, so the changes cannot be shown line by line.';
  if (/ETIMEDOUT|SIGTERM|timed out/i.test(message)) return 'Git took too long to answer, so the changes could not be read. Open the file again to retry.';
  return `Git could not read the changes${first ? `: ${first.slice(0, 200)}` : '.'}`;
}
