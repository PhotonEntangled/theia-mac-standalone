/**
 * The files Jarvis keeps, from the window's side: what they are, how to add,
 * change and remove them, and where the core is, so a drag knows whether it is
 * over memory or over the dashboard.
 */

export type MemoryFileKind = 'image' | 'text' | 'pdf' | 'document' | 'audio' | 'video' | 'model' | 'archive' | 'other';

export interface MemoryFile {
  id: string;
  name: string;
  mime: string;
  size: number;
  kind: MemoryFileKind;
  note: string;
  addedAt: string;
  updatedAt: string;
  onDashboard: boolean;
  pos?: { x: number; y: number };
}

export const MEMORY_FILES_CHANGED = 'jarvis:memory-files-changed';
/** Something is being dragged over the core (detail.active), about to be taken into memory. */
export const MEMORY_HOVER = 'jarvis:memory-hover';
/** Something was just taken into memory: detail is where it was let go and how many. */
export const MEMORY_ABSORB = 'jarvis:memory-absorb';

export const KIND_LABEL: Record<MemoryFileKind, string> = {
  image: 'Image', text: 'Text', pdf: 'PDF', document: 'Document', audio: 'Audio', video: 'Video', model: '3D model', archive: 'Archive', other: 'File',
};

export const fileUrl = (id: string, download = false) => `/api/memory/files?id=${encodeURIComponent(id)}${download ? '&download=1' : ''}`;

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

function changed() {
  window.dispatchEvent(new CustomEvent(MEMORY_FILES_CHANGED));
}

export async function listMemoryFiles(): Promise<{ files: MemoryFile[]; totalBytes: number }> {
  const res = await fetch('/api/memory/files', { cache: 'no-store' });
  if (!res.ok) throw new Error('Memory could not be read.');
  return res.json() as Promise<{ files: MemoryFile[]; totalBytes: number }>;
}

export interface AddResult { files: MemoryFile[]; refused: { name: string; reason: string }[] }

export async function addMemoryFiles(files: File[], where?: { onDashboard: boolean; x?: number; y?: number }): Promise<AddResult> {
  const form = new FormData();
  for (const f of files) form.append('file', f, f.name);
  if (where?.onDashboard) {
    form.set('onDashboard', '1');
    if (typeof where.x === 'number') form.set('x', String(Math.round(where.x)));
    if (typeof where.y === 'number') form.set('y', String(Math.round(where.y)));
  }
  const res = await fetch('/api/memory/files', { method: 'POST', body: form });
  const data = await res.json().catch(() => ({})) as Partial<AddResult> & { error?: string };
  if (!res.ok && !data.refused?.length) throw new Error(data.error ?? 'Those files could not be kept.');
  changed();
  return { files: data.files ?? [], refused: data.refused ?? [] };
}

export async function createMemoryText(name: string, text: string, note = ''): Promise<MemoryFile> {
  const res = await fetch('/api/memory/files', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, text, note }),
  });
  const data = await res.json().catch(() => ({})) as { files?: MemoryFile[]; error?: string };
  if (!res.ok || !data.files?.[0]) throw new Error(data.error ?? 'That could not be kept.');
  changed();
  return data.files[0];
}

export async function patchMemoryFile(
  id: string,
  patch: { name?: string; note?: string; onDashboard?: boolean; pos?: { x: number; y: number } | null; text?: string },
  quiet = false,
): Promise<MemoryFile> {
  const res = await fetch('/api/memory/files', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, ...patch }),
  });
  const data = await res.json().catch(() => ({})) as { file?: MemoryFile; error?: string };
  if (!res.ok || !data.file) throw new Error(data.error ?? 'That file could not be changed.');
  if (!quiet) changed();
  return data.file;
}

export async function removeMemoryFiles(ids: string[]): Promise<number> {
  const res = await fetch('/api/memory/files', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
  });
  const data = await res.json().catch(() => ({})) as { removed?: number; error?: string };
  if (!res.ok) throw new Error(data.error ?? 'Those files could not be removed.');
  changed();
  return data.removed ?? 0;
}

export interface ReadOptions {
  /** First line wanted, counting from 1. */
  from?: number;
  lines?: number;
  max?: number;
  sheet?: string;
  entry?: string;
  formulas?: boolean;
  view?: 'words';
}

export interface MemoryContents {
  file: MemoryFile;
  text: string;
  from: number;
  to: number;
  totalLines: number;
  chars: number;
  truncated: boolean;
  /** What it was read as: "Excel workbook", "Text (.py)", "PNG picture". */
  format: string;
  how: 'text' | 'document' | 'summary' | 'strings';
  /** True when the text is the file itself and can be rewritten. */
  editable: boolean;
  note?: string;
  sheets?: string[];
  entries?: string[];
}

/** What can be read out of a file of any kind. `ref` is an id or a name. */
export async function readMemoryFile(ref: string, opts: ReadOptions = {}): Promise<MemoryContents> {
  const p = new URLSearchParams({ id: ref, text: '1', find: '1' });
  if (opts.from) p.set('from', String(opts.from));
  if (opts.lines) p.set('lines', String(opts.lines));
  if (opts.max) p.set('max', String(opts.max));
  if (opts.sheet) p.set('sheet', opts.sheet);
  if (opts.entry) p.set('entry', opts.entry);
  if (opts.formulas) p.set('formulas', '1');
  if (opts.view) p.set('view', opts.view);
  const res = await fetch(`/api/memory/files?${p.toString()}`, { cache: 'no-store' });
  const data = await res.json().catch(() => ({})) as Partial<MemoryContents> & { error?: string };
  if (!res.ok || !data.file) throw new Error(data.error ?? 'That file could not be read.');
  return {
    file: data.file,
    text: data.text ?? '',
    from: data.from ?? 1,
    to: data.to ?? 0,
    totalLines: data.totalLines ?? 0,
    chars: data.chars ?? 0,
    truncated: data.truncated === true,
    format: data.format ?? '',
    how: data.how ?? 'text',
    editable: data.editable === true,
    ...(data.note ? { note: data.note } : {}),
    ...(data.sheets ? { sheets: data.sheets } : {}),
    ...(data.entries ? { entries: data.entries } : {}),
  };
}

/** All of a text file, for editing. Fails when the file is not text. */
export async function readWholeText(id: string): Promise<string> {
  const res = await fetch(`/api/memory/files?id=${encodeURIComponent(id)}&text=1&whole=1`, { cache: 'no-store' });
  const data = await res.json().catch(() => ({})) as { text?: string; error?: string };
  if (!res.ok || typeof data.text !== 'string') throw new Error(data.error ?? 'That file could not be read.');
  return data.text;
}

export interface SearchResult { file: MemoryFile; format: string; in_name: boolean; matches: number; lines: { line: number; text: string }[] }

/** Which files mention something. With `ref`, only inside that file. */
export async function searchMemoryFiles(query: string, ref?: string): Promise<{ results: SearchResult[]; skipped: string[] }> {
  const p = new URLSearchParams({ search: query });
  if (ref) p.set('id', ref);
  const res = await fetch(`/api/memory/files?${p.toString()}`, { cache: 'no-store' });
  const data = await res.json().catch(() => ({})) as { results?: SearchResult[]; skipped?: string[]; error?: string };
  if (!res.ok) throw new Error(data.error ?? 'The search could not be run.');
  return { results: data.results ?? [], skipped: data.skipped ?? [] };
}

/** The circle on screen that means "memory": the core, a little inside its edge. */
export function coreZone(): { x: number; y: number; r: number } | null {
  const el = document.querySelector('[data-jarvis-core]');
  if (!el) return null;
  const b = el.getBoundingClientRect();
  if (b.width < 20) return null;
  return { x: b.left + b.width / 2, y: b.top + b.height / 2, r: Math.max(70, b.width * 0.36) };
}

export function overCore(x: number, y: number): boolean {
  const zone = coreZone();
  return !!zone && Math.hypot(x - zone.x, y - zone.y) <= zone.r;
}

export function signalMemoryHover(active: boolean) {
  window.dispatchEvent(new CustomEvent(MEMORY_HOVER, { detail: { active } }));
}

export function signalAbsorb(x: number, y: number, count = 1) {
  window.dispatchEvent(new CustomEvent(MEMORY_ABSORB, { detail: { x, y, count } }));
}
