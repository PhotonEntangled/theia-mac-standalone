import { NextRequest, NextResponse } from 'next/server';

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

/**
 * Unified Obsidian / ALETHEIORAMA memory proxy for Desktop Jarvis.
 * - ?path=... -> reads a single vault note (/api/aletheia/vault/note)
 * - ?q=...    -> semantic + FTS5 search via altheia-qmd (/api/aletheia/memory/search)
 * - default   -> lists vault notes (/api/aletheia/vault/list)
 */
export async function GET(req: NextRequest) {
  const notePath = req.nextUrl.searchParams.get('path')?.trim();
  const query = req.nextUrl.searchParams.get('q')?.trim();
  const origin = aletheiaOrigin();

  let target = `${origin}/api/aletheia/vault/list`;
  if (notePath) {
    target = `${origin}/api/aletheia/vault/note?path=${encodeURIComponent(notePath)}`;
  } else if (query) {
    target = `${origin}/api/aletheia/memory/search?q=${encodeURIComponent(query)}`;
  }

  try {
    const res = await fetch(target, {
      headers: authHeaders(),
      cache: 'no-store',
      signal: AbortSignal.timeout(12_000),
    });
    const data = await res.json().catch(() => ({ ok: false }));
    return NextResponse.json(data, { status: res.status });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Obsidian vault unreachable' },
      { status: 502 },
    );
  }
}
