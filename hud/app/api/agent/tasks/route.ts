import { NextRequest, NextResponse } from 'next/server';
import { AGENT_INFO, listTasks, startTask, toPublic, waitForTask } from '@/app/lib/server/agent/engine';
import { agentErrorResponse, refuseNonLocal } from '@/app/lib/server/agent/http';

/**
 * POST /api/agent/tasks {task, context?, waitMs?, toolkit?, disabledAbilities?}
 *   Starts a task and waits up to waitMs (max 25s) for it to finish, so short
 *   tasks answer in one call. A longer one comes back with status "running".
 * GET  /api/agent/tasks → this account's recent tasks.
 */

export const dynamic = 'force-dynamic';

const MAX_WAIT_MS = 25_000;

export async function POST(req: NextRequest) {
  const refused = refuseNonLocal(req, true);
  if (refused) return refused;
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: 'Send JSON.' }, { status: 400 });
  }
  const objective = typeof body.task === 'string' ? body.task : '';
  const toolkit = body.toolkit && typeof body.toolkit === 'object' ? (body.toolkit as Record<string, unknown>) : {};
  try {
    const task = await startTask({
      objective,
      context: typeof body.context === 'string' ? body.context : undefined,
      toolkit: {
        shellPathOverride: typeof toolkit.shellPathOverride === 'string' ? toolkit.shellPathOverride : undefined,
        pythonPathOverride: typeof toolkit.pythonPathOverride === 'string' ? toolkit.pythonPathOverride : undefined,
      },
      disabledAbilities: Array.isArray(body.disabledAbilities) ? body.disabledAbilities.filter((n): n is string => typeof n === 'string') : [],
    });
    const waitMs = Math.min(Math.max(Number(body.waitMs) || 0, 0), MAX_WAIT_MS);
    await waitForTask(task.id, waitMs);
    return NextResponse.json({ task: toPublic(task) });
  } catch (err) {
    return agentErrorResponse(err);
  }
}

export async function GET(req: NextRequest) {
  const refused = refuseNonLocal(req);
  if (refused) return refused;
  try {
    const tasks = await listTasks();
    return NextResponse.json({ agent: AGENT_INFO, tasks: tasks.slice(0, 20).map(toPublic) });
  } catch (err) {
    return agentErrorResponse(err);
  }
}
