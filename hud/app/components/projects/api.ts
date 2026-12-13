import type {
  ItemBox,
  JobSettings,
  OrganizePlan,
  OrganizeUndo,
  Project,
  ProjectFile,
  ProjectSummary,
} from '../../lib/projects';

/** Calls to /api/projects from the page. Each returns `{ error }` on failure. */

export interface Failure { error: string }
export const failed = (v: unknown): v is Failure => !!v && typeof v === 'object' && 'error' in (v as object);

async function call<T>(url: string, init?: RequestInit): Promise<T | Failure> {
  try {
    const res = await fetch(url, { cache: 'no-store', ...init });
    const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
    if (!res.ok || !data) return { error: data?.error ?? `The projects service answered ${res.status}.` };
    return data;
  } catch {
    return { error: 'The projects service could not be reached.' };
  }
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export const listProjects = () =>
  call<{ projects: ProjectSummary[]; activeId: string | null }>('/api/projects');

export const getProject = (id: string) =>
  call<{ project: Project }>(`/api/projects?id=${encodeURIComponent(id)}`);

export const createProject = (name: string, description = '') =>
  call<{ project: Project }>('/api/projects', json('POST', { name, description }));

export const seedBusinessSpaces = () =>
  call<{ created: ProjectSummary[]; projects: ProjectSummary[] }>('/api/projects', json('POST', { action: 'seed_businesses' }));

export const patchProject = (id: string, patch: Record<string, unknown>) =>
  call<{ project: Project }>('/api/projects', json('PATCH', { id, ...patch }));

export const deleteProject = (id: string) =>
  call<{ ok: true }>(`/api/projects?id=${encodeURIComponent(id)}`, { method: 'DELETE' });

export const saveLayout = (id: string, layout: Record<string, ItemBox>) => patchProject(id, { layout });

export interface UploadTarget {
  /** The folder being viewed. */
  dir: string;
  /** Where the file sat inside a dropped folder, e.g. "Parts/arm/elbow.stl". */
  relPath?: string;
  spot?: { x: number; y: number };
}

export function uploadFile(id: string, file: File, target: UploadTarget) {
  const form = new FormData();
  form.set('id', id);
  form.set('file', file);
  form.set('dir', target.dir);
  if (target.relPath) form.set('relPath', target.relPath);
  if (target.spot) {
    form.set('x', String(Math.round(target.spot.x)));
    form.set('y', String(Math.round(target.spot.y)));
  }
  return call<{ file: ProjectFile; project: Project }>('/api/projects/files', { method: 'POST', body: form });
}

/** Writes a text file. `path` may include folders; with `overwrite` it replaces the file at that path. */
export const writeTextFile = (id: string, path: string, content: string, overwrite = false) =>
  call<{ file: ProjectFile; project: Project }>('/api/projects/files', json('POST', { id, name: path, content, overwrite }));

export const renamePath = (id: string, path: string, to: string) =>
  call<{ path: string; project: Project }>('/api/projects/files', json('PATCH', { id, name: path, to }));

export const revealPath = (id: string, path: string) =>
  call<{ ok: true }>('/api/projects/files', json('PATCH', { id, name: path, reveal: true }));

export const movePaths = (id: string, paths: string[], dir: string) =>
  call<{ project: Project }>('/api/projects/files', json('PATCH', { id, move: paths, dir }));

export const makeFolder = (id: string, dir: string, name: string) =>
  call<{ path: string; project: Project }>('/api/projects/files', json('PATCH', { id, mkdir: name, dir }));

export const deletePath = (id: string, path: string) =>
  call<{ project: Project }>(`/api/projects/files?id=${encodeURIComponent(id)}&name=${encodeURIComponent(path)}`, { method: 'DELETE' });

export interface Handoff { kind: 'cnc' | 'app' | 'none'; text: string; path: string }

export const sendJob = (id: string, file: string, machineId: string, settings: JobSettings) =>
  call<{ project: Project; handoff: Handoff }>('/api/projects/jobs', json('POST', { id, file, machineId, settings }));

// ── Organizing ──────────────────────────────────────────────────────────────

export const planOrganize = (id: string, dims: Record<string, string>, previews?: Record<string, string>) =>
  call<{ inspect?: string[]; plan?: OrganizePlan }>('/api/projects/organize', json('POST', { id, action: 'plan', dims, previews }));

export const applyOrganize = (id: string, plan: OrganizePlan) =>
  call<{ project: Project; undo: OrganizeUndo; moved: number; renamed: number }>('/api/projects/organize', json('POST', { id, action: 'apply', plan }));

export const undoOrganize = (id: string, undo: OrganizeUndo) =>
  call<{ project: Project }>('/api/projects/organize', json('POST', { id, action: 'undo', undo }));

export const tidy = (id: string, dir: string, who: 'user' | 'jarvis' = 'user') =>
  call<{ project: Project }>('/api/projects/organize', json('POST', { id, action: 'tidy', dir, who }));
