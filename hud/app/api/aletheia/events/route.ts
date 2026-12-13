import { NextRequest } from 'next/server';

const DEFAULT_ORIGIN = 'http://127.0.0.1:30190';

function aletheiaOrigin(): string {
  const explicit = process.env.ALETHEIA_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  const proxy = process.env.JARVIS_AI_PROXY?.trim();
  if (proxy) return proxy.replace(/\/api\/aletheia(?:\/v1)?\/?$/i, '').replace(/\/+$/, '');
  return DEFAULT_ORIGIN;
}

function authHeaders(): Record<string, string> {
  const token = process.env.ALETHEIA_AUTH_TOKEN?.trim() || process.env.JARVIS_AI_PROXY_SECRET?.trim();
  const headers: Record<string, string> = { Accept: 'text/event-stream' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const url = `${aletheiaOrigin()}/api/events`;
  try {
    const upstream = await fetch(url, {
      headers: authHeaders(),
      cache: 'no-store',
      signal: req.signal,
    });
    if (!upstream.ok || !upstream.body) {
      return new Response(JSON.stringify({ ok: false, status: upstream.status }), {
        status: upstream.status || 502,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(upstream.body, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      },
    });
  } catch (err) {
    return new Response(
      JSON.stringify({ ok: false, error: err instanceof Error ? err.message : 'SSE bridge failed' }),
      { status: 502, headers: { 'Content-Type': 'application/json' } },
    );
  }
}
