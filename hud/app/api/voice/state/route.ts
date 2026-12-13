import { NextRequest, NextResponse } from 'next/server';
import { getHub } from '@/app/lib/server/speakers/hub';

export const dynamic = 'force-dynamic';

/** `{ active }`, sent by the app every few seconds during a conversation and once when it ends. */
export async function POST(request: NextRequest) {
  const { active } = ((await request.json().catch(() => ({}))) ?? {}) as { active?: unknown };
  getHub().computerActive(active === true);
  return new NextResponse(null, { status: 204 });
}
