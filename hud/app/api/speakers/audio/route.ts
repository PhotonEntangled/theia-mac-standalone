import { NextRequest, NextResponse } from 'next/server';
import { getHub } from '@/app/lib/server/speakers/hub';

export const dynamic = 'force-dynamic';

/** 16 kHz, 16-bit mono PCM of the app's Jarvis speaking, for the speakers that play it. */
export async function POST(request: NextRequest) {
  const chunk = Buffer.from(await request.arrayBuffer());
  if (chunk.byteLength >= 2) getHub().computerAudio(chunk);
  return new NextResponse(null, { status: 204 });
}
