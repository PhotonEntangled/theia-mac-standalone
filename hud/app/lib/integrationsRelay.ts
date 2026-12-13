import { NextResponse } from 'next/server';
import { proxyBridge } from '@/app/lib/aiProxy';

/** Unwraps the Electron bridge, which wraps the account server's JSON. */
export async function relayIntegrations(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<NextResponse> {
  const { status, json } = await proxyBridge(path, init);
  const wrapped = json as {
    ok?: boolean;
    status?: number;
    data?: unknown;
    error?: string;
  } | null;

  if (!wrapped || typeof wrapped !== 'object') {
    return NextResponse.json({ error: 'Integrations are unavailable.' }, { status: 503 });
  }
  if (wrapped.ok) {
    return NextResponse.json(wrapped.data ?? {});
  }

  const body = wrapped.data && typeof wrapped.data === 'object'
    ? wrapped.data as { error?: string }
    : null;
  return NextResponse.json(
    { error: body?.error ?? wrapped.error ?? 'That request failed.' },
    { status: wrapped.status || status || 502 },
  );
}
