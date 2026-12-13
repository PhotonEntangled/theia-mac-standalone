import { NextRequest, NextResponse } from 'next/server';
import { CAPABILITIES, type Capability, type SkillTaskResult } from '@/app/lib/skillsEngine/types';
import { cancelSkillTask, getSkillTask, startSkillTask } from '@/app/lib/server/skillsEngine/engine';

/**
 * POST   /api/skills-engine/run { capability, params, taskId?, respondWithinMs? }
 *        Runs a task through the Skills Engine. With respondWithinMs, answers
 *        { status: "in_progress", taskId } if it is still going by then.
 * GET    /api/skills-engine/run?taskId=…   → the result, or in_progress
 * DELETE /api/skills-engine/run?taskId=…   → cancel
 */

export async function POST(req: NextRequest) {
  // Opens apps and URLs, moves windows, searches files: this machine only.
  const refused = (await import('@/app/lib/server/localOnly')).refuseNonLocal(req, true);
  if (refused) return refused;
  const body = (await req.json().catch(() => ({}))) as {
    capability?: string;
    params?: Record<string, unknown>;
    taskId?: string;
    respondWithinMs?: number;
  };
  if (!body.capability || !(CAPABILITIES as readonly string[]).includes(body.capability)) {
    return NextResponse.json({ error: `capability must be one of ${CAPABILITIES.join(', ')}.` }, { status: 400 });
  }
  const capability = body.capability as Capability;
  const { taskId, entry } = startSkillTask({
    capability,
    params: body.params && typeof body.params === 'object' ? body.params : {},
    taskId: body.taskId,
  });

  const wait = typeof body.respondWithinMs === 'number' ? Math.max(0, Math.min(60_000, body.respondWithinMs)) : null;
  if (wait === null) return NextResponse.json(await entry.promise);

  const result = await Promise.race([
    entry.promise,
    new Promise<null>((r) => setTimeout(() => r(null), wait)),
  ]);
  if (result) return NextResponse.json(result);
  const pending: SkillTaskResult = {
    taskId,
    capability,
    status: 'in_progress',
    message: 'Still checking that it worked.',
    tried: [],
    fallback: false,
  };
  return NextResponse.json(pending);
}

export async function GET(req: NextRequest) {
  const taskId = req.nextUrl.searchParams.get('taskId') ?? '';
  const result = getSkillTask(taskId);
  if (!result) return NextResponse.json({ error: 'No such task.' }, { status: 404 });
  if (result === 'running') return NextResponse.json({ taskId, status: 'in_progress' });
  return NextResponse.json(result);
}

export async function DELETE(req: NextRequest) {
  const taskId = req.nextUrl.searchParams.get('taskId') ?? '';
  return NextResponse.json({ cancelled: cancelSkillTask(taskId) });
}
