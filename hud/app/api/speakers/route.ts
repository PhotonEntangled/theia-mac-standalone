import { NextRequest, NextResponse } from 'next/server';
import { getHub } from '@/app/lib/server/speakers/hub';

export const dynamic = 'force-dynamic';

/** Paired Jarvis Speakers and whether the server can hold conversations. */
export async function GET() {
  return NextResponse.json(getHub().snapshot());
}

/** Pairs a speaker, after the setup wizard has flashed and provisioned it. */
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null);
  return NextResponse.json(getHub().add(body ?? {}));
}
