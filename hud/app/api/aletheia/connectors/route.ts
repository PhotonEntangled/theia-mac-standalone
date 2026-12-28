import { NextRequest, NextResponse } from 'next/server';
import { refuseNonLocal } from '@/app/lib/server/agent/http';
import { readHudBuildMeta } from '@/app/lib/server/buildMeta';
import {
  callApiConnector,
  deleteApiConnector,
  listApiConnectors,
  registerApiConnector,
  testApiConnector,
} from '@/app/lib/server/integrations/apiConnectors';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const refused = refuseNonLocal(req);
  if (refused) return refused;
  return NextResponse.json(
    { ok: true, buildInfo: readHudBuildMeta(), connectors: listApiConnectors() },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}

export async function POST(req: NextRequest) {
  const refused = refuseNonLocal(req, true);
  if (refused) return refused;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON body.' }, { status: 400 });
  }

  const action = typeof body.action === 'string' ? body.action.trim() : '';

  if (action === 'register') {
    const res = registerApiConnector({
      id: String(body.id ?? ''),
      name: String(body.name ?? body.id ?? ''),
      baseUrl: String(body.baseUrl ?? ''),
      authScheme: (body.authScheme as 'bearer' | 'header' | 'query' | 'none') || 'bearer',
      authHeaderName: typeof body.authHeaderName === 'string' ? body.authHeaderName : undefined,
      authQueryParam: typeof body.authQueryParam === 'string' ? body.authQueryParam : undefined,
      apiKeyEnvVar: typeof body.apiKeyEnvVar === 'string' ? body.apiKeyEnvVar : undefined,
      apiKeyValue: typeof body.apiKeyValue === 'string' ? body.apiKeyValue : undefined,
      docsUrl: typeof body.docsUrl === 'string' ? body.docsUrl : undefined,
      testEndpoint: typeof body.testEndpoint === 'string' ? body.testEndpoint : undefined,
      requireApprovalForWrites: body.requireApprovalForWrites !== false,
      allowLocalhost: body.allowLocalhost === true,
    });
    return NextResponse.json(res, { status: res.ok ? 200 : 400 });
  }

  if (action === 'test') {
    const id = typeof body.connectorId === 'string' ? body.connectorId : '';
    const res = await testApiConnector(id);
    return NextResponse.json(res, { status: res.ok ? 200 : res.status });
  }

  if (action === 'delete') {
    const id = typeof body.connectorId === 'string' ? body.connectorId : '';
    const res = deleteApiConnector(id);
    return NextResponse.json(res, { status: res.ok ? 200 : 400 });
  }

  if (action === 'call') {
    const method = (typeof body.method === 'string' ? body.method : 'GET').toUpperCase() as
      | 'GET'
      | 'HEAD'
      | 'POST'
      | 'PUT'
      | 'PATCH'
      | 'DELETE';
    if (method !== 'GET' && method !== 'HEAD' && body.approved !== true) {
      return NextResponse.json(
        {
          ok: false,
          code: 'APPROVAL_REQUIRED',
          error: `Write/spend HTTP ${method} requires explicit approved: true confirmation.`,
        },
        { status: 403 },
      );
    }

    const res = await callApiConnector({
      connectorId: String(body.connectorId ?? ''),
      method,
      path: typeof body.path === 'string' ? body.path : '',
      query: (body.query as Record<string, string | number | boolean>) ?? undefined,
      headers: (body.headers as Record<string, string>) ?? undefined,
      body: body.body,
      timeoutMs: typeof body.timeoutMs === 'number' ? body.timeoutMs : undefined,
    });
    return NextResponse.json(res, { status: res.ok ? 200 : res.status });
  }

  return NextResponse.json(
    { ok: false, error: 'Unsupported action. Use register, test, call, or delete.' },
    { status: 400 },
  );
}
