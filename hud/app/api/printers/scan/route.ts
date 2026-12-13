import { NextResponse } from 'next/server';
import { scanNetwork } from '@/app/lib/printers/discover';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Looks for printers on this computer's own networks. Takes a few seconds. */
export async function POST() {
  try {
    return NextResponse.json(await scanNetwork());
  } catch (err) {
    return NextResponse.json({ error: `The scan could not run: ${err instanceof Error ? err.message : String(err)}` }, { status: 500 });
  }
}
