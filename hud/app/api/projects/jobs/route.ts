import { NextRequest, NextResponse } from 'next/server';
import { execFile } from 'child_process';
import fs from 'fs';
import { findMachine } from '../../../lib/machines';
import { APP_LABEL, DEFAULT_SLICERS, MACHINE_APPS, type JobSettings } from '../../../lib/projects';
import { addJob, filePath, isProjectId } from '../../../lib/server/projects';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function run(cmd: string, args: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 8000, windowsHide: true }, (err) => resolve(!err));
  });
}

/**
 * Opens the file in the app that prepares jobs for this machine: PreForm for
 * the Form 4L, xTool Studio for the F1 Ultra, a slicer for the FDM printers.
 * Returns what happened in plain words, and whether anything opened.
 */
async function openForMachine(full: string, machineId: string, isFdm: boolean): Promise<{ opened: boolean; text: string }> {
  const apps = MACHINE_APPS[machineId] ?? (isFdm ? DEFAULT_SLICERS : []);
  const fallback = async (cmd: string, args: string[], alwaysOk = false) => {
    const ok = (await run(cmd, args)) || alwaysOk;
    const missing = apps.length && process.platform === 'darwin' ? `${APP_LABEL[apps[0]] ?? apps[0]} was not found, so it ` : '';
    return ok
      ? { opened: true, text: missing ? `${missing}opened in the default app for this file` : 'Opened in the default app for this file' }
      : { opened: false, text: 'Job saved, but no app on this computer could open the file' };
  };
  if (process.platform === 'darwin') {
    for (const app of apps) {
      if (await run('open', ['-a', app, full])) return { opened: true, text: `Opened in ${APP_LABEL[app] ?? app}` };
    }
    return fallback('open', [full]);
  }
  if (process.platform === 'win32') {
    // Explorer hands the file to whatever Windows has registered for the type.
    // It reports failure even on success, so a launch counts as opened.
    return fallback('explorer.exe', [full], true);
  }
  return fallback('xdg-open', [full]);
}

function cleanSettings(raw: unknown): JobSettings {
  const s = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const num = (v: unknown, min: number, max: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : undefined;
  const out: JobSettings = {};
  const infill = num(s.infill, 0, 100);
  const walls = num(s.walls, 1, 12);
  const layerHeight = num(s.layerHeight, 0.02, 1);
  const copies = num(s.copies, 1, 99);
  const power = num(s.power, 1, 100);
  const speed = num(s.speed, 1, 100000);
  const passes = num(s.passes, 1, 50);
  if (infill !== undefined) out.infill = infill;
  if (walls !== undefined) out.walls = walls;
  if (layerHeight !== undefined) out.layerHeight = layerHeight;
  if (copies !== undefined) out.copies = copies;
  if (power !== undefined) out.power = power;
  if (speed !== undefined) out.speed = speed;
  if (passes !== undefined) out.passes = passes;
  if (typeof s.supports === 'boolean') out.supports = s.supports;
  if (typeof s.material === 'string') out.material = s.material.slice(0, 24);
  return out;
}

/**
 * Sends a project file to a machine: `{ id, file, machineId, settings }`.
 *
 * The job and its settings are recorded on the project. Jarvis cannot slice or
 * upload to a printer by himself yet, so the file is opened in the slicer for
 * the last step; an NC program goes to the CNC page instead, which the client
 * handles from the `handoff` it gets back.
 */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || !isProjectId(body.id) || typeof body.file !== 'string' || typeof body.machineId !== 'string') {
    return NextResponse.json({ error: 'Missing project, file or machine.' }, { status: 400 });
  }
  const machine = findMachine(body.machineId);
  if (!machine) return NextResponse.json({ error: 'That machine is not in the shop.' }, { status: 404 });
  const full = filePath(body.id, body.file);
  if (!full || !fs.existsSync(full)) return NextResponse.json({ error: 'That file does not exist.' }, { status: 404 });

  const settings = cleanSettings(body.settings);
  const isMill = machine.type.includes('CNC');
  const isToolpath = /\.(nc|gcode|tap|ngc)$/i.test(body.file);

  let handoff: string;
  let kind: 'cnc' | 'app' | 'none';
  if (isMill && isToolpath) {
    kind = 'cnc';
    handoff = 'Loaded on the CNC page';
  } else {
    const result = await openForMachine(full, machine.id, machine.type.includes('FDM'));
    kind = result.opened ? 'app' : 'none';
    handoff = result.text;
  }

  const project = addJob(body.id, { file: body.file, machineId: machine.id, machineName: machine.name, settings, handoff });
  if ('error' in project) return NextResponse.json(project, { status: 400 });
  return NextResponse.json({ project, handoff: { kind, text: handoff, path: full } });
}
