/**
 * Small, pure rules for how a run of the user's own Claude CLI ends and when a
 * lookup result may be remembered. No imports on purpose: this file is tested
 * on its own.
 */

/** Errors that mean the program never started (so a second launch is safe). */
const NEVER_STARTED = new Set(['ENOENT', 'EACCES', 'EPERM', 'ENOTDIR', 'EISDIR', 'ENOEXEC']);

/** True when a spawn error means the process was never created, e.g. a stale or unusable path. */
export function isSpawnFailure(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; syscall?: unknown };
  if (typeof e.code === 'string' && NEVER_STARTED.has(e.code)) return true;
  return typeof e.syscall === 'string' && e.syscall.startsWith('spawn') && typeof e.code === 'string';
}

export const TIME_LIMIT_MINUTES = 30;

export interface ExitReason {
  /** `completed` only says the exit itself was clean; the stream of results decides the rest. */
  status: 'completed' | 'failed' | 'stopped';
  message?: string;
}

const CONTINUE = 'Say continue to pick it up.';

/**
 * Why a run ended, in words the user can hear. Never resumes anything: when a
 * session is known the message just tells the user they can say continue.
 */
export function exitReason(
  code: number | null | undefined,
  signal: string | null | undefined,
  timedOut = false,
  detail = '',
  canContinue = false,
): ExitReason {
  const more = canContinue ? ` ${CONTINUE}` : '';
  if (timedOut) {
    return { status: 'stopped', message: `Stopped at the ${TIME_LIMIT_MINUTES} minute limit.${more}` };
  }
  if (signal) {
    return { status: 'failed', message: `Claude stopped unexpectedly (${signal}).${detail ? ` ${detail}` : ''}${more}` };
  }
  if (code) {
    return { status: 'failed', message: `Claude Code exited with code ${code}.${detail ? ` ${detail}` : ''}${more}` };
  }
  return { status: 'completed' };
}

/**
 * Only a definite "not present" may be remembered. A lookup that timed out or
 * errored says nothing about whether Claude is installed.
 */
export function shouldCacheAsMissing(result: { installed: boolean; uncertain?: boolean }): boolean {
  return !result.installed && !result.uncertain;
}
