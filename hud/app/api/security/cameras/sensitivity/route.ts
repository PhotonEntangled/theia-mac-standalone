import { NextRequest, NextResponse } from 'next/server';
import { setCameraSensitivity } from '../../../../lib/server/securityCameras';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Missing camera.' }, { status: 400 });
  }
  const record = body && typeof body === 'object' ? body as { id?: unknown; sensitivity?: unknown } : {};
  if (typeof record.id !== 'string' || !record.id) {
    return NextResponse.json({ error: 'Missing camera.' }, { status: 400 });
  }
  const sensitivity = setCameraSensitivity(record.id, record.sensitivity);
  if (sensitivity == null) return NextResponse.json({ error: 'Camera not found.' }, { status: 404 });
  return NextResponse.json({ sensitivity });
}
