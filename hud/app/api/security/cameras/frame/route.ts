import { NextRequest, NextResponse } from 'next/server';
import { isPublisherId, readFrame, writeFrame, cameraSensitivity } from '../../../../lib/server/securityCameras';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get('id') ?? '';
  const shot = readFrame(id);
  if (!shot) {
    return NextResponse.json({ error: 'No frame yet.' }, { status: 404 });
  }
  return new NextResponse(new Uint8Array(shot.frame), {
    headers: {
      'Content-Type': 'image/jpeg',
      'Cache-Control': 'no-store',
      'X-Frame-At': String(shot.updatedAt),
    },
  });
}

export async function POST(req: NextRequest) {
  const id = req.nextUrl.searchParams.get('id') ?? '';
  const publisher = req.nextUrl.searchParams.get('publisher');
  if (!id || !isPublisherId(publisher)) {
    return NextResponse.json({ error: 'Missing camera.' }, { status: 400 });
  }

  const bytes = Buffer.from(await req.arrayBuffer());
  const result = writeFrame(id, publisher, bytes);
  if (result === 'ok') return NextResponse.json({ ok: true, sensitivity: cameraSensitivity(id) });
  if (result === 'large') {
    return NextResponse.json({ error: 'Frame is too large.' }, { status: 413 });
  }
  if (result === 'invalid') {
    return NextResponse.json({ error: 'Expected a JPEG frame.' }, { status: 400 });
  }
  if (result === 'forbidden') {
    return NextResponse.json({ error: 'This camera belongs to another device.' }, { status: 403 });
  }
  return NextResponse.json({ error: 'Camera not found.' }, { status: 404 });
}
