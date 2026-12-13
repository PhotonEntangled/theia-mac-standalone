import { NextRequest, NextResponse } from 'next/server';
import { CAPABILITIES, type Capability } from '@/app/lib/skillsEngine/types';
import { recordComputerUse } from '@/app/lib/server/skillsEngine/engine';

/**
 * POST /api/skills-engine/computer-use
 * { taskId, capability, params, claimedSuccess, durationMs, trace?, afterSkillFailure }
 * Checks what computer use claims to have done and records the verified outcome.
 */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const capability = body.capability as Capability;
  if (!(CAPABILITIES as readonly string[]).includes(capability)) {
    return NextResponse.json({ error: 'Unknown capability.' }, { status: 400 });
  }
  if (typeof body.taskId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(body.taskId)) {
    return NextResponse.json({ error: 'taskId is required.' }, { status: 400 });
  }
  const verdict = await recordComputerUse({
    taskId: body.taskId,
    capability,
    params: body.params && typeof body.params === 'object' ? (body.params as Record<string, unknown>) : {},
    claimedSuccess: body.claimedSuccess === true,
    durationMs: typeof body.durationMs === 'number' ? body.durationMs : 0,
    trace: body.trace,
    afterSkillFailure: body.afterSkillFailure === true,
  });
  return NextResponse.json(verdict);
}
