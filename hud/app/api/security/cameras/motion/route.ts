import { NextRequest, NextResponse } from 'next/server';
import { isPublisherId, noteMotion } from '../../../../lib/server/securityCameras';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Missing camera.' }, { status: 400 });
  }
  const record = body && typeof body === 'object' ? body as { id?: unknown; publisherId?: unknown } : {};
  if (typeof record.id !== 'string' || !isPublisherId(record.publisherId)) {
    return NextResponse.json({ error: 'Missing camera.' }, { status: 400 });
  }
  const motionAt = noteMotion(record.id, record.publisherId);
  if (motionAt == null) return NextResponse.json({ error: 'Camera not found.' }, { status: 404 });
  return NextResponse.json({ motionAt });
}
