import { NextResponse } from 'next/server';

export const runtime = 'nodejs';

/**
 * Retired. This used to start a cloud voice call through a third-party voice
 * service. Jarvis now hears and speaks on this computer, with OpenAI as the
 * only backup, so nothing should call this any more.
 */
export async function POST() {
  return NextResponse.json(
    { ok: false, status: 410, data: null, error: 'This voice service has been retired. Update Jarvis to use the built-in voice.' },
    { status: 410 },
  );
}
