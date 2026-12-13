import { NextResponse } from 'next/server';
import { getHub } from '@/app/lib/server/speakers/hub';

export const dynamic = 'force-dynamic';

/**
 * The app heard "Jarvis". `ok: false` means a speaker already answered that
 * wake word, so the app should stay quiet rather than reply a second time.
 */
export async function POST() {
  return NextResponse.json({ ok: getHub().computerWake() });
}
