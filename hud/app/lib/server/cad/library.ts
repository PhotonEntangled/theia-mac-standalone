import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createProject, getProject, listProjects, resolveProject } from '../projects';
import type { CadEnv } from './env';

/**
 * Where Jarvis keeps the 3D models he designs.
 *
 * A model lives in a project, laid out for the person opening the project
 * rather than for the modeler: the assembly, the print files and the pictures
 * are the first things there, and the workings are in one `source` folder.
 *
 *   <model>/<name>.step, <name>.glb   the whole assembly
 *   <model>/print/                    an STL per printed part
 *   <model>/parts/                    a STEP per printed part
 *   <model>/renders/                  pictures
 *   <model>/MODEL.md                  what was asked for and decided
 *   <model>/source/                   model.py, parameters, report, reference files, scratch
 *
 * <model> is the project's own folder when the project is about that one
 * thing (the usual case: "design me a can dispenser" makes a project, and the
 * model is the project). A second model in a project, or a model added to a
 * project about something else, gets one folder named after it at the top of
 * the project. There is no `models` folder.
 *
 * Models made before this layout (model.py at the top of its folder with out/
 * and renders/ inside, usually under models/<name>/) are still found and still
 * build where they are.
 */

export const MODELS_DIR = 'models';
const MAX_REFERENCE_BYTES = 300 * 1024 * 1024;
const REFERENCE_TYPES = new Set(['stl', 'obj', '3mf', 'step', 'stp', 'brep', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'heic', 'heif', 'bmp', 'tif', 'tiff', 'pdf', 'txt', 'md', 'csv', 'json', 'dxf', 'svg']);
/** Pictures that have to be turned into PNG before the modeler can look at them. */
const CONVERTIBLE = new Set(['avif', 'heic', 'heif', 'bmp', 'tif', 'tiff', 'webp', 'gif']);
export const isPicture = (name: string) => /\.(png|jpe?g|webp|gif)$/i.test(name);

const SOURCE = 'source';

export interface CadModel {
  name: string;
  project: string;
  projectId: string;
  /** Where model.py is: the model's source folder. */
  folder: string;
  /** The model's folder as the user sees it. For a model that is the whole project, the project's folder. */
  home: string;
  projectFolder: string;
  /** `home` inside the project, with forward slashes; '' when the model is the project. */
  rel: string;
  /** True for the current layout (source/ inside the model's folder); false for models made before it. */
  tidy: boolean;
  hasSource: boolean;
  status?: 'passed' | 'failed';
  size?: number[];
  parts?: number;
  problems?: number;
  /** The viewer file and the main picture, as paths inside the project. */
  glb?: string;
  picture?: string;
  updatedAt?: number;
}

export const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
const squash = (text: string) => text.toLowerCase().replace(/\b(the|my|a|an|model|part|design|3d|cad)\b/g, ' ').replace(/[^a-z0-9]+/g, '');
const isFile = (p: string) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const isDir = (p: string) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const inProject = (rel: string, file: string) => (rel ? `${rel}/${file}` : file);
/** A source folder counts as a model once it has a model.py, or the marker left when the folder was made for one. */
const isSource = (dir: string) => isFile(path.join(dir, 'model.py')) || fs.existsSync(path.join(dir, '.model'));

interface ProjectRef { id: string; name: string; folder: string }

function readModel(project: ProjectRef, home: string, source: string, name: string): CadModel {
  const tidy = source !== home;
  const rel = path.relative(project.folder, home).split(path.sep).join('/');
  const model: CadModel = {
    name, project: project.name, projectId: project.id, folder: source, home, projectFolder: project.folder, rel, tidy,
    hasSource: isFile(path.join(source, 'model.py')),
  };
  try {
    const file = tidy ? path.join(source, 'report.json') : path.join(home, 'out', 'report.json');
    const report = JSON.parse(fs.readFileSync(file, 'utf8')) as { status?: string; overall_size?: number[]; parts?: unknown[]; problems?: unknown[]; files?: string[] };
    model.status = report.status === 'passed' ? 'passed' : 'failed';
    model.size = report.overall_size ?? undefined;
    model.parts = report.parts?.length;
    model.problems = report.problems?.length;
    model.updatedAt = fs.statSync(file).mtimeMs;
    const glb = report.files?.find((f) => f.endsWith('.glb'));
    if (glb && isFile(path.join(home, glb))) model.glb = inProject(rel, glb);
  } catch { /* never built */ }
  // The presentation picture when the build drew one; the checking sheet otherwise (models built before there was one).
  if (isFile(path.join(home, 'renders', 'hero.png'))) model.picture = inProject(rel, 'renders/hero.png');
  else if (isFile(path.join(home, 'renders', 'assembly.png'))) model.picture = inProject(rel, 'renders/assembly.png');
  return model;
}

/** Every model in one project, in the current layout and the older ones. */
function modelsIn(project: ProjectRef): CadModel[] {
  const out: CadModel[] = [];
  const root = project.folder;
  const dirs = (dir: string) => {
    try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name); } catch { return []; }
  };
  if (isSource(path.join(root, SOURCE))) out.push(readModel(project, root, path.join(root, SOURCE), project.id));
  else if (isFile(path.join(root, 'model.py'))) out.push(readModel(project, root, root, project.id));
  for (const name of dirs(root)) {
    if (name === SOURCE || name === MODELS_DIR) continue;
    const home = path.join(root, name);
    if (isSource(path.join(home, SOURCE))) out.push(readModel(project, home, path.join(home, SOURCE), name));
    else if (isFile(path.join(home, 'model.py'))) out.push(readModel(project, home, home, name));
  }
  for (const name of dirs(path.join(root, MODELS_DIR))) {
    const home = path.join(root, MODELS_DIR, name);
    if (isFile(path.join(home, 'model.py'))) out.push(readModel(project, home, home, name));
  }
  return out;
}

export function listModels(): CadModel[] {
  const out: CadModel[] = [];
  for (const p of listProjects()) {
    const project = getProject(p.id);
    if (project) out.push(...modelsIn(project));
  }
  return out.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

/** The names a model answers to: its own, and its project's when it is the whole project. */
const names = (m: CadModel) => [m.name, m.rel === '' ? m.project : ''].map(squash).filter(Boolean);

/** The model the user means by a name, if exactly one fits. A model's source gets edited, so a loose match is not enough. */
export function findModel(wanted: string, projectId?: string): { model: CadModel | null; close: CadModel[] } {
  const want = squash(wanted);
  if (!want) return { model: null, close: [] };
  const all = listModels().filter((m) => !projectId || m.projectId === projectId);
  const exact = all.filter((m) => names(m).includes(want));
  if (exact.length === 1) return { model: exact[0], close: [] };
  if (exact.length > 1) return { model: null, close: exact };
  const close = all.filter((m) => names(m).some((n) => n.includes(want) || want.includes(n)));
  return { model: close.length === 1 ? close[0] : null, close: close.length === 1 ? [] : close };
}

export interface Placement {
  model: CadModel;
  created: boolean;
  createdProject: boolean;
}

/**
 * The folder for a piece of modeling work: an existing model when the name
 * matches one, otherwise a new folder in the named project, the open project,
 * or a new project named after the model.
 */
export function placeModel(nameInput: string, projectInput: string): Placement | { error: string; models?: string[] } {
  const name = nameInput.trim();
  if (!slug(name)) return { error: 'Give the model a name.' };
  let project = projectInput ? resolveProject(projectInput) : null;
  if (projectInput && !project) return { error: `There is no project called "${projectInput}".` };

  const found = findModel(name, project?.id);
  if (found.model) return { model: found.model, created: false, createdProject: false };
  if (found.close.length) {
    return { error: `More than one model could be "${name}".`, models: found.close.map((m) => `${m.name} (in ${m.project})`) };
  }

  let createdProject = false;
  project ??= resolveProject('');
  if (!project) {
    project = createProject(name, 'A design Jarvis modeled.', 'jarvis');
    createdProject = true;
  }
  // The model is the project when the project was made for it or is named for it, and has no model of its own yet.
  // Otherwise it gets one folder, named after it, at the top of the project.
  const isTheProject = !modelsIn(project).some((m) => m.rel === '')
    && (createdProject || squash(project.name) === squash(name) || squash(project.id) === squash(name));
  const home = isTheProject ? project.folder : path.join(project.folder, slug(name));
  const source = path.join(home, SOURCE);
  if (!isTheProject && fs.existsSync(home) && !isDir(source)) {
    return { error: `The project "${project.name}" already has a folder called "${slug(name)}" that is not a model. Give the model another name.` };
  }
  if (isTheProject && isDir(source) && !isSource(source)) {
    return { error: `The project "${project.name}" already has a folder called "source" that is not a model's. Give the model another name so it gets a folder of its own.` };
  }
  fs.mkdirSync(source, { recursive: true });
  // Marks the folder as a model before there is a model.py, so a session that is stopped early is still found again.
  try { fs.writeFileSync(path.join(source, '.model'), ''); } catch { /* found by its model.py later */ }
  return { model: readModel(project, home, source, isTheProject ? project.id : slug(name)), created: true, createdProject };
}

/** Where the engine works on a model: the model's own folder, so the build can put its files beside source/. */
export const sessionFolder = (model: CadModel) => model.home;

/** What the model is called to a person: the project's name when the model is the whole project. */
export const labelOf = (model: CadModel) => (model.rel === '' ? model.project : model.name);

/** Gives a model folder what every session expects to find: the notebook, and somewhere for files the user handed over. */
export function prepareFolder(model: CadModel, env: CadEnv): void {
  fs.mkdirSync(path.join(model.folder, 'reference'), { recursive: true });
  const notes = path.join(model.home, 'MODEL.md');
  if (!fs.existsSync(notes) && env.toolkit) {
    try {
      const template = fs.readFileSync(path.join(env.toolkit, 'template', 'MODEL.md'), 'utf8');
      fs.writeFileSync(notes, template.replace('(name of the model)', labelOf(model)));
    } catch { /* the modeler writes it instead */ }
  }
}

function expandHome(p: string): string {
  return p === '~' || p.startsWith('~/') || p.startsWith('~\\') ? path.join(os.homedir(), p.slice(1)) : p;
}

const inside = (child: string, parent: string) => child === parent || child.startsWith(parent + path.sep);

const projectFolderOf = (model: CadModel) => model.projectFolder;

/** Top-level folders that hold what the modeler made, not what the user put in the project. */
const MADE = new Set([MODELS_DIR, SOURCE, 'renders', 'parts', 'print', 'out']);

/** Every file in the project with this name, leaving out what the modeler itself made. */
function findByName(root: string, wanted: string, depth = 0, out: string[] = []): string[] {
  if (depth > 6 || out.length > 1) return out;
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      if (depth === 0 && MADE.has(entry.name)) continue;
      findByName(full, wanted, depth + 1, out);
    } else if (entry.name.toLowerCase() === wanted) out.push(full);
  }
  return out;
}

/**
 * Where a reference the user named actually is. Jarvis may give a full path,
 * a path from the home folder, a path inside the project ("photos/front.jpg",
 * the way the Projects page lists it) or just a file name that is in the
 * project somewhere.
 */
function locateReference(model: CadModel, source: string): { full: string } | { error: string } {
  const given = source.trim();
  if (!given) return { error: 'No reference file was named.' };
  const home = path.resolve(os.homedir());
  const project = projectFolderOf(model);
  const isFile = (p: string) => { try { return fs.statSync(p).isFile(); } catch { return false; } };

  if (path.isAbsolute(given) || given.startsWith('~')) {
    const full = path.resolve(expandHome(given));
    if (!inside(full, home) && !inside(full, project)) return { error: 'Only files inside the home folder or the project can be used as a reference.' };
    return isFile(full) ? { full } : { error: `There is no file at ${given}.` };
  }
  const inProject = path.resolve(project, given);
  if (inside(inProject, project) && isFile(inProject)) return { full: inProject };
  const named = findByName(project, path.basename(given).toLowerCase());
  if (named.length === 1) return { full: named[0] };
  if (named.length > 1) return { error: `More than one file in the project is called ${path.basename(given)}. Give its path inside the project.` };
  const fromHome = path.resolve(home, given);
  if (inside(fromHome, home) && isFile(fromHome)) return { full: fromHome };
  return { error: `There is no file called ${given} in the "${model.project}" project. Use project_command "look" to see the paths of its files.` };
}

/** Turns a picture the modeler cannot open into a PNG, where this computer can do that itself. */
function toPng(source: string, dest: string): boolean {
  if (process.platform !== 'darwin') return false;
  try {
    execFileSync('/usr/bin/sips', ['-s', 'format', 'png', source, '--out', dest], { timeout: 30_000, stdio: 'ignore' });
    return fs.existsSync(dest);
  } catch {
    return false;
  }
}

const safeName = (name: string) => name.replace(/[^\w.\- ]+/g, '_');

/** Saves a picture the window has already turned into a PNG (see lib/imagePrep) as a reference. */
export function addReferencePicture(model: CadModel, name: string, dataUrl: string): { name: string } | { error: string } {
  const match = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!match || dataUrl.length > 40_000_000) return { error: `${name} could not be used as a reference picture.` };
  const dir = path.join(model.folder, 'reference');
  fs.mkdirSync(dir, { recursive: true });
  const file = safeName(path.basename(name)).replace(/\.[A-Za-z0-9]+$/, '') + (match[1] === 'png' ? '.png' : '.jpg');
  fs.writeFileSync(path.join(dir, file), Buffer.from(match[2], 'base64'));
  return { name: file };
}

/**
 * Copies a file the user pointed at (an STL to remake, a photo, a datasheet)
 * into the model's reference folder, where the modeler can read it. Only files
 * under the home folder or in the project, and only kinds a model could need.
 * A picture in a format the modeler's viewer cannot open is turned into a PNG.
 */
export function addReference(model: CadModel, source: string): { name: string; unviewable?: boolean } | { error: string } {
  const located = locateReference(model, source);
  if ('error' in located) return located;
  const full = located.full;
  let stat: fs.Stats;
  try { stat = fs.statSync(full); } catch { return { error: `There is no file at ${source}.` }; }
  if (!stat.isFile()) return { error: `${source} is a folder, not a file.` };
  if (stat.size > MAX_REFERENCE_BYTES) return { error: 'That file is too large to use as a reference.' };
  const ext = path.extname(full).slice(1).toLowerCase();
  if (!REFERENCE_TYPES.has(ext)) return { error: `A .${ext} file cannot be used as a reference. Models are .stl, .3mf, .obj or .step.` };
  const dir = path.join(model.folder, 'reference');
  fs.mkdirSync(dir, { recursive: true });
  const name = safeName(path.basename(full));
  if (CONVERTIBLE.has(ext)) {
    const png = `${name.replace(/(\.[A-Za-z0-9]{1,5})+$/, '')}.png`;
    if (toPng(full, path.join(dir, png))) return { name: png };
  }
  const dest = path.join(dir, name);
  if (path.resolve(dest) !== full) fs.copyFileSync(full, dest);
  // Kept either way, but said plainly when the modeler will not be able to open it.
  // WebP and GIF usually open as they are; the rest do not.
  const unviewable = CONVERTIBLE.has(ext) && ext !== 'webp' && ext !== 'gif';
  return { name, ...(unviewable ? { unviewable: true } : {}) };
}

/** How the modeler is told about what the user handed over: pictures are looked at, model files are measured. */
function referenceLines(references: string[], cad: string, at: string): string[] {
  const pictures = references.filter(isPicture);
  const others = references.filter((r) => !isPicture(r));
  const lines: string[] = [];
  if (pictures.length) {
    lines.push(
      `The user gave ${pictures.length === 1 ? 'a reference picture' : `${pictures.length} reference pictures`} of what this should be: ${pictures.map((r) => `${at}${r}`).join(', ')}. ` +
      'Before designing anything, open each one with your image viewer and look at it. Write what you see into MODEL.md as requirements: the overall form and proportions, every distinct part and where it sits, how the parts join, colours and finishes. ' +
      'The model has to be recognisably the thing in the pictures. Pictures carry no dimensions, so choose sensible sizes and record them under Decisions. ' +
      'When the build draws renders/hero.png, put it beside the reference pictures and fix what does not match.',
    );
  }
  if (others.length) {
    lines.push(`The user handed over: ${others.map((r) => `${at}${r}`).join(', ')}. Start by inspecting ${others.length === 1 ? 'it' : 'them'} ("${cad} inspect" for a model file).`);
  }
  return lines;
}

/** What the modeler is told at the start of a session, ahead of the task itself. */
export function modelingBrief(model: CadModel, env: CadEnv, references: string[]): string {
  const win = process.platform === 'win32';
  const cad = model.tidy ? (win ? 'source\\cad.cmd' : 'source/cad') : (win ? 'cad.cmd' : './cad');
  const guide = env.toolkit ? path.join(env.toolkit, 'jarvis_cad', 'GUIDE.md') : 'GUIDE.md';
  return [
    'You are the modeler inside Jarvis, a desktop assistant: you are a product designer and mechanical engineer who designs real, printable things as parametric CAD. What you hand over must both fit together and look like a finished product someone would want on their desk, not a test rig. The user is watching your steps on screen and hears a spoken summary at the end, but is not typing to you, so you cannot ask questions: decide, and write each decision down.',
    `You are in the folder of one model, "${labelOf(model)}", inside the user's project. They open this folder to see the result, so what is in it matters.`,
    model.tidy
      ? `Keep the folder to the shape the guide gives: your workings (model.py, parameters, reference files, and a work folder for your own checks and scratch) all live in "source"; the build puts the assembly, print/, parts/ and renders/ beside it, with MODEL.md. Create nothing else at the top level, and no "out" or "models" folder anywhere.${model.rel === '' ? ' The folder is the project itself, so it may also hold the user\'s own files: leave those exactly as they are.' : ''}`
      : 'This model was made before the current layout: model.py is at the top of this folder with out/ and renders/ inside. Work with it as it is.',
    `Before anything else, read the guide in full: ${guide}. It is how modeling is done here, and its loop (write down the requirements, design the mechanism and the form, block it out and look, detail, build, look at the pictures, fix) is not optional.`,
    model.hasSource
      ? `This model already exists. Read MODEL.md and ${model.tidy ? 'source/' : ''}model.py first, change the source, and keep it parametric. Do not start over unless the task says to.`
      : `This model is new. "${cad} new ." writes a starter model.py to replace; MODEL.md is waiting to be filled in.`,
    ...referenceLines(references, cad, model.tidy ? 'source/reference/' : 'reference/'),
    `The tools are "${cad} <command>" from this folder: build, set, params, inspect, section, gap, compare, render. They are already installed; do not install anything, and nothing needs the internet.`,
    `The work is finished only when "${cad} build" prints BUILD PASSED and you have looked at renders/hero.png, renders/hero_cut.png and a section through wherever parts meet yourself, and hero.png passes the guide's "Looking" questions: one enclosed object, the mechanism hidden, every word of the request visible. If you run out of road before that, say plainly what is still failing.`,
    'Finish with the short spoken report the guide describes.',
  ].filter(Boolean).join('\n');
}
