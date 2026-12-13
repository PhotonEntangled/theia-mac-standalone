import { NextRequest, NextResponse } from 'next/server';
import { cancelTask, getTask, lostTask, toPublic, waitForTask } from '@/app/lib/server/agent/engine';
import { agentErrorResponse, refuseNonLocal } from '@/app/lib/server/agent/http';

/**
 * GET    /api/agent/tasks/:id?waitMs=  → progress, optionally waiting for the end
 * DELETE /api/agent/tasks/:id          → cancel
 */

export const dynamic = 'force-dynamic';

const MAX_WAIT_MS = 25_000;

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const refused = refuseNonLocal(req);
  if (refused) return refused;
  const { id } = await params;
  try {
    const task = await getTask(id);
    if (!task) {
      // Unknown after a restart: say what happened to it instead of "no such task".
      const lost = await lostTask(id);
      return lost ? NextResponse.json({ task: lost }) : NextResponse.json({ error: 'No such task.' }, { status: 404 });
    }
    const waitMs = Math.min(Math.max(Number(req.nextUrl.searchParams.get('waitMs')) || 0, 0), MAX_WAIT_MS);
    if (task.status === 'running') await waitForTask(id, waitMs);
    return NextResponse.json({ task: toPublic(task) });
  } catch (err) {
    return agentErrorResponse(err);
  }
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const refused = refuseNonLocal(req);
  if (refused) return refused;
  const { id } = await params;
  try {
    return NextResponse.json({ cancelled: await cancelTask(id) });
  } catch (err) {
    return agentErrorResponse(err);
  }
}
