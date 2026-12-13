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

function authHeaders(json = false): Record<string, string> {
  const token = process.env.ALETHEIA_AUTH_TOKEN?.trim() || process.env.JARVIS_AI_PROXY_SECRET?.trim();
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (json) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

export async function GET() {
  const origin = aletheiaOrigin();
  const headers = authHeaders();
  try {
    const [overviewRes, notifRes, tasksRes, plansRes, statusRes, commsRes] = await Promise.all([
      fetch(`${origin}/api/aletheia/harness/overview`, { headers, cache: 'no-store', signal: AbortSignal.timeout(8000) }),
      fetch(`${origin}/api/aletheia/notifications?limit=25`, { headers, cache: 'no-store', signal: AbortSignal.timeout(8000) }),
      fetch(`${origin}/api/kanban/tasks?limit=40`, { headers, cache: 'no-store', signal: AbortSignal.timeout(8000) }),
      fetch(`${origin}/api/aletheia/pods/plans?limit=15`, { headers, cache: 'no-store', signal: AbortSignal.timeout(8000) }).catch(() => null),
      fetch(`${origin}/api/aletheia/status`, { headers, cache: 'no-store', signal: AbortSignal.timeout(8000) }).catch(() => null),
      fetch(`${origin}/api/aletheia/team/comms?limit=45`, { headers, cache: 'no-store', signal: AbortSignal.timeout(8000) }).catch(() => null),
    ]);

    const [overview, notifData, tasksData, plansData, statusData, commsData] = await Promise.all([
      overviewRes.json().catch(() => null),
      notifRes.json().catch(() => null),
      tasksRes.json().catch(() => null),
      plansRes ? plansRes.json().catch(() => null) : Promise.resolve(null),
      statusRes ? statusRes.json().catch(() => null) : Promise.resolve(null),
      commsRes ? commsRes.json().catch(() => null) : Promise.resolve(null),
    ]);

    if (!overviewRes.ok && !tasksRes.ok) {
      return NextResponse.json({ ok: false, error: 'THEIA server team endpoints unreachable', origin }, { status: 502 });
    }

    return NextResponse.json({
      ok: true,
      origin,
      specialists: overview?.specialists ?? null,
      telemetry: overview?.telemetry ?? null,
      budget: overview?.budget ?? null,
      dreamFactory: overview?.dreamFactory ?? null,
      status: statusData ?? null,
      podPlans: Array.isArray(plansData?.plans) ? plansData.plans : [],
      tasks: Array.isArray(tasksData?.items) ? tasksData.items : Array.isArray(tasksData?.tasks) ? tasksData.tasks : [],
      notifications: Array.isArray(notifData?.items) ? notifData.items : [],
      commsFeed: Array.isArray(commsData?.items) ? commsData.items : [],
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'THEIA server unreachable', origin },
      { status: 502 },
    );
  }
}

export async function POST(req: NextRequest) {
  const origin = aletheiaOrigin();
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    const res = await fetch(`${origin}/api/aletheia/pods/dispatch`, {
      method: 'POST',
      headers: authHeaders(true),
      body: JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    });
    const data = await res.json().catch(() => ({ ok: false }));
    return NextResponse.json(data, { status: res.status });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Pod dispatch failed' },
      { status: 502 },
    );
  }
}
