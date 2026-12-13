/**
 * Projects: a real folder on this machine per thing being built.
 *
 * Each project is a directory under jarvis-projects/ holding the files
 * themselves (in subfolders if you like) plus one hidden metadata file: where
 * each thing sits on the blueprint, the checklist, notes, machine jobs and
 * activity. Because the files are ordinary files, Jarvis can add to a project
 * with any tool that writes to disk and the page picks them up on its next
 * refresh.
 *
 * Shared by the page, the voice tool and the server routes; no Node imports.
 */

export type ProjectStatus = 'idea' | 'active' | 'blocked' | 'done';
export const PROJECT_STATUSES: ProjectStatus[] = ['idea', 'active', 'blocked', 'done'];

export type FileKind = 'model' | 'image' | 'video' | 'audio' | 'pdf' | 'text' | 'toolpath' | 'cad' | 'other';

export interface ProjectFile {
  /** Path inside the project, with forward slashes: "parts/bracket.stl". */
  path: string;
  /** The folder it is in; "" for the top of the project. */
  dir: string;
  name: string;
  ext: string;
  kind: FileKind;
  size: number;
  mtime: number;
}

export interface ProjectFolder {
  path: string;
  dir: string;
  name: string;
  /** Files inside, at any depth. */
  count: number;
  /** Up to three pictures inside, for the folder's face. */
  covers: string[];
}

/** Position and size on the blueprint, in blueprint pixels. */
export interface ItemBox { x: number; y: number; w: number; h: number }

export interface ProjectTask {
  id: string;
  text: string;
  done: boolean;
  createdAt: number;
  doneAt?: number;
}

export interface JobSettings {
  infill?: number;
  walls?: number;
  supports?: boolean;
  layerHeight?: number;
  material?: string;
  copies?: number;
  power?: number;
  speed?: number;
  passes?: number;
}

export interface ProjectJob {
  id: string;
  file: string;
  machineId: string;
  machineName: string;
  settings: JobSettings;
  /** What happened when it was sent, in plain words. */
  handoff: string;
  createdAt: number;
}

export interface ProjectActivity {
  at: number;
  who: 'user' | 'jarvis' | 'system';
  text: string;
}

export type BusinessPodMode = 'debby' | 'nz-tradies' | 'kurzgesagt' | 'dark-factory';

export interface ProjectBusinessBinding {
  mode: BusinessPodMode;
  vaultFolder: string;
  podLabel: string;
  specialistIds: string[];
  description?: string;
}

export interface ProjectMeta {
  id: string;
  name: string;
  description: string;
  status: ProjectStatus;
  createdAt: number;
  updatedAt: number;
  /** Keyed by path, for files and folders alike. */
  layout: Record<string, ItemBox>;
  tasks: ProjectTask[];
  notes: string;
  jobs: ProjectJob[];
  activity: ProjectActivity[];
  business?: ProjectBusinessBinding;
}

export interface Project extends ProjectMeta {
  /** Absolute folder on this machine. */
  folder: string;
  files: ProjectFile[];
  folders: ProjectFolder[];
}

export interface ProjectSummary {
  id: string;
  name: string;
  description: string;
  status: ProjectStatus;
  updatedAt: number;
  createdAt: number;
  fileCount: number;
  tasksDone: number;
  tasksTotal: number;
  nextTask: string | null;
  /** Up to three image paths, for the folder's cover. */
  covers: string[];
  modelCount: number;
  business?: ProjectBusinessBinding;
}

/** One file or folder moving to a new path inside the project. */
export interface PathMove { from: string; to: string }

/** What an organize pass decided, before it is carried out. */
export interface OrganizePlan {
  renames: Array<{ path: string; name: string }>;
  folders: Array<{ name: string; files: string[] }>;
  summary: string;
}

/** Enough to put everything back after an organize pass. */
export interface OrganizeUndo {
  moves: PathMove[];
  layout: Record<string, ItemBox>;
}

const MODEL = new Set(['stl', '3mf', 'obj', 'glb', 'gltf']);
// heic, heif and tiff cannot be drawn by the app directly; the files route serves a JPEG copy of them.
const IMAGE = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif', 'heic', 'heif', 'tif', 'tiff']);
const VIDEO = new Set(['mp4', 'mov', 'webm', 'm4v']);
const AUDIO = new Set(['mp3', 'wav', 'm4a', 'ogg', 'flac']);
const TOOLPATH = new Set(['gcode', 'nc', 'tap', 'ngc', 'bgcode']);
const CAD = new Set(['step', 'stp', 'f3d', 'iges', 'igs', 'dxf', 'scad', 'fcstd', 'sldprt', 'kicad_pcb', 'kicad_sch', 'brd', 'sch']);
const TEXT = new Set([
  'txt', 'md', 'markdown', 'json', 'csv', 'tsv', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'log', 'xml', 'html', 'css',
  'js', 'mjs', 'ts', 'tsx', 'jsx', 'py', 'c', 'h', 'cpp', 'hpp', 'ino', 'rs', 'go', 'java', 'sh', 'bat', 'ps1', 'sql', 'env',
]);

export function extOf(name: string): string {
  const base = baseOf(name);
  const i = base.lastIndexOf('.');
  return i > 0 ? base.slice(i + 1).toLowerCase() : '';
}

export function baseOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? path : path.slice(i + 1);
}

export function dirOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}

export function joinPath(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name;
}

export function kindOf(name: string): FileKind {
  const ext = extOf(name);
  if (MODEL.has(ext)) return 'model';
  if (IMAGE.has(ext)) return 'image';
  if (VIDEO.has(ext)) return 'video';
  if (AUDIO.has(ext)) return 'audio';
  if (ext === 'pdf') return 'pdf';
  if (TOOLPATH.has(ext)) return 'toolpath';
  if (CAD.has(ext)) return 'cad';
  if (TEXT.has(ext) || !ext) return 'text';
  return 'other';
}

/** Whether a file's contents can be shown and edited as plain text. */
export function isTextual(file: Pick<ProjectFile, 'kind' | 'ext'>): boolean {
  return file.kind === 'text' || (file.kind === 'toolpath' && file.ext !== 'bgcode') || file.ext === 'scad' || file.ext === 'svg';
}

export const DEFAULT_SIZE: Record<FileKind, { w: number; h: number }> = {
  model: { w: 260, h: 280 },
  image: { w: 280, h: 220 },
  video: { w: 300, h: 200 },
  audio: { w: 180, h: 220 },
  pdf: { w: 180, h: 220 },
  text: { w: 180, h: 220 },
  toolpath: { w: 180, h: 220 },
  cad: { w: 180, h: 220 },
  other: { w: 180, h: 220 },
};
export const FOLDER_SIZE = { w: 220, h: 200 };

export const GRID = 20;
export const snap = (n: number) => Math.round(n / GRID) * GRID;

/** The boxes of everything directly inside one folder. */
export function siblingBoxes(layout: Record<string, ItemBox>, dir: string): ItemBox[] {
  const out: ItemBox[] = [];
  for (const [path, box] of Object.entries(layout)) if (dirOf(path) === dir) out.push(box);
  return out;
}

/** First free spot for a new item, scanning left to right, top to bottom. */
export function findFreeSpot(boxes: ItemBox[], size: { w: number; h: number }): { x: number; y: number } {
  const gap = GRID * 2;
  const hits = (x: number, y: number) =>
    boxes.some((b) => x < b.x + b.w + gap && x + size.w + gap > b.x && y < b.y + b.h + gap && y + size.h + gap > b.y);
  for (let y = 80; y < 20000; y += GRID * 2) {
    for (let x = 80; x + size.w <= 1480; x += GRID * 2) {
      if (!hits(x, y)) return { x, y };
    }
  }
  return { x: 80, y: 80 };
}

/**
 * The free spot closest to where something was dropped: the drop point itself
 * if nothing is there, otherwise the nearest gap to its right, then below. So
 * several files dropped at once fan out beside each other instead of stacking.
 */
export function findFreeNear(boxes: ItemBox[], size: { w: number; h: number }, at: { x: number; y: number }): { x: number; y: number } {
  const gap = GRID;
  const hits = (x: number, y: number) =>
    boxes.some((b) => x < b.x + b.w + gap && x + size.w + gap > b.x && y < b.y + b.h + gap && y + size.h + gap > b.y);
  const x0 = snap(at.x);
  const y0 = snap(at.y);
  for (let row = 0; row < 40; row++) {
    for (let col = 0; col < 60; col++) {
      const x = x0 + col * GRID * 2;
      const y = y0 + row * GRID * 2;
      if (!hits(x, y)) return { x, y };
      if (x - x0 > 1400) break;
    }
  }
  return { x: x0, y: y0 };
}

const TIDY_RANK: Record<string, number> = { folder: 0, model: 1, image: 2, video: 3 };

/**
 * Neat rows for one folder's contents: subfolders first, then models,
 * pictures, and everything else, each keeping its current size.
 */
export function tidyLayout(items: Array<{ path: string; kind: FileKind | 'folder'; box: { w: number; h: number } }>): Record<string, ItemBox> {
  const sorted = [...items].sort(
    (a, b) => (TIDY_RANK[a.kind] ?? 4) - (TIDY_RANK[b.kind] ?? 4) || a.path.localeCompare(b.path),
  );
  const out: Record<string, ItemBox> = {};
  const placed: ItemBox[] = [];
  for (const item of sorted) {
    const box = { ...findFreeSpot(placed, item.box), w: item.box.w, h: item.box.h };
    out[item.path] = box;
    placed.push(box);
  }
  return out;
}

export function fileUrl(projectId: string, path: string, mtime?: number): string {
  return `/api/projects/files?id=${encodeURIComponent(projectId)}&name=${encodeURIComponent(path)}${mtime ? `&v=${Math.round(mtime)}` : ''}`;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function ago(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d}d ago`;
  return `${Math.round(d / 30)}mo ago`;
}

/**
 * The app that prepares a job for each machine, tried in order (macOS app
 * names). The first is what the page tells the user will open.
 */
export const MACHINE_APPS: Record<string, string[]> = {
  form4l: ['PreForm'],
  f1ultra: ['xTool Studio', 'xTool Creative Space'],
  carvera: ['Makera CAM', 'MakeraCAM'],
};
export const DEFAULT_SLICERS = ['BambuStudio', 'OrcaSlicer', 'PrusaSlicer', 'UltiMaker Cura'];
export const APP_LABEL: Record<string, string> = { BambuStudio: 'Bambu Studio', 'UltiMaker Cura': 'Cura', MakeraCAM: 'Makera CAM' };

/** Events the page listens for, so the voice tool can drive it. */
export const PROJECTS_EVENT = 'jarvis:projects';
/** Fired by the page when an organize pass finishes (or fails). */
export const ORGANIZED_EVENT = 'jarvis:projects-organized';
export interface OrganizedDetail {
  id: string;
  /** Sent once when the pass begins, so whoever asked knows it was heard. */
  started?: boolean;
  summary?: string;
  error?: string;
}

export type ProjectsCommand =
  | { command: 'open'; id: string }
  | { command: 'refresh' }
  | { command: 'tools'; show: boolean }
  | { command: 'organize'; id: string }
  | { command: 'tidy'; id: string }
  /** Step the blueprint into a folder of the open project ("" for the top). */
  | { command: 'enter'; id: string; dir: string }
  | { command: 'vault' };

type PendingWindow = Window & { __jarvisProjectOpen?: string };

export function sendProjectsCommand(detail: ProjectsCommand): void {
  if (typeof window === 'undefined') return;
  // The page may not be mounted yet when a navigation and an open arrive together.
  if (detail.command === 'open') (window as PendingWindow).__jarvisProjectOpen = detail.id;
  window.dispatchEvent(new CustomEvent(PROJECTS_EVENT, { detail }));
}

/** The project a voice command asked to open before the page existed, once. */
export function takePendingProjectOpen(): string | null {
  if (typeof window === 'undefined') return null;
  const w = window as PendingWindow;
  const id = w.__jarvisProjectOpen ?? null;
  delete w.__jarvisProjectOpen;
  return id;
}
