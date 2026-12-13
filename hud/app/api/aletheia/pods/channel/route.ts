import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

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
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

export async function GET(req: NextRequest) {
  const podId = req.nextUrl.searchParams.get('podId')?.trim();
  if (!podId) {
    return NextResponse.json({ ok: false, error: 'podId is required', packets: [] }, { status: 400 });
  }
  const origin = aletheiaOrigin();
  try {
    const res = await fetch(`${origin}/api/aletheia/pods/${encodeURIComponent(podId)}/channel`, {
      headers: authHeaders(),
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    const data = await res.json().catch(() => ({ ok: false, packets: [] }));
    return NextResponse.json(data, { status: res.status });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Channel endpoint unreachable', packets: [] },
      { status: 502 },
    );
  }
}
