import fs from 'fs';
import os from 'os';
import path from 'path';
import { resolveJarvisDataDir } from './dataDir';
import {
  DEFAULT_SIZE,
  FOLDER_SIZE,
  PROJECT_STATUSES,
  baseOf,
  dirOf,
  extOf,
  findFreeNear,
  findFreeSpot,
  joinPath,
  kindOf,
  siblingBoxes,
  tidyLayout,
  type BusinessPodMode,
  type ItemBox,
  type OrganizePlan,
  type OrganizeUndo,
  type PathMove,
  type Project,
  type ProjectActivity,
  type ProjectBusinessBinding,
  type ProjectFile,
  type ProjectFolder,
  type ProjectJob,
  type ProjectMeta,
  type ProjectStatus,
  type ProjectSummary,
  type ProjectTask,
} from '../projects';

/**
 * Project folders on disk. Nothing here deletes for good: a removed project,
 * folder or file is moved to jarvis-projects/.trash so a mistaken "delete" (by
 * a person or by Jarvis) can be undone by hand.
 *
 * Everything inside a project is addressed by its path relative to the project
 * folder, with forward slashes ("parts/bracket.stl").
 */

const META_FILE = '.jarvis-project.json';
const STATE_FILE = '.state.json';
const TRASH_DIR = '.trash';
const MAX_ACTIVITY = 60;
const MAX_JOBS = 40;
const MAX_DEPTH = 6;
const MAX_ENTRIES = 3000;
/** Folders that are never worth showing if someone drops a code checkout in. */
const SKIP_DIRS = new Set(['node_modules', '__pycache__']);
export const MAX_FILE_BYTES = 300 * 1024 * 1024;

export function projectsRoot(): string {
  return path.join(resolveJarvisDataDir(), 'jarvis-projects');
}

export function isProjectId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(id);
}

function projectDir(id: string): string {
  return path.join(projectsRoot(), id);
}

function metaPath(id: string): string {
  return path.join(projectDir(id), META_FILE);
}

function writeJsonAtomic(file: string, value: unknown): void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf-8');
  fs.renameSync(tmp, file);
}

function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
}

export function cleanName(value: unknown, fallback = 'Untitled project'): string {
  const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  return (name || fallback).slice(0, 80);
}

/**
 * A safe name for one file or folder: no separators, no hidden names, nothing
 * the filesystem rejects. Returns null when nothing usable is left.
 */
export function cleanFileName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  let name = value.replace(/\\/g, '/').split('/').pop() ?? '';
  name = Array.from(name)
    .filter((ch) => ch.charCodeAt(0) >= 32 && !'<>:"|?*'.includes(ch))
    .join('')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '');
  if (!name) return null;
  if (name.length > 120) {
    const ext = extOf(name);
    name = `${name.slice(0, 110 - ext.length)}${ext ? `.${ext}` : ''}`;
  }
  return name;
}

/**
 * A safe path inside a project. Every part must already be a clean name: a
 * part that is hidden, "..", or contains anything the filesystem rejects makes
 * the whole path unusable (null), so nothing can climb out of the project
 * folder. "" is the project's top level.
 */
export function cleanRelPath(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const parts = value.replace(/\\/g, '/').split('/').filter((p) => p !== '' && p !== '.');
  if (parts.length > MAX_DEPTH + 1) return null;
  for (const part of parts) {
    if (cleanFileName(part) !== part) return null;
  }
  return parts.join('/');
}

/**
 * Like cleanRelPath, but repairs each part instead of refusing, for names
 * that arrive from outside (an upload, a dropped folder, the voice tool).
 */
function repairRelPath(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const parts = value.replace(/\\/g, '/').split('/').filter((p) => p !== '' && p !== '.');
  if (!parts.length || parts.length > MAX_DEPTH + 1) return null;
  const out: string[] = [];
  for (const part of parts) {
    // A hidden or ".." part is dropped outright rather than renamed into something visible.
    if (part.startsWith('.')) return null;
    const clean = cleanFileName(part);
    if (!clean) return null;
    out.push(clean);
  }
  return out.join('/');
}

/** Absolute path for something in a project, or null if the path is not safe. */
export function filePath(id: string, rel: string): string | null {
  if (!isProjectId(id)) return null;
  const clean = cleanRelPath(rel);
  if (!clean || clean !== rel) return null;
  const root = projectDir(id);
  const full = path.join(root, ...clean.split('/'));
  if (!full.startsWith(root + path.sep)) return null;
  return full;
}

function abs(id: string, rel: string): string {
  return rel ? path.join(projectDir(id), ...rel.split('/')) : projectDir(id);
}

function uniqueIn(dirAbs: string, name: string, taken?: Set<string>): string {
  const exists = (n: string) => fs.existsSync(path.join(dirAbs, n)) || !!taken?.has(n.toLowerCase());
  if (!exists(name)) return name;
  const ext = extOf(name);
  const stem = ext ? name.slice(0, -(ext.length + 1)) : name;
  for (let i = 2; i < 500; i++) {
    const next = `${stem} (${i})${ext ? `.${ext}` : ''}`;
    if (!exists(next)) return next;
  }
  return `${stem}-${Date.now()}${ext ? `.${ext}` : ''}`;
}

/** Every file and folder in the project, at any depth. */
function walk(id: string): { files: ProjectFile[]; folders: ProjectFolder[] } {
  const files: ProjectFile[] = [];
  const folders: ProjectFolder[] = [];
  let seen = 0;

  const visit = (rel: string, depth: number): { count: number; covers: string[] } => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(abs(id, rel), { withFileTypes: true });
    } catch {
      return { count: 0, covers: [] };
    }
    let count = 0;
    const covers: string[] = [];
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith('.') || entry.name.endsWith('.tmp') || seen >= MAX_ENTRIES) continue;
      if (cleanFileName(entry.name) !== entry.name) continue;
      const child = joinPath(rel, entry.name);
      if (entry.isDirectory()) {
        if (depth >= MAX_DEPTH || SKIP_DIRS.has(entry.name)) continue;
        seen++;
        const inner = visit(child, depth + 1);
        folders.push({ path: child, dir: rel, name: entry.name, count: inner.count, covers: inner.covers.slice(0, 3) });
        count += inner.count;
        for (const c of inner.covers) if (covers.length < 3) covers.push(c);
      } else if (entry.isFile()) {
        try {
          const stat = fs.statSync(abs(id, child));
          seen++;
          const kind = kindOf(entry.name);
          files.push({ path: child, dir: rel, name: entry.name, ext: extOf(entry.name), kind, size: stat.size, mtime: stat.mtimeMs });
          count++;
          if (kind === 'image' && covers.length < 3) covers.push(child);
        } catch { /* vanished between readdir and stat */ }
      }
    }
    return { count, covers };
  };

  visit('', 0);
  files.sort((a, b) => a.path.localeCompare(b.path));
  folders.sort((a, b) => a.path.localeCompare(b.path));
  return { files, folders };
}

function sanitizeBox(value: unknown): ItemBox | null {
  if (!value || typeof value !== 'object') return null;
  const b = value as Record<string, unknown>;
  const n = (v: unknown, min: number, max: number) => {
    const x = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(x) ? Math.min(max, Math.max(min, Math.round(x))) : null;
  };
  const x = n(b.x, -20000, 40000);
  const y = n(b.y, -20000, 40000);
  const w = n(b.w, 100, 1600);
  const h = n(b.h, 100, 1600);
  if (x === null || y === null || w === null || h === null) return null;
  return { x, y, w, h };
}

function sanitizeLayout(value: unknown): Record<string, ItemBox> {
  const layout: Record<string, ItemBox> = {};
  if (!value || typeof value !== 'object') return layout;
  for (const [key, box] of Object.entries(value as Record<string, unknown>)) {
    const clean = sanitizeBox(box);
    if (clean && key && cleanRelPath(key) === key) layout[key] = clean;
  }
  return layout;
}

function sanitizeTasks(value: unknown): ProjectTask[] {
  if (!Array.isArray(value)) return [];
  const out: ProjectTask[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const t = raw as Record<string, unknown>;
    const text = typeof t.text === 'string' ? t.text.trim().slice(0, 300) : '';
    if (!text) continue;
    out.push({
      id: typeof t.id === 'string' && t.id ? t.id.slice(0, 40) : crypto.randomUUID(),
      text,
      done: t.done === true,
      createdAt: typeof t.createdAt === 'number' ? t.createdAt : Date.now(),
      ...(typeof t.doneAt === 'number' ? { doneAt: t.doneAt } : {}),
    });
  }
  return out.slice(0, 200);
}

const BUSINESS_MODES = new Set<BusinessPodMode>(['debby', 'nz-tradies', 'kurzgesagt', 'dark-factory']);

function sanitizeBusinessBinding(value: unknown): ProjectBusinessBinding | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  const mode = typeof raw.mode === 'string' && BUSINESS_MODES.has(raw.mode as BusinessPodMode)
    ? (raw.mode as BusinessPodMode)
    : null;
  if (!mode) return undefined;
  const vaultFolder = typeof raw.vaultFolder === 'string' ? raw.vaultFolder.trim().slice(0, 120) : '';
  const podLabel = typeof raw.podLabel === 'string' ? raw.podLabel.trim().slice(0, 80) : '';
  if (!vaultFolder || !podLabel) return undefined;
  const specialistIds = Array.isArray(raw.specialistIds)
    ? raw.specialistIds
        .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        .map((s) => s.trim().slice(0, 64))
        .slice(0, 12)
    : [];
  const description = typeof raw.description === 'string' && raw.description.trim()
    ? raw.description.trim().slice(0, 400)
    : undefined;
  return {
    mode,
    vaultFolder,
    podLabel,
    specialistIds,
    ...(description ? { description } : {}),
  };
}

function readMeta(id: string): ProjectMeta | null {
  try {
    const raw = JSON.parse(fs.readFileSync(metaPath(id), 'utf-8')) as Partial<ProjectMeta>;
    const business = sanitizeBusinessBinding(raw.business);
    return {
      id,
      name: cleanName(raw.name, id),
      description: typeof raw.description === 'string' ? raw.description.slice(0, 600) : '',
      status: PROJECT_STATUSES.includes(raw.status as ProjectStatus) ? (raw.status as ProjectStatus) : 'active',
      createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : Date.now(),
      updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now(),
      layout: sanitizeLayout(raw.layout),
      tasks: sanitizeTasks(raw.tasks),
      notes: typeof raw.notes === 'string' ? raw.notes.slice(0, 20000) : '',
      jobs: Array.isArray(raw.jobs) ? (raw.jobs as ProjectJob[]).slice(0, MAX_JOBS) : [],
      activity: Array.isArray(raw.activity) ? (raw.activity as ProjectActivity[]).slice(0, MAX_ACTIVITY) : [],
      ...(business ? { business } : {}),
    };
  } catch {
    return null;
  }
}

function writeMeta(meta: ProjectMeta): void {
  fs.mkdirSync(projectDir(meta.id), { recursive: true });
  writeJsonAtomic(metaPath(meta.id), meta);
}

function log(meta: ProjectMeta, who: ProjectActivity['who'], text: string): void {
  meta.activity = [{ at: Date.now(), who, text: text.slice(0, 200) }, ...meta.activity].slice(0, MAX_ACTIVITY);
  meta.updatedAt = Date.now();
}

/**
 * Lines the layout up with what is really in the folder: anything new on disk
 * (dropped in by Finder, a shell command, or Jarvis) gets a free spot beside
 * its neighbours, and entries whose file is gone are dropped.
 */
function reconcile(meta: ProjectMeta, files: ProjectFile[], folders: ProjectFolder[], quiet = false): boolean {
  let changed = false;
  const present = new Set<string>([...files.map((f) => f.path), ...folders.map((f) => f.path)]);
  for (const key of Object.keys(meta.layout)) {
    if (!present.has(key)) { delete meta.layout[key]; changed = true; }
  }
  let appeared = 0;
  let lastName = '';
  const place = (key: string, dir: string, size: { w: number; h: number }) => {
    if (meta.layout[key]) return;
    meta.layout[key] = { ...findFreeSpot(siblingBoxes(meta.layout, dir), size), ...size };
    appeared++;
    lastName = baseOf(key);
    changed = true;
  };
  for (const folder of folders) place(folder.path, folder.dir, FOLDER_SIZE);
  for (const file of files) place(file.path, file.dir, DEFAULT_SIZE[file.kind]);
  if (quiet) return changed;
  if (appeared === 1) log(meta, 'system', `${lastName} appeared in the folder`);
  else if (appeared > 1) log(meta, 'system', `${appeared} new items appeared in the folder`);
  return changed;
}

function load(meta: ProjectMeta): Project {
  const { files, folders } = walk(meta.id);
  if (reconcile(meta, files, folders)) writeMeta(meta);
  return { ...meta, folder: projectDir(meta.id), files, folders };
}

export function getProject(id: string): Project | null {
  if (!isProjectId(id)) return null;
  const meta = readMeta(id);
  return meta ? load(meta) : null;
}

const GONE = { error: 'That project does not exist.' };

function summarize(project: Project): ProjectSummary {
  const open = project.tasks.find((t) => !t.done);
  // Pictures at the top of the project first: those are the ones someone chose to show.
  const images = project.files.filter((f) => f.kind === 'image').sort((x, y) => Number(x.dir !== '') - Number(y.dir !== ''));
  return {
    id: project.id,
    name: project.name,
    description: project.description,
    status: project.status,
    updatedAt: project.updatedAt,
    createdAt: project.createdAt,
    fileCount: project.files.length,
    tasksDone: project.tasks.filter((t) => t.done).length,
    tasksTotal: project.tasks.length,
    nextTask: open?.text ?? null,
    covers: images.slice(0, 3).map((f) => f.path),
    modelCount: project.files.filter((f) => f.kind === 'model').length,
    ...(project.business ? { business: project.business } : {}),
  };
}

export function listProjects(): ProjectSummary[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(projectsRoot(), { withFileTypes: true });
  } catch {
    return [];
  }
  const out: ProjectSummary[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !isProjectId(entry.name)) continue;
    const project = getProject(entry.name);
    if (project) out.push(summarize(project));
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function createProject(
  nameInput: unknown,
  descriptionInput?: unknown,
  who: ProjectActivity['who'] = 'user',
  businessInput?: unknown,
): Project {
  const name = cleanName(nameInput);
  const base = slugify(name) || 'project';
  let id = base;
  for (let i = 2; fs.existsSync(projectDir(id)); i++) id = `${base}-${i}`;
  const now = Date.now();
  const business = sanitizeBusinessBinding(businessInput);
  const meta: ProjectMeta = {
    id,
    name,
    description: typeof descriptionInput === 'string' ? descriptionInput.trim().slice(0, 600) : '',
    status: 'active',
    createdAt: now,
    updatedAt: now,
    layout: {},
    tasks: [],
    notes: '',
    jobs: [],
    activity: [{ at: now, who, text: who === 'jarvis' ? 'Jarvis created the project' : 'Project created' }],
    ...(business ? { business } : {}),
  };
  writeMeta(meta);
  setActiveProject(id);
  return { ...meta, folder: projectDir(id), files: [], folders: [] };
}

export interface ProjectPatch {
  name?: unknown;
  description?: unknown;
  status?: unknown;
  notes?: unknown;
  tasks?: unknown;
  layout?: unknown;
  business?: unknown;
  /** Text appended to the notes, for the voice tool. */
  appendNote?: unknown;
  /** Tasks added to the end of the list. */
  addTasks?: unknown;
  /** Marks the open task that best matches this text as done. */
  completeTask?: unknown;
  who?: ProjectActivity['who'];
}

export function updateProject(id: string, patch: ProjectPatch): Project | { error: string } {
  const meta = isProjectId(id) ? readMeta(id) : null;
  if (!meta) return GONE;
  const who = patch.who === 'jarvis' ? 'jarvis' : 'user';
  // Moving cards around is not progress; only real changes count as activity.
  let touched = false;

  if (patch.name !== undefined) { meta.name = cleanName(patch.name, meta.name); touched = true; }
  if (typeof patch.description === 'string') { meta.description = patch.description.trim().slice(0, 600); touched = true; }
  if (PROJECT_STATUSES.includes(patch.status as ProjectStatus) && patch.status !== meta.status) {
    meta.status = patch.status as ProjectStatus;
    log(meta, who, `Status set to ${meta.status}`);
  }
  if (typeof patch.notes === 'string') { meta.notes = patch.notes.slice(0, 20000); touched = true; }
  if (typeof patch.appendNote === 'string' && patch.appendNote.trim()) {
    const line = patch.appendNote.trim().slice(0, 2000);
    meta.notes = `${meta.notes.trimEnd()}${meta.notes.trim() ? '\n' : ''}${line}`.slice(0, 20000);
    log(meta, who, 'Added a note');
  }
  if (patch.tasks !== undefined) {
    const before = meta.tasks.filter((t) => t.done).length;
    meta.tasks = sanitizeTasks(patch.tasks);
    const after = meta.tasks.filter((t) => t.done).length;
    if (after > before) log(meta, who, 'Finished a task');
    touched = true;
  }
  if (Array.isArray(patch.addTasks)) {
    const added = sanitizeTasks(patch.addTasks.map((text) => ({ text })));
    if (added.length) {
      meta.tasks = [...meta.tasks, ...added].slice(0, 200);
      log(meta, who, added.length === 1 ? `Added task: ${added[0].text}` : `Added ${added.length} tasks`);
    }
  }
  if (typeof patch.completeTask === 'string' && patch.completeTask.trim()) {
    const want = patch.completeTask.toLowerCase().trim();
    const open = meta.tasks.filter((t) => !t.done);
    const words = want.split(/\W+/).filter((w) => w.length > 2);
    const score = (t: ProjectTask) => {
      const text = t.text.toLowerCase();
      if (text === want) return 100;
      if (text.includes(want) || want.includes(text)) return 50;
      return words.filter((w) => text.includes(w)).length;
    };
    const best = open.map((t) => ({ t, s: score(t) })).sort((a, b) => b.s - a.s)[0];
    if (!best || best.s === 0) return { error: `No open task matches "${patch.completeTask}".` };
    best.t.done = true;
    best.t.doneAt = Date.now();
    log(meta, who, `Finished: ${best.t.text}`);
  }
  if (patch.layout && typeof patch.layout === 'object') {
    for (const [key, box] of Object.entries(patch.layout as Record<string, unknown>)) {
      const clean = sanitizeBox(box);
      if (clean && meta.layout[key]) meta.layout[key] = clean;
    }
  }
  if (patch.business !== undefined) {
    if (patch.business === null) {
      delete meta.business;
      touched = true;
    } else {
      const nextBusiness = sanitizeBusinessBinding(patch.business);
      if (nextBusiness) {
        meta.business = nextBusiness;
        touched = true;
      }
    }
  }
  if (touched) meta.updatedAt = Date.now();
  writeMeta(meta);
  return load(meta);
}

function toTrash(source: string, label: string): void {
  const trash = path.join(projectsRoot(), TRASH_DIR);
  fs.mkdirSync(trash, { recursive: true });
  fs.renameSync(source, path.join(trash, `${Date.now()}-${label.replace(/\//g, '__')}`));
}

export function trashProject(id: string): boolean {
  if (!isProjectId(id) || !fs.existsSync(metaPath(id))) return false;
  toTrash(projectDir(id), id);
  if (getActiveProjectId() === id) setActiveProject(null);
  return true;
}

/** Re-keys the layout when something moves: the entry itself and, for a folder, everything under it. */
function rekey(layout: Record<string, ItemBox>, from: string, to: string | null): void {
  for (const key of Object.keys(layout)) {
    if (key !== from && !key.startsWith(`${from}/`)) continue;
    const box = layout[key];
    delete layout[key];
    if (to !== null) layout[to + key.slice(from.length)] = box;
  }
}

export interface AddFileOptions {
  /** Folder (inside the project) the file is being added to. */
  dir?: string;
  /** Top-left on the blueprint; a free spot is found when omitted. */
  x?: number;
  y?: number;
  who?: ProjectActivity['who'];
  /** Replace a file of the same name instead of adding "name (2)". */
  overwrite?: boolean;
  /** Leave the activity log alone, for the files of a dropped folder. */
  quiet?: boolean;
}

type AddResult = { file: ProjectFile; project: Project } | { error: string };

/**
 * Saves a file into a project. `relInput` may carry folders ("docs/wiring.md",
 * or the path of a file inside a dropped folder); they are created as needed.
 * A drop point applies to the first new thing at the level being viewed: the
 * file itself, or the top folder it arrived in.
 */
export function addFile(id: string, relInput: unknown, data: Buffer, options: AddFileOptions = {}): AddResult {
  const meta = isProjectId(id) ? readMeta(id) : null;
  if (!meta) return GONE;
  const base = cleanRelPath(options.dir ?? '');
  const given = repairRelPath(relInput);
  if (base === null || !given) return { error: 'That file name cannot be used.' };
  if (data.byteLength > MAX_FILE_BYTES) return { error: 'Files must be under 300 MB.' };

  const wanted = joinPath(base, given);
  if (wanted.split('/').length > MAX_DEPTH + 1) return { error: 'That folder is nested too deep.' };
  const dir = dirOf(wanted);
  const dirAbs = abs(id, dir);
  fs.mkdirSync(dirAbs, { recursive: true });

  const existed = fs.existsSync(path.join(dirAbs, baseOf(wanted)));
  const name = options.overwrite ? baseOf(wanted) : uniqueIn(dirAbs, baseOf(wanted));
  const rel = joinPath(dir, name);
  fs.writeFileSync(abs(id, rel), data);

  const spot = typeof options.x === 'number' && typeof options.y === 'number' ? { x: options.x, y: options.y } : null;
  const place = (key: string, parent: string, size: { w: number; h: number }, at: { x: number; y: number } | null) => {
    if (meta.layout[key]) return;
    const boxes = siblingBoxes(meta.layout, parent);
    meta.layout[key] = { ...(at ? findFreeNear(boxes, size, at) : findFreeSpot(boxes, size)), ...size };
  };
  // Folders on the way down, outermost first; the drop point goes to the one at the viewed level.
  const parts = dir ? dir.split('/') : [];
  for (let i = base ? base.split('/').length : 0; i < parts.length; i++) {
    const folder = parts.slice(0, i + 1).join('/');
    place(folder, dirOf(folder), FOLDER_SIZE, dirOf(folder) === base ? spot : null);
  }
  place(rel, dir, DEFAULT_SIZE[kindOf(name)], dir === base ? spot : null);

  if (!options.quiet) {
    const who = options.who ?? 'user';
    const updated = options.overwrite === true && existed;
    if (who === 'jarvis') log(meta, who, `Jarvis ${updated ? 'updated' : 'added'} ${rel}`);
    else log(meta, who, `${updated ? 'Updated' : 'Added'} ${rel}`);
  } else {
    meta.updatedAt = Date.now();
  }
  writeMeta(meta);

  const project = load(meta);
  const file = project.files.find((f) => f.path === rel);
  if (!file) return { error: 'The file could not be saved.' };
  return { file, project };
}

/** Copies a file that is already on this machine (under the home folder) into a project. */
export function importFile(id: string, source: unknown, who: ProjectActivity['who'] = 'user'): AddResult {
  if (typeof source !== 'string' || !source.trim()) return { error: 'No file path given.' };
  const home = os.homedir();
  const expanded = source.trim().replace(/^~(?=$|[\\/])/, home);
  const full = path.resolve(expanded);
  if (!full.startsWith(home + path.sep)) {
    return { error: 'Only files inside the home folder can be added.' };
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(full);
  } catch {
    return { error: `There is no file at ${full}.` };
  }
  if (!stat.isFile()) return { error: 'That path is a folder, not a file.' };
  if (stat.size > MAX_FILE_BYTES) return { error: 'Files must be under 300 MB.' };
  return addFile(id, path.basename(full), fs.readFileSync(full), { who });
}

export function createFolder(
  id: string,
  dirInput: unknown,
  nameInput: unknown,
  spot?: { x: number; y: number },
): { path: string; project: Project } | { error: string } {
  const meta = isProjectId(id) ? readMeta(id) : null;
  if (!meta) return GONE;
  const dir = cleanRelPath(dirInput ?? '');
  const name = cleanFileName(nameInput);
  if (dir === null || !name) return { error: 'That folder name cannot be used.' };
  if (dir.split('/').filter(Boolean).length >= MAX_DEPTH) return { error: 'That folder is nested too deep.' };
  const dirAbs = abs(id, dir);
  if (!fs.existsSync(dirAbs)) return { error: 'That folder does not exist.' };
  const rel = joinPath(dir, uniqueIn(dirAbs, name));
  fs.mkdirSync(abs(id, rel));
  const boxes = siblingBoxes(meta.layout, dir);
  meta.layout[rel] = { ...(spot ? findFreeNear(boxes, FOLDER_SIZE, spot) : findFreeSpot(boxes, FOLDER_SIZE)), ...FOLDER_SIZE };
  log(meta, 'user', `Made folder ${rel}`);
  writeMeta(meta);
  return { path: rel, project: load(meta) };
}

/** Renames a file or folder where it is. A file keeps its type if none is given. */
export function renamePath(id: string, from: string, toInput: unknown): { path: string; project: Project } | { error: string } {
  const meta = isProjectId(id) ? readMeta(id) : null;
  const source = filePath(id, from);
  if (!meta || !source || !fs.existsSync(source)) return { error: 'That file does not exist.' };
  let name = cleanFileName(toInput);
  if (!name) return { error: 'That name cannot be used.' };
  const isDir = fs.statSync(source).isDirectory();
  // Keep the type: renaming "bracket.stl" to "mount" gives "mount.stl".
  if (!isDir && !extOf(name) && extOf(from)) name = `${name}.${extOf(from)}`;
  const to = joinPath(dirOf(from), name);
  if (to === from) return { path: from, project: load(meta) };
  const target = abs(id, to);
  // A change of capitals only is the same file on macOS and Windows; let it through.
  if (fs.existsSync(target) && to.toLowerCase() !== from.toLowerCase()) {
    return { error: `There is already something called ${name} here.` };
  }
  fs.renameSync(source, target);
  rekey(meta.layout, from, to);
  log(meta, 'user', `Renamed ${baseOf(from)} to ${name}`);
  writeMeta(meta);
  return { path: to, project: load(meta) };
}

/** Moves files or folders into another folder of the project ("" for the top). */
export function moveInto(id: string, paths: unknown, destInput: unknown): Project | { error: string } {
  const meta = isProjectId(id) ? readMeta(id) : null;
  if (!meta) return GONE;
  const dest = cleanRelPath(destInput ?? '');
  if (dest === null || !fs.existsSync(abs(id, dest)) || !fs.statSync(abs(id, dest)).isDirectory()) {
    return { error: 'That folder does not exist.' };
  }
  const list = Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string') : [];
  let moved = 0;
  let first = '';
  for (const from of list) {
    const source = filePath(id, from);
    if (!source || !fs.existsSync(source) || dirOf(from) === dest) continue;
    // A folder cannot go inside itself.
    if (dest === from || dest.startsWith(`${from}/`)) continue;
    const to = joinPath(dest, uniqueIn(abs(id, dest), baseOf(from)));
    if (to.split('/').length > MAX_DEPTH + 1) continue;
    fs.renameSync(source, abs(id, to));
    const box = meta.layout[from];
    rekey(meta.layout, from, to);
    // It lands in a free spot among its new neighbours, keeping its size.
    if (box) {
      delete meta.layout[to];
      const size = { w: box.w, h: box.h };
      meta.layout[to] = { ...findFreeSpot(siblingBoxes(meta.layout, dest), size), ...size };
    }
    if (!moved) first = baseOf(from);
    moved++;
  }
  if (moved) log(meta, 'user', `Moved ${moved === 1 ? first : `${moved} items`} to ${dest || 'the top of the project'}`);
  writeMeta(meta);
  return load(meta);
}

/** Files the operating system leaves behind; a folder holding only these is empty. */
const LITTER = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

/**
 * Takes away folders that have nothing left in them, deepest first, so a
 * chain of folders emptied by a move goes in one call. A folder with anything
 * in it is left exactly as it is.
 */
export function pruneFolders(id: string, paths: unknown): { removed: string[]; project: Project } | { error: string } {
  const meta = isProjectId(id) ? readMeta(id) : null;
  if (!meta) return GONE;
  const list = (Array.isArray(paths) ? paths : [])
    .map((p) => cleanRelPath(p))
    .filter((p): p is string => !!p)
    .sort((a, b) => b.split('/').length - a.split('/').length);
  const removed: string[] = [];
  for (const rel of list) {
    const full = filePath(id, rel);
    try {
      if (!full || !fs.statSync(full).isDirectory()) continue;
      const inside = fs.readdirSync(full);
      if (inside.some((name) => !LITTER.has(name))) continue;
      for (const name of inside) fs.unlinkSync(path.join(full, name));
      fs.rmdirSync(full);
      rekey(meta.layout, rel, null);
      removed.push(rel);
    } catch { /* still in use or already gone: leave it */ }
  }
  if (removed.length) log(meta, 'user', `Removed ${removed.length === 1 ? `the empty folder ${removed[0]}` : `${removed.length} empty folders`}`);
  writeMeta(meta);
  return { removed, project: load(meta) };
}

export function trashPath(id: string, rel: string): Project | { error: string } {
  const meta = isProjectId(id) ? readMeta(id) : null;
  const source = filePath(id, rel);
  if (!meta || !source || !fs.existsSync(source)) return { error: 'That file does not exist.' };
  toTrash(source, `${id}__${rel}`);
  rekey(meta.layout, rel, null);
  log(meta, 'user', `Removed ${rel}`);
  writeMeta(meta);
  return load(meta);
}

export function addJob(id: string, job: Omit<ProjectJob, 'id' | 'createdAt'>): Project | { error: string } {
  const meta = isProjectId(id) ? readMeta(id) : null;
  if (!meta) return GONE;
  meta.jobs = [{ ...job, id: crypto.randomUUID(), createdAt: Date.now() }, ...meta.jobs].slice(0, MAX_JOBS);
  log(meta, 'user', `Sent ${baseOf(job.file)} to the ${job.machineName}`);
  writeMeta(meta);
  return load(meta);
}

// ── Organizing ──────────────────────────────────────────────────────────────

function tidyDir(meta: ProjectMeta, contents: { files: ProjectFile[]; folders: ProjectFolder[] }, dir: string): void {
  const items = [
    ...contents.folders.filter((f) => f.dir === dir).map((f) => ({ path: f.path, kind: 'folder' as const, box: meta.layout[f.path] ?? FOLDER_SIZE })),
    ...contents.files.filter((f) => f.dir === dir).map((f) => ({ path: f.path, kind: f.kind, box: meta.layout[f.path] ?? DEFAULT_SIZE[f.kind] })),
  ];
  Object.assign(meta.layout, tidyLayout(items));
}

/** Rearranges one folder's cards into neat rows. Nothing on disk changes. */
export function tidyProject(id: string, dirInput: unknown, who: ProjectActivity['who'] = 'user'): Project | { error: string } {
  const meta = isProjectId(id) ? readMeta(id) : null;
  const dir = cleanRelPath(dirInput ?? '');
  if (!meta || dir === null) return GONE;
  const project = load(meta);
  tidyDir(meta, project, dir);
  if (who === 'jarvis') log(meta, who, 'Jarvis tidied the layout');
  writeMeta(meta);
  return load(meta);
}

export interface OrganizeResult {
  project: Project;
  undo: OrganizeUndo;
  moved: number;
  renamed: number;
}

/**
 * Carries out an organize plan on the top level of a project: renames the
 * files it names, moves files into the folders it lists (making them), then
 * lays everything out again. Returns what is needed to undo all of it.
 *
 * The plan comes from a language model, so nothing in it is trusted: a path
 * that is not a top-level file is skipped, names are cleaned, and a file keeps
 * its extension whatever the plan says.
 */
export function applyOrganize(id: string, plan: OrganizePlan): OrganizeResult | { error: string } {
  const meta = isProjectId(id) ? readMeta(id) : null;
  if (!meta) return GONE;
  const before = load(meta);
  const layoutBefore = { ...meta.layout };
  const top = new Map(before.files.filter((f) => f.dir === '').map((f) => [f.path, f]));

  const newName = new Map<string, string>();
  for (const r of Array.isArray(plan.renames) ? plan.renames : []) {
    const file = r && typeof r.path === 'string' ? top.get(r.path) : undefined;
    let name = file ? cleanFileName(r.name) : null;
    if (!file || !name) continue;
    const ext = extOf(name);
    const stem = ext ? name.slice(0, -(ext.length + 1)) : name;
    name = file.ext ? `${stem}.${file.ext}` : stem;
    if (name !== file.name) newName.set(file.path, name);
  }

  const folderOf = new Map<string, string>();
  for (const f of Array.isArray(plan.folders) ? plan.folders : []) {
    const folder = f ? cleanFileName(f.name) : null;
    if (!folder || !Array.isArray(f.files)) continue;
    // Never make a folder with the same name as a file that is sitting there.
    if (top.has(folder)) continue;
    for (const p of f.files) if (typeof p === 'string' && top.has(p) && !folderOf.has(p)) folderOf.set(p, folder);
  }

  const moves: PathMove[] = [];
  const taken = new Map<string, Set<string>>();
  for (const file of top.values()) {
    const dir = folderOf.get(file.path) ?? '';
    const wanted = newName.get(file.path) ?? file.name;
    if (!dir && wanted === file.name) continue;
    const dirAbs = abs(id, dir);
    fs.mkdirSync(dirAbs, { recursive: true });
    const used = taken.get(dir) ?? new Set<string>();
    taken.set(dir, used);
    // Free on disk and not claimed by an earlier move in this same pass.
    const name = uniqueIn(dirAbs, wanted, used);
    used.add(name.toLowerCase());
    const to = joinPath(dir, name);
    fs.renameSync(abs(id, file.path), abs(id, to));
    rekey(meta.layout, file.path, to);
    moves.push({ from: file.path, to });
  }
  if (!moves.length) return { project: before, undo: { moves: [], layout: layoutBefore }, moved: 0, renamed: 0 };

  const after = walk(id);
  reconcile(meta, after.files, after.folders, true);
  tidyDir(meta, after, '');
  for (const folder of new Set(folderOf.values())) tidyDir(meta, after, folder);

  const moved = moves.filter((m) => dirOf(m.to) !== '').length;
  const renamed = moves.filter((m) => baseOf(m.to) !== baseOf(m.from)).length;
  const what = [
    renamed ? `renamed ${renamed} file${renamed === 1 ? '' : 's'}` : '',
    moved ? `sorted ${moved} into folders` : '',
  ].filter(Boolean).join(' and ');
  log(meta, 'jarvis', `Jarvis organized the project: ${what}`);
  writeMeta(meta);
  return {
    project: load(meta),
    undo: { moves: moves.map((m) => ({ from: m.to, to: m.from })).reverse(), layout: layoutBefore },
    moved,
    renamed,
  };
}

/** Puts things back after an organize pass: reverses each move, removes folders left empty, restores the layout. */
export function undoOrganize(id: string, undo: OrganizeUndo): Project | { error: string } {
  const meta = isProjectId(id) ? readMeta(id) : null;
  if (!meta) return GONE;
  const emptied = new Set<string>();
  for (const move of Array.isArray(undo?.moves) ? undo.moves : []) {
    const source = typeof move?.from === 'string' ? filePath(id, move.from) : null;
    const target = typeof move?.to === 'string' ? filePath(id, move.to) : null;
    if (!source || !target || !fs.existsSync(source) || fs.existsSync(target)) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.renameSync(source, target);
    rekey(meta.layout, move.from, move.to);
    if (dirOf(move.from)) emptied.add(dirOf(move.from));
  }
  for (const dir of emptied) {
    // rmdir only succeeds on an empty folder, so anything added since is safe.
    try {
      fs.rmdirSync(abs(id, dir));
      rekey(meta.layout, dir, null);
    } catch { /* not empty: keep it */ }
  }
  const saved = sanitizeLayout(undo?.layout);
  const now = walk(id);
  reconcile(meta, now.files, now.folders, true);
  for (const [key, box] of Object.entries(saved)) if (meta.layout[key]) meta.layout[key] = box;
  log(meta, 'user', 'Undid the last organize');
  writeMeta(meta);
  return load(meta);
}

// ── The project in focus ────────────────────────────────────────────────────
// Remembered on disk so "add this to the project" from voice lands in the one
// that was last open, even after a restart.

export function getActiveProjectId(): string | null {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(projectsRoot(), STATE_FILE), 'utf-8')) as { activeId?: unknown };
    return isProjectId(raw.activeId) && fs.existsSync(metaPath(raw.activeId)) ? raw.activeId : null;
  } catch {
    return null;
  }
}

export function setActiveProject(id: string | null): void {
  fs.mkdirSync(projectsRoot(), { recursive: true });
  writeJsonAtomic(path.join(projectsRoot(), STATE_FILE), { activeId: id });
}

/**
 * Finds a project from what someone said: an id, an exact name, or the closest
 * name by shared words. With nothing given, the project in focus.
 */
export function resolveProject(query: unknown): Project | null {
  const text = typeof query === 'string' ? query.trim().toLowerCase() : '';
  if (!text) {
    const active = getActiveProjectId();
    return active ? getProject(active) : null;
  }
  if (isProjectId(text)) {
    const direct = getProject(text);
    if (direct) return direct;
  }
  const all = listProjects();
  const words = text.replace(/\b(the|my|project|folder)\b/g, ' ').split(/\W+/).filter(Boolean);
  let best: { id: string; score: number } | null = null;
  for (const p of all) {
    const name = p.name.toLowerCase();
    let score = 0;
    if (name === text) score = 100;
    else if (name.includes(text) || text.includes(name)) score = 60;
    else score = words.filter((w) => name.includes(w)).length * 10;
    if (score > 0 && (!best || score > best.score)) best = { id: p.id, score };
  }
  return best ? getProject(best.id) : null;
}

const DEFAULT_BUSINESS_SPACES: Array<{
  name: string;
  description: string;
  business: ProjectBusinessBinding;
}> = [
  {
    name: 'Debby (justdebbyit.com)',
    description: 'Eastern Orthodox apologetics, worldview steelmanning, and Library of Resolved Debates publishing.',
    business: {
      mode: 'debby',
      vaultFolder: 'Debby Research',
      podLabel: 'Debby Research Pod',
      specialistIds: ['debby-researcher', 'eo-formalizer', 'debby-reviewer'],
      description: 'C:/Projects/Debby · Zero-remove provenance & public clarity.',
    },
  },
  {
    name: 'NZ Tradies AI Ops',
    description: 'Auckland trades automation workflows, quoting agents, and SMB client delivery ops.',
    business: {
      mode: 'nz-tradies',
      vaultFolder: 'Sources',
      podLabel: 'NZ Tradies Ops Pod',
      specialistIds: ['tradies-ops-architect', 'tradies-automation-builder', 'tradies-qa-reviewer'],
      description: 'Field-ready automations and revenue delivery for NZ trades.',
    },
  },
  {
    name: 'Kurzgesagt Studio',
    description: 'Short-form visual theology/philosophy scripts, storyboards, and explanatory animations.',
    business: {
      mode: 'kurzgesagt',
      vaultFolder: 'Sources',
      podLabel: 'Kurzgesagt Studio Pod',
      specialistIds: ['kurzgesagt-writer', 'kurzgesagt-storyboarder', 'kurzgesagt-critic'],
      description: 'Turn formal proofs into lucid animated visual stories.',
    },
  },
];

/** Idempotently seeds the three core business project folders if not already present. */
export function seedDefaultBusinessProjects(): { created: ProjectSummary[]; projects: ProjectSummary[] } {
  const prevActive = getActiveProjectId();
  const existingModes = new Set(
    listProjects()
      .map((p) => p.business?.mode)
      .filter((m): m is BusinessPodMode => !!m),
  );
  const created: ProjectSummary[] = [];
  for (const spec of DEFAULT_BUSINESS_SPACES) {
    if (existingModes.has(spec.business.mode)) continue;
    const project = createProject(spec.name, spec.description, 'jarvis', spec.business);
    created.push(summarize(project));
  }
  if (prevActive) setActiveProject(prevActive);
  return { created, projects: listProjects() };
}
