/**
 * One more try for a model call that never got through.
 *
 * A request is sent again only when nothing came back from the AI service: the
 * connection failed, or Jarvis's own local proxy answered that it could not
 * reach the account server. A reply that arrived (even an error one), a request
 * that ran out of time while the service may still have been working on it, and
 * a refusal are never sent twice, so no reply is paid for twice.
 *
 * No imports, so the tests can load this file directly.
 */

/** Said to the user when the AI service cannot be reached. Spoken, so plain words. */
export const UNREACHABLE_SUMMARY =
  "I can't reach the AI service right now, so I haven't started on that. Check the internet connection, then ask me again and I'll have another go.";

/** The same, when some steps were already done. */
export const UNREACHABLE_MIDWAY =
  "I lost the connection to the AI service partway through, so I stopped. Check the internet connection, then ask me again and I'll pick it up.";

/** The wait before the one retry. Long enough for a dropped connection to come back. */
export const RETRY_WAIT_MS = 2500;

type Thrown = { status?: unknown; message?: unknown; constructor?: { name?: unknown } } | null | undefined;

const className = (err: unknown) => {
  const name = (err as Thrown)?.constructor?.name;
  return typeof name === 'string' ? name : '';
};
const messageOf = (err: unknown) => (err instanceof Error ? err.message : typeof (err as Thrown)?.message === 'string' ? String((err as Thrown)!.message) : '');

/** The request gave up waiting. The service may have received it, so it is not sent again. */
export function timedOutWaiting(err: unknown): boolean {
  return className(err) === 'APIConnectionTimeoutError' || /request timed out/i.test(messageOf(err));
}

/**
 * True when the request failed without any reply from the AI service:
 * a connection error, or the 502 Jarvis's local proxy gives when it cannot
 * reach the account server.
 */
export function nothingReceived(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  if (className(err) === 'APIUserAbortError' || timedOutWaiting(err)) return false;
  const status = (err as Thrown)?.status;
  if (status === 502) return /could not reach the ai service/i.test(messageOf(err));
  if (status !== undefined && status !== null) return false;
  if (className(err) === 'APIConnectionError') return true;
  // Plain network failures from fetch, in case one arrives unwrapped.
  const code = (err as { code?: unknown; cause?: { code?: unknown } }).code ?? (err as { cause?: { code?: unknown } }).cause?.code;
  return /^(ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|EPIPE|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT)$/.test(String(code ?? '')) ||
    /^(connection error\.?|fetch failed)$/i.test(messageOf(err).trim());
}

/** True when the failure should be told to the user as "the AI service is unreachable". */
export function serviceUnreachable(err: unknown): boolean {
  return nothingReceived(err) || timedOutWaiting(err);
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

/**
 * Runs `send`. If it fails with nothing received, waits and runs it once more.
 * Any other failure, a second failure, or a stop during the wait is thrown as it is.
 */
export async function sendWithOneRetry<T>(
  send: () => Promise<T>,
  options: { signal?: AbortSignal; waitMs?: number; onRetry?: (err: unknown) => void } = {},
): Promise<T> {
  try {
    return await send();
  } catch (err) {
    if (options.signal?.aborted || !nothingReceived(err)) throw err;
    options.onRetry?.(err);
    await pause(options.waitMs ?? RETRY_WAIT_MS, options.signal);
    if (options.signal?.aborted) throw err;
    return send();
  }
}
