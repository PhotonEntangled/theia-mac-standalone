import { NextResponse } from 'next/server';
import { proxyBridge } from '../../../lib/aiProxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UNSIGNED = {
  configured: true,
  signedIn: false,
  user: null,
  pending: false,
  error: 'Open Jarvis on this machine and sign in.',
  credits: null,
};

/**
 * Public view of the desktop session for LAN browsers.
 *
 * The account token stays in Electron. This only relays { signedIn, user, credits }.
 */
export async function GET() {
  if (process.env.JARVIS_LOCAL_OWNER_MODE === 'true') {
    return NextResponse.json({
      configured: true,
      signedIn: true,
      localOwnerMode: true,
      user: { id: 'local-owner', email: 'owner@local' },
      pending: false,
      error: null,
      credits: { entitled: true },
    });
  }

  const { status, json } = await proxyBridge('/auth/state');
  if (status >= 400) {
    return NextResponse.json(UNSIGNED);
  }
  return NextResponse.json(json);
}
