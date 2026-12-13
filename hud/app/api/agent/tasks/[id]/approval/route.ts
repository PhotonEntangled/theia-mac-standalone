import { NextRequest, NextResponse } from 'next/server';
import { answerApproval } from '@/app/lib/server/agent/engine';
import { agentErrorResponse, refuseNonLocal } from '@/app/lib/server/agent/http';

/**
 * POST /api/agent/tasks/:id/approval {approvalId, approved, always?}
 *   The user's answer to the approval prompt on the HUD. Only the Jarvis app
 *   on this computer can send it, and it only counts for the prompt that is
 *   waiting right now, so nothing a model writes can approve its own action.
 */

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const refused = refuseNonLocal(req, true);
  if (refused) return refused;
  const { id } = await params;
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: 'Send JSON.' }, { status: 400 });
  }
  const approvalId = typeof body.approvalId === 'string' ? body.approvalId : '';
  if (!approvalId || typeof body.approved !== 'boolean') {
    return NextResponse.json({ error: 'approvalId and approved are required.' }, { status: 400 });
  }
  try {
    const answered = await answerApproval(id, approvalId, body.approved, body.always === true);
    if (!answered) return NextResponse.json({ error: 'That request is no longer waiting for an answer.' }, { status: 409 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return agentErrorResponse(err);
  }
}
