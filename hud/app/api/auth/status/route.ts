import { NextResponse } from 'next/server';
import { proxyBridge } from '../../../lib/aiProxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The account's plan and trial status for LAN browsers, relayed from the
 * signed-in Electron session. Shaped like the IPC result so both clients parse
 * it the same way.
 */
export async function GET() {
  if (process.env.JARVIS_LOCAL_OWNER_MODE === 'true') {
    return NextResponse.json(
      {
        ok: true,
        status: 200,
        data: {
          entitled: true,
          can_use_voice: true,
          account_status: 'active',
          plan_id: 'local-owner',
          trial: null,
          voice_minutes: { limit: null, used: 0, remaining: null },
          usage: {
            allowed: true,
            reason: null,
            mode: 'staff',
            limited: false,
            percent: null,
            daily_percent: null,
            resets_at: null,
            day_resets_at: null,
          },
          upgrade_url: null,
        },
      },
      { status: 200 },
    );
  }

  const { status, json } = await proxyBridge('/auth/status');
  return NextResponse.json(json, { status });
}
