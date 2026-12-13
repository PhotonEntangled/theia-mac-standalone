import { NextRequest, NextResponse } from 'next/server';
import type { OrganizePlan, OrganizeUndo } from '../../../lib/projects';
import { planOrganize } from '../../../lib/server/projectOrganizer';
import { applyOrganize, getProject, isProjectId, tidyProject, undoOrganize } from '../../../lib/server/projects';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

/**
 * Organizing a project, one step per call (`action`):
 *  - "plan": ask the model what to do. Returns `{ inspect: [paths] }` when it
 *    wants to look at some files first, or `{ plan }` when it has decided.
 *    Send `previews` (path → small image data URL) to answer an inspect.
 *  - "apply": carry out a plan. Returns the project and an `undo` record.
 *  - "undo": put everything back using that record.
 *  - "tidy": only rearrange the cards of one folder (`dir`); no model involved.
 */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || !isProjectId(body.id)) {
    return NextResponse.json({ error: 'That project does not exist.' }, { status: 404 });
  }
  const id = body.id;

  switch (body.action) {
    case 'plan': {
      const project = getProject(id);
      if (!project) return NextResponse.json({ error: 'That project does not exist.' }, { status: 404 });
      const answer = await planOrganize(project, {
        dims: body.dims && typeof body.dims === 'object' ? (body.dims as Record<string, string>) : undefined,
        previews: body.previews && typeof body.previews === 'object' ? (body.previews as Record<string, string>) : undefined,
      });
      if ('error' in answer) return NextResponse.json({ error: answer.error }, { status: answer.status });
      return NextResponse.json(answer);
    }
    case 'apply': {
      if (!body.plan || typeof body.plan !== 'object') return NextResponse.json({ error: 'There is no plan to apply.' }, { status: 400 });
      const result = applyOrganize(id, body.plan as OrganizePlan);
      if ('error' in result) return NextResponse.json(result, { status: 400 });
      return NextResponse.json(result);
    }
    case 'undo': {
      if (!body.undo || typeof body.undo !== 'object') return NextResponse.json({ error: 'There is nothing to undo.' }, { status: 400 });
      const project = undoOrganize(id, body.undo as OrganizeUndo);
      if ('error' in project) return NextResponse.json(project, { status: 400 });
      return NextResponse.json({ project });
    }
    case 'tidy': {
      const project = tidyProject(id, body.dir ?? '', body.who === 'jarvis' ? 'jarvis' : 'user');
      if ('error' in project) return NextResponse.json(project, { status: 400 });
      return NextResponse.json({ project });
    }
    default:
      return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });
  }
}
