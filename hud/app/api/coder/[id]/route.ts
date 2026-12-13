import { NextRequest, NextResponse } from 'next/server';
import { refuseNonLocal } from '@/app/lib/server/agent/http';
import { answerApproval, fileDiff, getSession, stopSession, waitForChange } from '@/app/lib/server/coder/sessions';

/**
 * GET    /api/coder/:id?since=&waitMs=  → the session, waiting for the next change when `since` is its current rev
 * GET    /api/coder/:id?file=<path>     → one changed file's diff
 * POST   /api/coder/:id {approval, decision: "approve" | "always" | "deny"}
 *          The user's answer to a question in the coding widget. Only the
 *          widget posts here; the voice model has no tool that does.
 * DELETE /api/coder/:id                 → stop it
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_WAIT_MS = 25_000;

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const refused = refuseNonLocal(req);
  if (refused) return refused;
  const { id } = await params;
  const session = getSession(id);
  if (!session) return NextResponse.json({ error: 'No such coding session.' }, { status: 404 });
  const q = req.nextUrl.searchParams;
  const file = q.get('file');
  if (file !== null) {
    const diff = await fileDiff(id, file);
    if (diff === null) return NextResponse.json({ error: 'That file was not changed in this session.' }, { status: 404 });
    return NextResponse.json({ file, diff });
  }
  const since = Number(q.get('since'));
  const waitMs = Math.min(Math.max(Number(q.get('waitMs')) || 0, 0), MAX_WAIT_MS);
  if (q.get('since') !== null && Number.isFinite(since) && waitMs > 0) await waitForChange(id, since, waitMs);
  return NextResponse.json({ session }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const refused = refuseNonLocal(req, true);
  if (refused) return refused;
  const { id } = await params;
  let body: { approval?: unknown; decision?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Send JSON.' }, { status: 400 });
  }
  const decision = body.decision === 'approve' || body.decision === 'always' || body.decision === 'deny' ? body.decision : null;
  if (typeof body.approval !== 'string' || !decision) return NextResponse.json({ error: 'approval and decision are required.' }, { status: 400 });
  return NextResponse.json({ answered: answerApproval(id, body.approval, decision) });
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const refused = refuseNonLocal(req);
  if (refused) return refused;
  const { id } = await params;
  return NextResponse.json({ stopped: stopSession(id) });
}
