// Type-only: this file must load outside Next (the tests run it in plain Node).
import type { NextRequest } from 'next/server';

const LOOPBACK = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;

/**
 * Set by the LAN HTTPS proxy (electron/main.ts, electron-scripts/https-proxy.js)
 * on every request it forwards. The proxy rewrites Host to 127.0.0.1, so
 * without this mark a phone on the network would look like the desktop app.
 * The proxy overwrites whatever the caller sent, so it cannot be removed from
 * outside; sending it yourself only gets you refused.
 */
export const LAN_MARK_HEADER = 'x-jarvis-lan';

export const LOCAL_ONLY_MESSAGE = 'This can only be done from the Jarvis app on this computer.';

type HeaderSource = { headers: { get(name: string): string | null } };

/**
 * True only for the desktop app on this machine: not a device on the LAN
 * (those arrive through the proxy and carry the LAN mark, or carry a
 * non-loopback Host), and not a web page in the user's browser posting to
 * localhost (it carries a foreign Origin, and a JSON body forces a CORS
 * preflight this server never approves).
 */
export function isLocalCaller(req: HeaderSource, needsJson = false): boolean {
  if (req.headers.get(LAN_MARK_HEADER) !== null) return false;
  const host = req.headers.get('host') ?? '';
  if (!LOOPBACK.test(host)) return false;
  const origin = req.headers.get('origin');
  if (origin) {
    try {
      if (!LOOPBACK.test(new URL(origin).host)) return false;
    } catch {
      return false;
    }
  }
  if (needsJson && !(req.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) return false;
  return true;
}

/**
 * Routes that run commands, read the user's files or control this computer
 * call this first and return the response if there is one.
 * Pass `needsJson` for handlers that read a JSON body.
 */
export function refuseNonLocal(req: NextRequest, needsJson = false): Response | null {
  if (isLocalCaller(req, needsJson)) return null;
  return Response.json({ error: LOCAL_ONLY_MESSAGE }, { status: 403 });
}
