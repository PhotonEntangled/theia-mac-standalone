import { NextResponse } from 'next/server';
import { APPROVAL_TIMEOUT_MS, gateState } from '../../../lib/server/computerGate';

export const dynamic = 'force-dynamic';

/** GET → what is waiting for approval and what is running, for the home-screen prompt. */
export async function GET() {
  return NextResponse.json({ ...gateState(), timeoutMs: APPROVAL_TIMEOUT_MS }, { headers: { 'Cache-Control': 'no-store' } });
}
