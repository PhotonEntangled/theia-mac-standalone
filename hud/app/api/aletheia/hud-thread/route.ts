import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DEFAULT_SPINE_ORIGIN = 'http://127.0.0.1:30190';
const HUD_THREAD_ID = 'live';
const HUD_SOURCE = 'hud';
const HUD_TITLE = 'Desktop HUD - Live';
const HUD_SESSION_KEY = `agent:main:thread:desktop-${HUD_SOURCE}-${HUD_THREAD_ID}`;
const MAX_MESSAGES = 200;

interface SpineMessage {
  id?: string;
  role: 'user' | 'assistant' | 'system';
  text: string;
  ts?: number;
}

function aletheiaOrigin(): string {
  const explicit = process.env.ALETHEIA_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  const proxy = process.env.JARVIS_AI_PROXY?.trim();
  if (proxy) return proxy.replace(/\/api\/aletheia(?:\/v1)?\/?$/i, '').replace(/\/+$/, '');
  return DEFAULT_SPINE_ORIGIN;
}

function spineAuthHeaders(json = false): Record<string, string> {
  const token = process.env.ALETHEIA_AUTH_TOKEN?.trim() || process.env.JARVIS_AI_PROXY_SECRET?.trim();
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (json) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function fetchExistingServerMessages(): Promise<SpineMessage[]> {
  try {
    const res = await fetch(
      `${aletheiaOrigin()}/api/aletheia/talk/history?sessionKey=${encodeURIComponent(HUD_SESSION_KEY)}`,
      {
        headers: spineAuthHeaders(),
        cache: 'no-store',
        signal: AbortSignal.timeout(4000),
      },
    );
    if (!res.ok) return [];
    const data = (await res.json().catch(() => ({}))) as {
      messages?: Array<{ id?: string; role?: string; text?: string; content?: string; ts?: number; timestamp?: number }>;
    };
    const raw = Array.isArray(data.messages) ? data.messages : [];
    return raw
      .map((m): SpineMessage | null => {
        const text = (typeof m.text === 'string' ? m.text : typeof m.content === 'string' ? m.content : '').trim();
        if (!text) return null;
        const role: 'user' | 'assistant' | 'system' =
          m.role === 'assistant' ? 'assistant' : m.role === 'system' ? 'system' : 'user';
        const ts = typeof m.ts === 'number' ? m.ts : typeof m.timestamp === 'number' ? m.timestamp : undefined;
        return {
          id: typeof m.id === 'string' && m.id.trim() ? m.id.trim() : undefined,
          role,
          text,
          ts,
        };
      })
      .filter((m): m is SpineMessage => m !== null);
  } catch {
    return [];
  }
}

export async function GET() {
  const messages = await fetchExistingServerMessages();
  return NextResponse.json({
    ok: true,
    sessionKey: HUD_SESSION_KEY,
    title: HUD_TITLE,
    messages,
  });
}

export async function POST(request: NextRequest) {
  let body: {
    role?: string;
    text?: string;
    ts?: number;
    id?: string;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON body' }, { status: 400 });
  }

  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) {
    return NextResponse.json({ ok: false, error: 'text is required' }, { status: 400 });
  }

  const role: 'user' | 'assistant' = body.role === 'jarvis' || body.role === 'assistant' ? 'assistant' : 'user';
  const ts = typeof body.ts === 'number' && Number.isFinite(body.ts) && body.ts > 0 ? Math.floor(body.ts) : Date.now();
  const id = typeof body.id === 'string' && body.id.trim() ? body.id.trim() : `hud-${ts}-${role}`;

  // Fetch existing server messages first so any replies added on Mobile are preserved.
  const existing = await fetchExistingServerMessages();
  const last = existing[existing.length - 1];
  const isDuplicate =
    Boolean(last) &&
    ((last.id && last.id === id) ||
      (last.role === role && last.text === text && (!last.ts || Math.abs(ts - last.ts) < 5000)));

  const merged = isDuplicate ? existing : [...existing, { id, role, text, ts }].slice(-MAX_MESSAGES);

  try {
    const res = await fetch(`${aletheiaOrigin()}/api/aletheia/threads/mirror`, {
      method: 'POST',
      headers: spineAuthHeaders(true),
      body: JSON.stringify({
        threadId: HUD_THREAD_ID,
        source: HUD_SOURCE,
        title: HUD_TITLE,
        pinned: true,
        merge: true,
        updatedAt: ts,
        messages: merged,
      }),
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    });
    const data = await res.json().catch(() => ({ ok: res.ok }));
    return NextResponse.json({ ok: res.ok, sessionKey: HUD_SESSION_KEY, count: merged.length, spine: data }, { status: res.ok ? 200 : 502 });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Failed to mirror HUD thread' },
      { status: 502 },
    );
  }
}

export async function DELETE() {
  try {
    const res = await fetch(
      `${aletheiaOrigin()}/api/aletheia/threads/mirror/${encodeURIComponent(HUD_THREAD_ID)}?source=${encodeURIComponent(HUD_SOURCE)}`,
      {
        method: 'DELETE',
        headers: spineAuthHeaders(),
        cache: 'no-store',
        signal: AbortSignal.timeout(4000),
      },
    );
    return NextResponse.json({ ok: res.ok });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Failed to clear mirrored HUD thread' },
      { status: 502 },
    );
  }
}
