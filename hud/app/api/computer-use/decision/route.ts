import { NextRequest, NextResponse } from 'next/server';
// Loaded for its effect: it tells the gate what the user chose not to be asked about.
import '../../../lib/server/approvals';
import { decide } from '../../../lib/server/computerGate';
import { refuseNonLocal } from '../../../lib/server/agent/http';

export const dynamic = 'force-dynamic';

/**
 * POST {id, approve, always?} — the answer from the Authorize / Deny prompt.
 * `always` also stops that kind of request asking again.
 * Only the app on this computer can answer: never a phone on the network, and
 * never the model (no tool calls this).
 */
export async function POST(req: NextRequest) {
  const refused = refuseNonLocal(req, true);
  if (refused) return refused;
  const body = (await req.json().catch(() => null)) as { id?: unknown; approve?: unknown; always?: unknown } | null;
  if (!body || typeof body.id !== 'string' || typeof body.approve !== 'boolean') {
    return NextResponse.json({ error: 'Send {id, approve}.' }, { status: 400 });
  }
  return NextResponse.json({ ok: decide(body.id, body.approve, body.always === true) });
}
