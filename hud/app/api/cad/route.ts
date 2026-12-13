import fs from 'fs';
import os from 'os';
import path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { refuseNonLocal } from '@/app/lib/server/agent/http';
import { cadEnv, runCad, setupCad } from '@/app/lib/server/cad/env';
import { addReference, addReferencePicture, findModel, listModels, modelingBrief, placeModel, prepareFolder, labelOf, sessionFolder } from '@/app/lib/server/cad/library';
import { CoderError, startSession, waitForChange } from '@/app/lib/server/coder/sessions';
import { filePath } from '@/app/lib/server/projects';

/**
 * GET  /api/cad → whether the modeling tools are set up here, and the models Jarvis has made.
 * POST /api/cad {action: "setup"}
 *        Starts the one-time download of the modeling tools.
 *      {action: "start", task, name, project?, reference?, waitMs?}
 *        Starts the modeler on a new model, or on an existing one when the name matches.
 *      {action: "measure", name? | file?, part?}
 *        Measures a model or any model file, with no modeling session.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_WAIT_MS = 25_000;
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

const NOT_READY: Record<string, string> = {
  not_installed: 'The modeling tools have not been set up on this computer yet. It is a one-time download of a few hundred megabytes.',
  outdated: 'The modeling tools on this computer are from an older Jarvis and need to be downloaded again.',
  no_toolkit: 'The modeling toolkit is missing from this copy of Jarvis.',
};

function publicEnv() {
  const env = cadEnv();
  return { ready: env.ready, reason: env.reason, versions: env.versions, setup: env.setup };
}

export async function GET(req: NextRequest) {
  const refused = refuseNonLocal(req);
  if (refused) return refused;
  return NextResponse.json({ cad: publicEnv(), models: listModels().slice(0, 60) }, { headers: { 'Cache-Control': 'no-store' } });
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
  const action = str(body.action);

  if (action === 'setup') {
    if (cadEnv().reason === 'no_toolkit') return NextResponse.json({ error: NOT_READY.no_toolkit }, { status: 503 });
    setupCad();
    return NextResponse.json({ cad: publicEnv() });
  }

  const env = cadEnv();
  if (!env.ready) {
    return NextResponse.json({ error: NOT_READY[env.reason ?? 'not_installed'], needs_setup: env.reason !== 'no_toolkit', cad: publicEnv() }, { status: 409 });
  }

  if (action === 'measure') {
    const name = str(body.name);
    const file = str(body.file);
    const part = str(body.part);
    let target = '';
    if (file) {
      // A file in a project ("models/x/out/print/lid.stl" with its project), or a path under the home folder.
      const inProject = str(body.projectId) ? filePath(str(body.projectId), file) : null;
      const full = inProject ?? path.resolve(file.startsWith('~') ? path.join(os.homedir(), file.slice(1)) : file);
      const home = path.resolve(os.homedir());
      if (!inProject && !full.startsWith(home + path.sep)) return NextResponse.json({ error: 'Only files inside the home folder can be measured.' }, { status: 400 });
      if (!fs.existsSync(full)) return NextResponse.json({ error: `There is no file at ${file}.` }, { status: 404 });
      target = full;
    } else if (name) {
      const found = findModel(name);
      if (!found.model) {
        return NextResponse.json({ error: `No model called "${name}".`, models: (found.close.length ? found.close : listModels()).slice(0, 20).map((m) => m.name) }, { status: 404 });
      }
      target = found.model.folder;
    } else {
      return NextResponse.json({ error: 'Say which model (name) or which file to measure.' }, { status: 400 });
    }
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-measure-'));
    try {
      const args = ['inspect', target, '--out', scratch, ...(part ? ['--part', part] : [])];
      const result = await runCad(env, scratch, args);
      if (result.code !== 0) return NextResponse.json({ error: result.out.slice(-600) || 'It could not be measured.' }, { status: 422 });
      const json = fs.readdirSync(scratch).find((f) => f.endsWith('.json'));
      const measured = json ? JSON.parse(fs.readFileSync(path.join(scratch, json), 'utf8')) : null;
      return NextResponse.json({ measured });
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  }

  if (action !== 'start') return NextResponse.json({ error: `Unknown action "${action}". Use setup, start or measure.` }, { status: 400 });

  const task = str(body.task);
  if (!task) return NextResponse.json({ error: 'Say what to model.' }, { status: 400 });
  const placed = placeModel(str(body.name) || task.split(/\s+/).slice(0, 5).join(' '), str(body.project));
  if ('error' in placed) return NextResponse.json(placed, { status: 404 });
  const { model } = placed;

  const references: string[] = [];
  const unviewable: string[] = [];
  for (const source of Array.isArray(body.reference) ? body.reference : body.reference ? [body.reference] : []) {
    const added = addReference(model, str(source));
    if ('error' in added) return NextResponse.json({ error: added.error }, { status: 400 });
    if (added.unviewable) unviewable.push(added.name);
    references.push(added.name);
  }
  // Pictures the window has already turned into PNG, because they were in a format the modeler cannot open.
  for (const picture of Array.isArray(body.referencePictures) ? body.referencePictures : []) {
    const item = picture as { name?: unknown; dataUrl?: unknown } | null;
    if (!item || typeof item.name !== 'string' || typeof item.dataUrl !== 'string') continue;
    const added = addReferencePicture(model, item.name, item.dataUrl);
    if ('error' in added) return NextResponse.json({ error: added.error }, { status: 400 });
    references.push(added.name);
  }
  if (unviewable.length) {
    return NextResponse.json(
      { error: `The modeler cannot open ${unviewable.join(', ')}. Save ${unviewable.length === 1 ? 'it' : 'them'} as PNG or JPEG and try again.` },
      { status: 400 },
    );
  }
  prepareFolder(model, env);

  try {
    const session = await startSession({
      task,
      folder: sessionFolder(model),
      project: model.project,
      kind: 'cad',
      title: labelOf(model),
      rules: modelingBrief(model, env, references),
    });
    await waitForChange(session.id, session.rev, Math.min(Math.max(Number(body.waitMs) || 0, 0), MAX_WAIT_MS));
    return NextResponse.json({ session, model, created: placed.created, createdProject: placed.createdProject });
  } catch (err) {
    if (err instanceof CoderError) {
      return NextResponse.json({ error: err.message, ...(err.unavailable ? { unavailable: err.unavailable, detail: err.detail } : {}) }, { status: err.status });
    }
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
