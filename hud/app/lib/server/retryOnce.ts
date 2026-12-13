/**
 * One more try for a web request that failed in a way that often clears on
 * its own (G10, G11): a timeout, a dropped connection, or a "busy, come back"
 * status. Anything the server decided on purpose (other 4xx, a block page, a
 * true empty answer, an address this app refuses) is not tried again.
 *
 * No imports and an injectable wait, so it can be tested without a network.
 */

export const RETRY_WAIT_MS = 1000;

/** Statuses worth a second try when reading one page: busy or a gateway fault. */
export function isRetryableFetchStatus(status: number): boolean {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

/** Statuses worth a second try for a search source: rate limit or any server fault. */
export function isRetryableSearchStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

const NETWORK_CODES = /^(?:ECONNRESET|ECONNREFUSED|ECONNABORTED|ETIMEDOUT|EPIPE|EAI_AGAIN|ENETUNREACH|ENETDOWN|EHOSTUNREACH|UND_ERR_[A-Z_]+)$/;
const NETWORK_WORDS = /fetch failed|network error|socket hang up|timed? ?out|terminated|other side closed/i;

/**
 * True for a timeout or a network fault, as fetch reports them: a TypeError
 * "fetch failed" (with the system code on `cause`), or an AbortError /
 * TimeoutError from the request's own time limit. A plain Error with some
 * other message (a refused address, too many redirects, bad JSON) is false.
 */
export function isNetworkError(err: unknown): boolean {
  for (let e: unknown = err, depth = 0; e && typeof e === 'object' && depth < 4; depth++) {
    const { name, code, message, cause } = e as { name?: unknown; code?: unknown; message?: unknown; cause?: unknown };
    if (name === 'TimeoutError' || name === 'AbortError') return true;
    if (typeof code === 'string' && NETWORK_CODES.test(code)) return true;
    if (name === 'TypeError' && typeof message === 'string' && NETWORK_WORDS.test(message)) return true;
    e = cause;
  }
  return false;
}

/** The status in an error thrown as "HTTP 503", or null. */
export function statusFromError(err: unknown): number | null {
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const m = message.match(/^HTTP (\d{3})\b/);
  return m ? Number(m[1]) : null;
}

export type Attempt<T> = { ok: true; value: T } | { ok: false; error: unknown };

export interface RetryOnceOptions<T> {
  /** Says whether the first attempt, as it ended, deserves one more. */
  shouldRetry: (first: Attempt<T>) => boolean;
  waitMs?: number;
  /** Replaced in tests. Must settle early (either way) when the signal aborts. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** The caller's stop signal. Once it has fired there is no second attempt. */
  signal?: AbortSignal;
  /** Told the first attempt's ending just before the second one starts. */
  onRetry?: (first: Attempt<T>) => void;
}

export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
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
 * Runs `run` and, when `shouldRetry` says so, waits and runs it one more time.
 * The second attempt's ending is final, whatever it is. If the caller's signal
 * fires before or during the wait, the first attempt's ending stands.
 */
export async function retryOnce<T>(run: (attempt: 1 | 2) => Promise<T>, options: RetryOnceOptions<T>): Promise<T> {
  const { shouldRetry, waitMs = RETRY_WAIT_MS, sleep = abortableSleep, signal, onRetry } = options;
  let first: Attempt<T>;
  try {
    first = { ok: true, value: await run(1) };
  } catch (error) {
    first = { ok: false, error };
  }
  const settle = () => {
    if (first.ok) return first.value;
    throw first.error;
  };
  if (signal?.aborted || !shouldRetry(first)) return settle();
  try {
    await sleep(waitMs, signal);
  } catch {
    return settle();
  }
  if (signal?.aborted) return settle();
  onRetry?.(first);
  return run(2);
}
