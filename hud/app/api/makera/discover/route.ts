import { NextResponse } from 'next/server';
import { discoverMakera } from '../../../lib/server/makera';

export const runtime = 'nodejs';
export const maxDuration = 20;

/** Listens on UDP 3333 for Makera mills on this computer's network. */
export async function GET(request: Request) {
  const requested = Number(new URL(request.url).searchParams.get('timeout'));
  const timeout = Number.isFinite(requested) ? Math.min(8000, Math.max(1000, requested)) : 5000;
  try {
    const devices = await discoverMakera(timeout);
    return NextResponse.json({ devices });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Discovery failed.';
    return NextResponse.json({ devices: [], error: message }, { status: 500 });
  }
}
