import fs from 'fs';
import path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { refuseNonLocal } from '@/app/lib/server/agent/http';
import { expandHome, scratchFolder } from '@/app/lib/server/claude/runs';
import { CoderError, coderReady, findResumable, listSessions, startSession, waitForChange } from '@/app/lib/server/coder/sessions';
import { locateFolders, pickFolder } from '@/app/lib/server/coder/locate';
import { listProjects, resolveProject } from '@/app/lib/server/projects';

/**
 * GET  /api/coder → whether the coding agent can run here, and recent sessions.
 * POST /api/coder {action: "start", task, project?, folder?, waitMs?}
 *        Starts the coding agent on a task in a project's folder (or any folder).
 *      {action: "continue", task, session?, waitMs?}
 *        Sends a follow-up to an earlier session, which remembers its work.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_WAIT_MS = 25_000;
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

function fail(err: unknown, where?: { folder?: string; project?: string }): NextResponse {
  if (err instanceof CoderError) {
    return NextResponse.json({ error: err.message, ...(err.unavailable ? { unavailable: err.unavailable, detail: err.detail, ...where } : {}) }, { status: err.status });
  }
  return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
}

const squash = (s: string) => s.toLowerCase().replace(/\b(the|my|project|folder|code|repo)\b/g, ' ').replace(/[^a-z0-9]+/g, '');
const isDir = (p: string) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

/**
 * Code gets changed in the folder this picks, so a loose match is not good
 * enough: the name asked for and the project's name must be the same thing,
 * give or take spacing and filler words ("the open chess project" is OpenChess;
 * "open chess web" is not).
 */
function sameProject(wanted: string, name: string): boolean {
  const a = squash(wanted);
  const b = squash(name);
  return !!a && !!b && a === b;
}

export async function GET(req: NextRequest) {
  const refused = refuseNonLocal(req);
  if (refused) return refused;
  const brief = listSessions().slice(0, 12).map((s) => ({ ...s, feed: s.feed.slice(-8) }));
  return NextResponse.json({ coder: await coderReady(req.nextUrl.searchParams.get('fresh') === '1'), sessions: brief }, { headers: { 'Cache-Control': 'no-store' } });
}

/** A folder for a project that does not exist yet, named after what the user called it. */
function newFolder(called: string): string {
  const safe = called.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '').slice(0, 60) || 'New project';
  const dir = path.join(scratchFolder(), safe);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export async function POST(req: NextRequest) {
  const refused = refuseNonLocal(req, true);
  if (refused) return refused;
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: 'Send JSON.' }, { status: 400 });
  }
  const task = str(body.task);
  const waitMs = Math.min(Math.max(Number(body.waitMs) || 0, 0), MAX_WAIT_MS);
  const where: { folder?: string; project?: string } = {};

  try {
    if (body.action === 'continue') {
      const earlier = findResumable(str(body.session) || undefined);
      if (!earlier) throw new CoderError('There is no earlier coding session to continue. Start one instead.', 404);
      where.folder = earlier.folder;
      where.project = earlier.project;
      const session = await startSession({ task, folder: earlier.folder, project: earlier.project, resume: earlier });
      await waitForChange(session.id, session.rev, waitMs);
      return NextResponse.json({ session });
    }

    // Where to work. A project by name, a folder by path, or just what the user called it:
    // the folder is found by name, so nobody has to recite a path.
    const named = str(body.folder);
    const wanted = str(body.project);
    let foundBy: string | undefined;
    if (named && path.isAbsolute(expandHome(named)) && isDir(expandHome(named))) {
      where.folder = path.resolve(expandHome(named));
    } else if (wanted && path.isAbsolute(expandHome(wanted)) && isDir(expandHome(wanted))) {
      where.folder = path.resolve(expandHome(wanted));
    } else if (!named && !wanted) {
      const open = resolveProject('');
      where.folder = open?.folder ?? scratchFolder();
      where.project = open?.name;
    } else {
      const match = wanted ? resolveProject(wanted) : null;
      if (match && sameProject(wanted, match.name)) {
        where.folder = match.folder;
        where.project = match.name;
      } else {
        const full = named ? expandHome(named) : '';
        const name = named ? path.basename(full) : wanted;
        const matches = locateFolders(name, full && path.isAbsolute(full) ? [path.dirname(full)] : []);
        const pick = pickFolder(matches);
        if (!pick && body.create === true && !matches.length) {
          // Something brand new: there is no folder to find, so make one.
          where.folder = newFolder(name);
          const session = await startSession({ task, folder: where.folder });
          await waitForChange(session.id, session.rev, waitMs);
          return NextResponse.json({ session, created: { name, folder: where.folder } });
        }
        if (!pick) {
          const projects = listProjects().map((p) => p.name);
          return NextResponse.json({
            error: `No folder called "${name}" was found on this computer.`,
            ...(matches.length ? { closest_folders: matches.map((m) => m.path) } : {}),
            ...(projects.length ? { projects } : {}),
            instruction: matches.length
              ? 'Read the user the closest folder names (or check an explicit path on disk with list_directory) and ask which one they mean; then call coding_agent again with that full path as folder.'
              : 'If the user gave an explicit path, verify it on disk with list_directory first before claiming it is missing. Never offer to scaffold fresh over an existing repo and never require Docker Desktop for reading, editing, or unit tests. If the user asked for something brand new that has no folder yet, call coding_agent again with new_project set to true.',
          }, { status: 404 });
        }
        where.folder = pick.path;
        foundBy = name;
      }
    }
    const session = await startSession({ task, folder: where.folder, project: where.project });
    await waitForChange(session.id, session.rev, waitMs);
    return NextResponse.json({ session, ...(foundBy ? { found: { asked: foundBy, folder: where.folder } } : {}) });
  } catch (err) {
    return fail(err, where);
  }
}
