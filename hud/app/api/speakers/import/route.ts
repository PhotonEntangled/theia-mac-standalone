import { NextRequest, NextResponse } from 'next/server';
import { fromDesktopApp } from '@/app/lib/server/speakers/bridgeAuth';
import { getHub } from '@/app/lib/server/speakers/hub';

export const dynamic = 'force-dynamic';

/** Speakers paired by a desktop app from before the server ran them. */
export async function POST(request: NextRequest) {
  if (!fromDesktopApp(request)) return NextResponse.json({ ok: false }, { status: 403 });
  const body = await request.json().catch(() => null);
  const added = getHub().import(Array.isArray(body) ? body : []);
  return NextResponse.json({ ok: true, added });
}
