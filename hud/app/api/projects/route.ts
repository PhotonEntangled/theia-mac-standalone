import { NextRequest, NextResponse } from 'next/server';
import { execFile } from 'child_process';
import {
  createProject,
  getActiveProjectId,
  getProject,
  isProjectId,
  listProjects,
  resolveProject,
  seedDefaultBusinessProjects,
  setActiveProject,
  trashProject,
  updateProject,
  type ProjectPatch,
} from '../../lib/server/projects';

/**
 * Projects live as folders on this machine, beside the other Jarvis server
 * data, so the desktop app, a phone on the network and Jarvis's own tools all
 * see the same thing.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get('id');
  const find = req.nextUrl.searchParams.get('find');
  if (id) {
    const project = getProject(id);
    if (!project) return NextResponse.json({ error: 'That project does not exist.' }, { status: 404 });
    return NextResponse.json({ project });
  }
  if (find !== null) {
    // The voice tool's lookup: a spoken name, or blank for the one in focus.
    const project = resolveProject(find);
    if (!project) {
      return NextResponse.json(
        { error: find ? `No project matches "${find}".` : 'No project is open.', projects: listProjects().map((p) => p.name) },
        { status: 404 },
      );
    }
    return NextResponse.json({ project });
  }
  return NextResponse.json({ projects: listProjects(), activeId: getActiveProjectId() });
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (body?.action === 'seed_businesses') {
    const result = seedDefaultBusinessProjects();
    return NextResponse.json({ created: result.created, projects: result.projects });
  }
  if (!body || typeof body.name !== 'string' || !body.name.trim()) {
    return NextResponse.json({ error: 'A project needs a name.' }, { status: 400 });
  }
  const project = createProject(
    body.name,
    body.description,
    body.who === 'jarvis' ? 'jarvis' : 'user',
    body.business,
  );
  return NextResponse.json({ project });
}

export async function PATCH(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as (ProjectPatch & { id?: unknown; active?: unknown; reveal?: unknown }) | null;
  if (!body || !isProjectId(body.id)) {
    return NextResponse.json({ error: 'That project does not exist.' }, { status: 404 });
  }
  if (body.active === true) setActiveProject(body.id);
  if (body.reveal === true) {
    // Show the project's folder in Finder / Explorer / the file manager.
    const folder = getProject(body.id)?.folder;
    if (!folder) return NextResponse.json({ error: 'That project does not exist.' }, { status: 404 });
    const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer.exe' : 'xdg-open';
    // Explorer exits non-zero even when it worked, so the result is not checked.
    execFile(cmd, [folder], { timeout: 8000 }, () => {});
    return NextResponse.json({ ok: true });
  }
  const result = updateProject(body.id, body);
  if ('error' in result) return NextResponse.json(result, { status: 400 });
  return NextResponse.json({ project: result });
}

/** Moves the project folder to jarvis-projects/.trash; nothing is erased. */
export async function DELETE(req: NextRequest) {
  const id = req.nextUrl.searchParams.get('id') ?? '';
  if (!trashProject(id)) return NextResponse.json({ error: 'That project does not exist.' }, { status: 404 });
  return NextResponse.json({ ok: true });
}
