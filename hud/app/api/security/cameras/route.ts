import { NextRequest, NextResponse } from 'next/server';
import {
  isPublisherId,
  listCameras,
  registerCamera,
  removeCamera,
  sanitizeCameraName,
} from '../../../lib/server/securityCameras';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function publisherFrom(req: NextRequest): string | null {
  const value = req.nextUrl.searchParams.get('publisher');
  return isPublisherId(value) ? value : null;
}

export async function GET(req: NextRequest) {
  return NextResponse.json(
    { cameras: listCameras(publisherFrom(req)) },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Expected a camera name.' }, { status: 400 });
  }
  const record = body && typeof body === 'object' ? body as { name?: unknown; publisherId?: unknown } : {};
  if (!isPublisherId(record.publisherId)) {
    return NextResponse.json({ error: 'Missing publisher.' }, { status: 400 });
  }
  const result = registerCamera(sanitizeCameraName(record.name), record.publisherId);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ camera: result.camera });
}

export async function DELETE(req: NextRequest) {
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
  if (!removeCamera(record.id, record.publisherId)) {
    return NextResponse.json({ error: 'Camera not found.' }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}
