import { NextResponse } from 'next/server';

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

export async function GET() {
  try {
    const res = await fetch(`${aletheiaOrigin()}/api/aletheia/meta-factory/library`, {
      headers: authHeaders(),
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      return NextResponse.json({
        ok: false,
        offline: true,
        count: 0,
        entries: [],
        templates: [],
        error: `Spine returned HTTP ${res.status}`,
      });
    }
    const data = await res.json();
    return NextResponse.json(data);
  } catch (err) {
    return NextResponse.json({
      ok: false,
      offline: true,
      count: 0,
      entries: [],
      templates: [],
      error: err instanceof Error ? err.message : 'THEIA server offline',
    });
  }
}
