import { NextRequest, NextResponse } from 'next/server';
import { claimMotion } from '../../../../../lib/server/securityCameras';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ claimed: false });
  }
  const record = body && typeof body === 'object' ? body as { id?: unknown; motionAt?: unknown } : {};
  const motionAt = typeof record.motionAt === 'number' ? record.motionAt : Number(record.motionAt);
  if (typeof record.id !== 'string' || !Number.isFinite(motionAt)) {
    return NextResponse.json({ claimed: false });
  }
  return NextResponse.json({ claimed: claimMotion(record.id, motionAt) });
}
