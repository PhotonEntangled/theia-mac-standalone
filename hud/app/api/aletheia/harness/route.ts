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
    const [overviewRes, blocksRes, statusRes, cronRes, metaTemplateRes] = await Promise.all([
      fetch(`${origin}/api/aletheia/harness/overview`, { headers, cache: 'no-store', signal: AbortSignal.timeout(10_000) }),
      fetch(`${origin}/api/aletheia/harness/prompt-blocks`, { headers, cache: 'no-store', signal: AbortSignal.timeout(10_000) }),
      fetch(`${origin}/api/aletheia/status`, { headers, cache: 'no-store', signal: AbortSignal.timeout(10_000) }),
      fetch(`${origin}/api/aletheia/cron/status`, { headers, cache: 'no-store', signal: AbortSignal.timeout(10_000) }).catch(() => null),
      fetch(`${origin}/api/aletheia/harness/meta-template`, { headers, cache: 'no-store', signal: AbortSignal.timeout(10_000) }).catch(() => null),
    ]);

    const [overview, promptBlocks, status, cron, metaTemplate] = await Promise.all([
      overviewRes.json().catch(() => null),
      blocksRes.json().catch(() => null),
      statusRes.json().catch(() => null),
      cronRes ? cronRes.json().catch(() => null) : Promise.resolve(null),
      metaTemplateRes ? metaTemplateRes.json().catch(() => null) : Promise.resolve(null),
    ]);

    if (!overviewRes.ok && !statusRes.ok) {
      return NextResponse.json(
        { ok: false, origin, error: 'THEIA server spine unreachable' },
        { status: 502 },
      );
    }

    return NextResponse.json({
      ok: true,
      origin,
      status,
      overview,
      promptBlocks,
      cron,
      metaTemplate,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, origin, error: err instanceof Error ? err.message : 'THEIA server spine unreachable' },
      { status: 502 },
    );
  }
}

export async function POST(req: NextRequest) {
  const origin = aletheiaOrigin();
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const action = typeof body.action === 'string' ? body.action.trim() : '';

  try {
    if (action === 'budget') {
      const dailyCapUsd = typeof body.dailyCapUsd === 'number' ? body.dailyCapUsd : Number(body.dailyLimitUsd);
      const perRunCapUsd = typeof body.perRunCapUsd === 'number' ? body.perRunCapUsd : Number(body.perRunLimitUsd);
      const payload: Record<string, number> = {};
      if (Number.isFinite(dailyCapUsd) && dailyCapUsd > 0) payload.dailyCapUsd = dailyCapUsd;
      if (Number.isFinite(perRunCapUsd) && perRunCapUsd > 0) payload.perRunCapUsd = perRunCapUsd;
      const res = await fetch(`${origin}/api/aletheia/budget`, {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify(payload),
        cache: 'no-store',
        signal: AbortSignal.timeout(10_000),
      });
      const data = await res.json().catch(() => ({ ok: false }));
      return NextResponse.json(data, { status: res.status });
    }

    if (action === 'consolidation') {
      const id = typeof body.id === 'string' ? body.id.trim() : '';
      const rawDecision = typeof body.decision === 'string' ? body.decision.trim() : '';
      const decision = rawDecision === 'dismiss' ? 'dismiss' : 'stage_briefing';
      if (!id) {
        return NextResponse.json({ ok: false, error: 'Proposal id is required' }, { status: 400 });
      }
      const res = await fetch(`${origin}/api/aletheia/harness/consolidations/${encodeURIComponent(id)}/action`, {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify({ action: decision }),
        cache: 'no-store',
        signal: AbortSignal.timeout(10_000),
      });
      const data = await res.json().catch(() => ({ ok: false }));
      return NextResponse.json(data, { status: res.status });
    }

    if (action === 'compact') {
      const sessionKey = typeof body.sessionKey === 'string' && body.sessionKey.trim()
        ? body.sessionKey.trim()
        : 'agent:main:main';
      const res = await fetch(`${origin}/api/aletheia/talk/compact`, {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify({ sessionKey }),
        cache: 'no-store',
        signal: AbortSignal.timeout(20_000),
      });
      const data = await res.json().catch(() => ({ ok: false }));
      return NextResponse.json(data, { status: res.status });
    }

    if (action === 'trigger_dream') {
      const res = await fetch(`${origin}/api/aletheia/harness/dream-factory/dry-run`, {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify({}),
        cache: 'no-store',
        signal: AbortSignal.timeout(20_000),
      });
      const data = await res.json().catch(() => ({ ok: false }));
      return NextResponse.json(data, { status: res.status });
    }

    return NextResponse.json({ ok: false, error: `Unknown harness action: ${action}` }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Failed to call THEIA harness API' },
      { status: 502 },
    );
  }
}
