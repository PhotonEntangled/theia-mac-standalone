/**
 * Retries calls to Jarvis's own local service when the connection itself
 * fails.
 *
 * Every tool reaches its data through the local server (`/api/...`). When
 * that server is briefly unreachable (it is restarting, recompiling, or the
 * machine just woke) the browser rejects the request within milliseconds
 * with "TypeError: Failed to fetch". Tools used to hand that straight to the
 * voice model, which told the user it could not do the thing. A few seconds
 * of patience fixes nearly all of these, so the wait happens here, once, for
 * every tool.
 *
 * Only requests that are safe to repeat are retried: any GET, and POSTs to
 * routes that only look things up (or, for agent tasks, refuse a duplicate).
 * A command, a message or a device action is never sent twice.
 */

import { traceVoice } from './trace';

/** POST routes that read rather than act, so a repeat does no harm. */
const SAFE_POST = [
  '/api/present',
  '/api/web-search',
  '/api/datasheet-search',
  '/api/widget-data',
  '/api/geocode',
  '/api/integrations/skills',
  // Starting the same task twice is refused by the engine itself.
  '/api/agent/tasks',
];

const DELAYS_MS = [400, 1200, 2500, 4000];

let installed = false;
let lastOutageNote = 0;

function localApiPath(input: RequestInfo | URL): string | null {
  if (typeof input !== 'string' && !(input instanceof URL)) return null; // a Request body cannot be re-sent
  try {
    const url = new URL(String(input), window.location.origin);
    return url.origin === window.location.origin && url.pathname.startsWith('/api/') ? url.pathname : null;
  } catch {
    return null;
  }
}

function retryable(path: string, init?: RequestInit): boolean {
  const method = (init?.method ?? 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD') return true;
  if (method !== 'POST') return false;
  if (init?.body != null && typeof init.body !== 'string') return false;
  return SAFE_POST.some((route) => path === route || path.startsWith(`${route}/`)) && !/\/approval$/.test(path);
}

export function installResilientFetch(): void {
  if (typeof window === 'undefined' || installed) return;
  installed = true;
  const original = window.fetch.bind(window);

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const path = localApiPath(input);
    if (!path || !retryable(path, init)) return original(input, init);

    let lastError: unknown;
    for (let attempt = 0; attempt <= DELAYS_MS.length; attempt++) {
      try {
        const res = await original(input, init);
        if (attempt > 0) traceVoice(`Local service answered again after ${attempt} ${attempt === 1 ? 'retry' : 'retries'} (${path})`, 'ok');
        return res;
      } catch (err) {
        lastError = err;
        // An abort (a timeout, or the caller giving up) is a decision, not an outage.
        const aborted = init?.signal?.aborted || (err instanceof DOMException && (err.name === 'AbortError' || err.name === 'TimeoutError'));
        if (aborted || !(err instanceof TypeError) || attempt === DELAYS_MS.length) break;
        if (Date.now() - lastOutageNote > 10_000) {
          lastOutageNote = Date.now();
          traceVoice(`Jarvis's local service is not answering (${path}); retrying`, 'warn', String(err));
        }
        await new Promise((resolve) => setTimeout(resolve, DELAYS_MS[attempt]));
      }
    }
    throw lastError;
  };
}

/** True when an error message means the local service could not be reached at all. */
export function isLocalOutage(message: unknown): boolean {
  return typeof message === 'string' && /failed to fetch|networkerror|load failed|local service/i.test(message);
}
