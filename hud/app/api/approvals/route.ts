import { NextRequest, NextResponse } from 'next/server';
import { approvalRules, askAgain, labelOf, setFullAuto } from '../../lib/server/approvals';
import { refuseNonLocal } from '../../lib/server/agent/http';

export const dynamic = 'force-dynamic';

/**
 * What Jarvis may do without asking: Full-Auto, and the kinds of request the
 * user chose Always allow for.
 *
 * GET  → {fullAuto, always: [{key, label}]}
 * POST {fullAuto: boolean}  turn Full-Auto on or off
 * POST {askAgain: key | true}  go back to asking for one kind, or for all
 *
 * Only the app on this computer can read or change it: never a phone on the
 * network, and no tool calls it, so nothing the model says can turn it on.
 * A kind is added to the list only by the Always allow button on its prompt.
 */

function view() {
  const rules = approvalRules();
  return { fullAuto: rules.fullAuto, always: rules.always.map((key) => ({ key, label: labelOf(key) })) };
}

export async function GET(req: NextRequest) {
  const refused = refuseNonLocal(req);
  if (refused) return refused;
  return NextResponse.json(view(), { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(req: NextRequest) {
  const refused = refuseNonLocal(req, true);
  if (refused) return refused;
  const body = (await req.json().catch(() => null)) as { fullAuto?: unknown; askAgain?: unknown } | null;
  if (!body) return NextResponse.json({ error: 'Send JSON.' }, { status: 400 });
  try {
    if (typeof body.fullAuto === 'boolean') setFullAuto(body.fullAuto);
    if (body.askAgain === true) askAgain();
    else if (typeof body.askAgain === 'string') askAgain(body.askAgain);
  } catch {
    return NextResponse.json({ error: 'That could not be saved.' }, { status: 500 });
  }
  return NextResponse.json(view());
}
