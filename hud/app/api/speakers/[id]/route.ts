import { NextRequest, NextResponse } from 'next/server';
import { getHub } from '@/app/lib/server/speakers/hub';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, { params }: Params) {
  const { id } = await params;
  const patch = await request.json().catch(() => ({}));
  return NextResponse.json(getHub().update(id, patch ?? {}));
}

export async function DELETE(_request: NextRequest, { params }: Params) {
  const { id } = await params;
  getHub().remove(id);
  return NextResponse.json({ ok: true });
}

/** `{ action: 'test' | 'reconnect' }` */
export async function POST(request: NextRequest, { params }: Params) {
  const { id } = await params;
  const { action } = ((await request.json().catch(() => ({}))) ?? {}) as { action?: string };
  const hub = getHub();
  if (action === 'test') {
    return NextResponse.json(hub.test(id) ? { ok: true } : { ok: false, error: 'The speaker is offline.' });
  }
  if (action === 'reconnect') {
    hub.reconnect(id);
    return NextResponse.json({ ok: true });
  }
  return NextResponse.json({ ok: false, error: 'Unknown action.' }, { status: 400 });
}
