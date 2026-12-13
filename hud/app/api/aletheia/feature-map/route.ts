import { NextRequest, NextResponse } from 'next/server';
import {
  deleteFeatureMapItem,
  getFeatureMapForMode,
  normalizeFeatureStatus,
  setFeatureMapStatus,
  upsertFeatureMapItem,
  type FeatureMapMode,
} from '@/app/lib/server/featureMapStore';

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

function authHeaders(json = false): Record<string, string> {
  const token = process.env.ALETHEIA_AUTH_TOKEN?.trim() || process.env.JARVIS_AI_PROXY_SECRET?.trim();
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (json) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

function parseMode(raw: unknown): FeatureMapMode {
  if (raw === 'debby' || raw === 'nz-tradies' || raw === 'kurzgesagt' || raw === 'dark-factory') {
    return raw;
  }
  return 'debby';
}

export async function GET(req: NextRequest) {
  const mode = parseMode(req.nextUrl.searchParams.get('mode'));
  try {
    const res = await fetch(`${aletheiaOrigin()}/api/aletheia/feature-map?mode=${encodeURIComponent(mode)}`, {
      headers: authHeaders(),
      cache: 'no-store',
      signal: AbortSignal.timeout(5_000),
    });
    if (res.ok) {
      const data = await res.json();
      return NextResponse.json({ ...data, source: 'server' });
    }
  } catch {
    /* fall back to local store when server is offline */
  }
  const state = getFeatureMapForMode(mode);
  return NextResponse.json({ ok: true, ...state, source: 'local-fallback' });
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const mode = parseMode(body.mode);
  const action = typeof body.action === 'string' ? body.action.trim() : 'upsert';

  try {
    const res = await fetch(`${aletheiaOrigin()}/api/aletheia/feature-map`, {
      method: 'POST',
      headers: authHeaders(true),
      body: JSON.stringify({ ...body, mode, action }),
      cache: 'no-store',
      signal: AbortSignal.timeout(6_000),
    });
    if (res.ok) {
      const data = await res.json();
      return NextResponse.json({ ...data, source: 'server' });
    }
  } catch {
    /* fall back to local store when server is offline */
  }

  if (action === 'set_status') {
    const id = typeof body.id === 'string' ? body.id.trim() : '';
    if (!id) return NextResponse.json({ ok: false, error: 'Feature id is required' }, { status: 400 });
    const updated = setFeatureMapStatus(mode, id, normalizeFeatureStatus(body.status));
    if (!updated) return NextResponse.json({ ok: false, error: `Feature ${id} not found` }, { status: 404 });
    return NextResponse.json({ ok: true, item: updated, ...getFeatureMapForMode(mode), source: 'local-fallback' });
  }

  if (action === 'delete') {
    const id = typeof body.id === 'string' ? body.id.trim() : '';
    if (!id) return NextResponse.json({ ok: false, error: 'Feature id is required' }, { status: 400 });
    const removed = deleteFeatureMapItem(mode, id);
    return NextResponse.json({ ok: removed, ...getFeatureMapForMode(mode), source: 'local-fallback' });
  }

  const title = typeof body.title === 'string' ? body.title.trim() : '';
  if (!title) {
    return NextResponse.json({ ok: false, error: 'Feature title is required' }, { status: 400 });
  }
  const item = upsertFeatureMapItem(mode, {
    id: typeof body.id === 'string' ? body.id : undefined,
    code: typeof body.code === 'string' ? body.code : undefined,
    title,
    summary: typeof body.summary === 'string' ? body.summary : '',
    effort: Number(body.effort) as 1 | 2 | 3 | 4 | 5,
    value: Number(body.value) as 1 | 2 | 3 | 4 | 5,
    status: normalizeFeatureStatus(body.status),
    goalPrompt: typeof body.goalPrompt === 'string' ? body.goalPrompt : '',
  });
  return NextResponse.json({ ok: true, item, ...getFeatureMapForMode(mode), source: 'local-fallback' });
}
