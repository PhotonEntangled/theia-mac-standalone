import { NextRequest, NextResponse } from 'next/server';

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

export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get('id')?.trim();
  const targetPath = id
    ? `/api/aletheia/swarms/${encodeURIComponent(id)}`
    : '/api/aletheia/swarms';

  try {
    const res = await fetch(`${aletheiaOrigin()}${targetPath}`, {
      headers: authHeaders(),
      cache: 'no-store',
      signal: AbortSignal.timeout(12_000),
    });
    const data = await res.json().catch(() => ({ ok: false }));
    return NextResponse.json(data, { status: res.status });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Swarms API unreachable' },
      { status: 502 },
    );
  }
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const action = String(body.action || 'create').trim().toLowerCase();
  const swarmId = String(body.swarmId || body.id || '').trim();

  let targetPath = '/api/aletheia/swarms';
  let payload: Record<string, unknown> = body;

  if (action === 'create') {
    targetPath = '/api/aletheia/swarms';
    payload = {
      title: body.title,
      sourceSessionKey: body.sourceSessionKey || 'agent:main:main',
      goal: body.goal,
      ...(body.plan ? { plan: body.plan } : {}),
    };
  } else {
    if (!swarmId) {
      return NextResponse.json(
        { ok: false, error: `swarmId is required for action "${action}"` },
        { status: 400 },
      );
    }
    const encodedId = encodeURIComponent(swarmId);
    if (action === 'add') {
      targetPath = `/api/aletheia/swarms/${encodedId}/members`;
      payload = {
        name: body.name,
        role: body.role || 'worker',
        brief: body.brief,
        ...(typeof body.model === 'string' && body.model.trim() ? { model: body.model.trim() } : {}),
        ...(typeof body.workspace === 'string' && body.workspace.trim() ? { workspace: body.workspace.trim() } : {}),
      };
    } else if (action === 'post') {
      targetPath = `/api/aletheia/swarms/${encodedId}/board`;
      payload = {
        from: body.from || 'coordinator',
        text: body.text,
      };
    } else if (action === 'plan') {
      targetPath = `/api/aletheia/swarms/${encodedId}/plan`;
      payload = (body.plan && typeof body.plan === 'object' ? body.plan : body) as Record<string, unknown>;
    } else if (action === 'kill') {
      targetPath = `/api/aletheia/swarms/${encodedId}/kill`;
      payload = { name: body.name };
    } else {
      return NextResponse.json(
        { ok: false, error: `Unsupported swarm action: ${action}` },
        { status: 400 },
      );
    }
  }

  try {
    const res = await fetch(`${aletheiaOrigin()}${targetPath}`, {
      method: 'POST',
      headers: authHeaders(true),
      body: JSON.stringify(payload),
      cache: 'no-store',
      signal: AbortSignal.timeout(30_000),
    });
    const data = await res.json().catch(() => ({ ok: false }));
    return NextResponse.json(data, { status: res.status });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Swarm request failed' },
      { status: 502 },
    );
  }
}
