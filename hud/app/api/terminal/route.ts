import path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { refuseNonLocal } from '@/app/lib/server/agent/http';
import { expandHome } from '@/app/lib/server/claude/runs';
import { listProjects, resolveProject } from '@/app/lib/server/projects';
import { openTerminal } from '@/app/lib/server/terminal';

/**
 * POST /api/terminal {folder?, project?, command?}
 *   Opens a terminal window on this computer: in a full folder path, in a
 *   Jarvis project's folder, or in the home folder; with a command already
 *   running in it when one is given.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

export async function POST(req: NextRequest) {
  const refused = refuseNonLocal(req, true);
  if (refused) return refused;
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: 'Send JSON.' }, { status: 400 });
  }
  let folder: string | undefined;
  let project: string | undefined;
  const named = str(body.folder);
  const wanted = str(body.project);
  if (named) {
    const full = expandHome(named);
    if (!path.isAbsolute(full)) return NextResponse.json({ error: 'Give the folder as a full path.' }, { status: 400 });
    folder = full;
  } else if (wanted) {
    const found = resolveProject(wanted);
    if (!found) {
      const names = listProjects().map((p) => p.name);
      return NextResponse.json(
        { error: `No project matches "${wanted}". ${names.length ? `The projects are: ${names.join(', ')}.` : 'There are no projects yet.'}` },
        { status: 404 },
      );
    }
    folder = found.folder;
    project = found.name;
  }
  const result = await openTerminal({ folder, command: str(body.command) || undefined });
  return NextResponse.json({ ...result, project }, { status: result.ok ? 200 : 500 });
}
