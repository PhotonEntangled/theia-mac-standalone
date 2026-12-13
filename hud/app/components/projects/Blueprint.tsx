'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { findMachine, type Machine } from '../../lib/machines';
import { notify } from '../../lib/notify';
import {
  baseOf,
  dirOf,
  fileUrl,
  GRID,
  ORGANIZED_EVENT,
  PROJECTS_EVENT,
  snap,
  type ItemBox,
  type JobSettings,
  type OrganizedDetail,
  type OrganizeUndo,
  type Project,
  type ProjectFile,
  type ProjectFolder,
  type ProjectsCommand,
} from '../../lib/projects';
import { sfx } from '../../lib/sfx';
import { askJarvis } from '../../lib/widgetActions';
import * as api from './api';
import { FileViewer } from './FileViewer';
import { loadModel, renderContactSheet, shrinkImage, type ModelStats } from './holo';
import { FolderCard, formatDims, ItemCard, type BoardItem } from './ItemCard';
import { MissionPanel } from './MissionPanel';
import { anyMachineAccepts, machineAccepts, QuickSettings, ToolDock } from './ToolDock';

interface View { tx: number; ty: number; z: number }

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 2.5;
const PANEL_WIDTH = 340;
const MAX_DROPPED_FILES = 400;
const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
}

function loadView(id: string): View | null {
  try {
    const raw = JSON.parse(localStorage.getItem(`jarvis_project_view_${id}`) ?? 'null') as View | null;
    if (raw && [raw.tx, raw.ty, raw.z].every((n) => typeof n === 'number' && Number.isFinite(n))) {
      return { tx: raw.tx, ty: raw.ty, z: clampZoom(raw.z) };
    }
  } catch { /* fall through */ }
  return null;
}

/** A file on its way in, and where it sat inside a dropped folder (if it came in one). */
interface Incoming { file: File; relPath?: string }

/**
 * Everything in a drop, with folders opened up. The entries have to be taken
 * from the event straight away; reading them can then happen at leisure.
 * Hidden files and dependency folders are left out, and a very large folder is
 * cut off rather than copied whole.
 */
function entriesOf(data: DataTransfer): FileSystemEntry[] {
  const out: FileSystemEntry[] = [];
  for (const item of Array.from(data.items)) {
    const entry = item.kind === 'file' ? item.webkitGetAsEntry?.() : null;
    if (entry) out.push(entry);
  }
  return out;
}

async function readEntries(entries: FileSystemEntry[]): Promise<{ incoming: Incoming[]; cut: boolean }> {
  const incoming: Incoming[] = [];
  let cut = false;
  const visit = async (entry: FileSystemEntry, top: boolean): Promise<void> => {
    if (incoming.length >= MAX_DROPPED_FILES) { cut = true; return; }
    if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === '__pycache__') return;
    if (entry.isFile) {
      const file = await new Promise<File | null>((resolve) => (entry as FileSystemFileEntry).file(resolve, () => resolve(null)));
      if (file) incoming.push(top ? { file } : { file, relPath: entry.fullPath.replace(/^\//, '') });
      return;
    }
    if (!entry.isDirectory) return;
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    // readEntries hands back a batch at a time; an empty batch means done.
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve) => reader.readEntries(resolve, () => resolve([])));
      if (!batch.length) break;
      for (const child of batch) await visit(child, false);
    }
  };
  for (const entry of entries) await visit(entry, true);
  return { incoming, cut };
}

interface DragState {
  item: BoardItem;
  mode: 'move' | 'resize';
  startX: number;
  startY: number;
  box: ItemBox;
  moved: boolean;
  /** The dock was closed when this drag began, so it should close again after. */
  openedDock: boolean;
}

/**
 * Where you are: the project, then each folder down to the one on screen.
 * Hidden at the top level unless a card is being carried, when the crumbs
 * become places to drop it.
 */
function Crumbs({
  crumbs, dir, left, dragging, dropPath, onEnter, onRename,
}: {
  crumbs: Array<{ label: string; path: string }>;
  dir: string;
  left: number;
  dragging: boolean;
  dropPath: string | undefined;
  onEnter: (path: string) => void;
  onRename: (name: string) => void;
}) {
  const [renaming, setRenaming] = useState<string | null>(null);
  if (!dir && !dragging) return null;
  return (
    <div className="pj-crumbs" style={{ left }} onPointerDown={(e) => e.stopPropagation()}>
      {crumbs.map((crumb, i) => {
        const here = crumb.path === dir;
        return (
          <span key={crumb.path} className="flex items-center gap-1">
            {i > 0 && <span className="pj-crumb-sep">▸</span>}
            {here && renaming !== null && dir ? (
              <input
                autoFocus
                className="jv-input"
                style={{ height: 30, width: 180, fontSize: 12.5 }}
                value={renaming}
                aria-label="Folder name"
                onChange={(e) => setRenaming(e.target.value)}
                onBlur={() => {
                  const name = renaming.trim();
                  setRenaming(null);
                  if (name && name !== crumb.label) onRename(name);
                }}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') e.currentTarget.blur();
                  if (e.key === 'Escape') setRenaming(null);
                }}
              />
            ) : (
              <button
                type="button"
                data-folder-path={crumb.path}
                className={`pj-crumb ${here ? 'is-here' : ''} ${dropPath === crumb.path && dragging ? 'is-drop' : ''}`}
                onClick={() => { if (!here) { setRenaming(null); onEnter(crumb.path); } }}
              >
                {i === 0 && (
                  <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round"><path d="M1.500 4.500V13h13V5.500H8L6.500 3.500h-5z" /></svg>
                )}
                {crumb.label}
              </button>
            )}
          </span>
        );
      })}
      {dir && renaming === null && !dragging && (
        <button type="button" className="jv-btn sm quiet" onClick={() => setRenaming(baseOf(dir))}>Rename folder</button>
      )}
    </div>
  );
}

export interface BlueprintProps {
  initial: Project;
  /** The project is gone (trashed here or elsewhere); go back to the folders. */
  onGone: () => void;
}

/**
 * One project laid out as a drawing: its files and subfolders as cards on a
 * grid that pans and zooms, Jarvis and the checklist in the side panel, tools
 * along the bottom, and the machines dock under the bottom edge.
 */
export function Blueprint({ initial, onGone }: BlueprintProps) {
  const id = initial.id;
  const [project, setProject] = useState(initial);
  const projectRef = useRef(project);
  const lastJson = useRef(JSON.stringify(initial));
  const saving = useRef(0);

  /** The subfolder being looked at; "" is the top of the project. */
  const [dir, setDir] = useState('');
  const dirRef = useRef(dir);

  const [view, setView] = useState<View>({ tx: PANEL_WIDTH + 20, ty: 20, z: 1 });
  const viewRef = useRef(view);
  const hostRef = useRef<HTMLDivElement>(null);
  const [panning, setPanning] = useState(false);

  const [live, setLive] = useState<{ path: string; box: ItemBox } | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const [dragging, setDragging] = useState<BoardItem | null>(null);
  const [hoverMachine, setHoverMachine] = useState<string | null>(null);
  /** The folder a held card would drop into; undefined when none. */
  const [hoverFolder, setHoverFolder] = useState<string | undefined>(undefined);
  const [ghost, setGhost] = useState<{ x: number; y: number } | null>(null);

  const [dockOpen, setDockOpen] = useState(false);
  const dockOpenRef = useRef(false);
  const [panelOpen, setPanelOpen] = useState(true);
  const panelOpenRef = useRef(true);
  // The file open in the viewer, plus the files it was reached from by following links.
  const [viewerStack, setViewerStack] = useState<string[]>([]);
  const viewer = viewerStack.length ? viewerStack[viewerStack.length - 1] : null;
  const setViewer = useCallback((next: string | null | ((current: string | null) => string | null)) => {
    setViewerStack((stack) => {
      const current = stack.length ? stack[stack.length - 1] : null;
      const value = typeof next === 'function' ? next(current) : next;
      return value ? [value] : [];
    });
  }, []);
  const openFromLink = useCallback((path: string) => {
    sfx('click', 0.4);
    setViewerStack((stack) => (stack[stack.length - 1] === path ? stack : [...stack, path].slice(-20)));
  }, []);
  const viewerBack = useCallback(() => setViewerStack((stack) => stack.slice(0, -1)), []);
  const [armed, setArmed] = useState<string | null>(null);
  const [pending, setPending] = useState<{ file: string; machineId: string } | null>(null);
  const [sending, setSending] = useState(false);
  const [osDrop, setOsDrop] = useState(false);
  const [uploading, setUploading] = useState(0);
  const [stats, setStats] = useState<Record<string, ModelStats>>({});
  const statsRef = useRef(stats);
  const [organizing, setOrganizing] = useState<string | null>(null);
  const organizingRef = useRef(false);
  const [undo, setUndo] = useState<OrganizeUndo | null>(null);
  const [namingFolder, setNamingFolder] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => { projectRef.current = project; }, [project]);
  useEffect(() => { viewRef.current = view; }, [view]);
  useEffect(() => { dockOpenRef.current = dockOpen; }, [dockOpen]);
  useEffect(() => { panelOpenRef.current = panelOpen; }, [panelOpen]);
  useEffect(() => { dirRef.current = dir; }, [dir]);
  useEffect(() => { statsRef.current = stats; }, [stats]);

  const apply = useCallback((next: Project) => {
    const text = JSON.stringify(next);
    if (text === lastJson.current) return;
    lastJson.current = text;
    setProject(next);
  }, []);

  const fail = useCallback((result: api.Failure) => {
    notify('Projects', result.error, 'error');
  }, []);

  const mutate = useCallback(async <T extends { project: Project }>(call: Promise<T | api.Failure>): Promise<T | null> => {
    saving.current += 1;
    try {
      const result = await call;
      if (api.failed(result)) { fail(result); return null; }
      apply(result.project);
      return result;
    } finally {
      saving.current -= 1;
    }
  }, [apply, fail]);

  const patch = useCallback((body: Record<string, unknown>) => {
    void mutate(api.patchProject(id, body));
  }, [id, mutate]);

  // ── View: pan, zoom, fit ──────────────────────────────────────────────────
  const fit = useCallback((p: Project = projectRef.current, where: string = dirRef.current) => {
    const host = hostRef.current;
    if (!host) return;
    const boxes = Object.entries(p.layout).filter(([key]) => dirOf(key) === where).map(([, box]) => box);
    const inset = panelOpenRef.current ? PANEL_WIDTH : 0;
    const W = host.clientWidth - inset;
    const H = host.clientHeight - 70;
    if (!boxes.length) { setView({ tx: inset + 20, ty: 20, z: 1 }); return; }
    const minX = Math.min(...boxes.map((b) => b.x));
    const minY = Math.min(...boxes.map((b) => b.y));
    const maxX = Math.max(...boxes.map((b) => b.x + b.w));
    const maxY = Math.max(...boxes.map((b) => b.y + b.h));
    const pad = 70;
    const z = clampZoom(Math.min(1, (W - pad * 2) / (maxX - minX), (H - pad * 2) / (maxY - minY)));
    setView({
      z,
      tx: inset + (W - (maxX - minX) * z) / 2 - minX * z,
      ty: (H - (maxY - minY) * z) / 2 - minY * z + 10,
    });
  }, []);

  // Restore the last view of this project, or frame everything on first open.
  useEffect(() => {
    const t = window.setTimeout(() => {
      const saved = loadView(id);
      if (saved) setView(saved);
      else fit(projectRef.current, '');
    }, 0);
    return () => window.clearTimeout(t);
  }, [id, fit]);

  useEffect(() => {
    if (dir !== '') return;
    const t = window.setTimeout(() => {
      try { localStorage.setItem(`jarvis_project_view_${id}`, JSON.stringify(view)); } catch { /* private mode */ }
    }, 400);
    return () => window.clearTimeout(t);
  }, [id, view, dir]);

  /** Steps into a subfolder (or back out) and frames what is there. */
  const enter = useCallback((next: string) => {
    sfx('click', 0.4);
    dirRef.current = next;
    setDir(next);
    fit(projectRef.current, next);
  }, [fit]);

  // If the folder being viewed is renamed or removed elsewhere, step back out to one that exists.
  const folderPaths = useMemo(() => new Set(project.folders.map((f) => f.path)), [project.folders]);
  useEffect(() => {
    if (dir === '' || folderPaths.has(dir)) return;
    let up = dirOf(dir);
    while (up && !folderPaths.has(up)) up = dirOf(up);
    const t = window.setTimeout(() => enter(up), 0);
    return () => window.clearTimeout(t);
  }, [dir, folderPaths, enter]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const onWheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement).closest('.pj-mission, .pj-dock, .pj-settings, .pj-viewer-layer')) return;
      e.preventDefault();
      const rect = host.getBoundingClientRect();
      setView((v) => {
        if (e.ctrlKey || e.metaKey) {
          const z = clampZoom(v.z * Math.exp(-e.deltaY * 0.01));
          const px = e.clientX - rect.left;
          const py = e.clientY - rect.top;
          return { z, tx: px - ((px - v.tx) / v.z) * z, ty: py - ((py - v.ty) / v.z) * z };
        }
        return { ...v, tx: v.tx - e.deltaX, ty: v.ty - e.deltaY };
      });
    };
    host.addEventListener('wheel', onWheel, { passive: false });
    return () => host.removeEventListener('wheel', onWheel);
  }, []);

  const zoomBy = (factor: number) => {
    const host = hostRef.current;
    if (!host) return;
    const px = host.clientWidth / 2;
    const py = host.clientHeight / 2;
    setView((v) => {
      const z = clampZoom(v.z * factor);
      return { z, tx: px - ((px - v.tx) / v.z) * z, ty: py - ((py - v.ty) / v.z) * z };
    });
  };

  const onBackgroundDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || e.target !== e.currentTarget) return;
    const host = hostRef.current;
    if (!host) return;
    const rect = host.getBoundingClientRect();
    const start = { x: e.clientX, y: e.clientY, tx: viewRef.current.tx, ty: viewRef.current.ty };
    // A touch that starts at the bottom edge and moves up pulls the machines out.
    const edgeSwipe = e.pointerType === 'touch' && e.clientY > rect.bottom - 70;
    if (!edgeSwipe) setPanning(true);
    const move = (ev: PointerEvent) => {
      if (edgeSwipe) {
        if (ev.clientY - start.y < -50) setDockOpen(true);
        return;
      }
      setView((v) => ({ ...v, tx: start.tx + ev.clientX - start.x, ty: start.ty + ev.clientY - start.y }));
    };
    const up = () => {
      setPanning(false);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  // ── Moving, resizing and dropping cards ───────────────────────────────────
  const onItemDown = useCallback((e: React.PointerEvent, item: BoardItem, mode: 'move' | 'resize') => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const box = projectRef.current.layout[item.path];
    if (!box) return;
    const drag: DragState = { item, mode, startX: e.clientX, startY: e.clientY, box, moved: false, openedDock: false };
    dragRef.current = drag;
    const file = item.file;

    /** What the pointer is over that would take this card: a machine, or a folder. */
    const targetUnder = (x: number, y: number) => {
      let machine: Machine | null = null;
      let folder: string | undefined;
      let overDock = false;
      for (const el of document.elementsFromPoint(x, y) as HTMLElement[]) {
        if (el.closest('.pj-dock')) overDock = true;
        const m = el.closest<HTMLElement>('[data-machine-id]');
        if (m && file && !machine) {
          const found = findMachine(m.dataset.machineId ?? '');
          if (found && machineAccepts(found, file)) machine = found;
        }
        const f = el.closest<HTMLElement>('[data-folder-path]');
        if (f && folder === undefined && !machine) {
          const target = f.dataset.folderPath ?? '';
          // Not itself, not something inside itself, and not where it already is.
          if (target !== item.path && !target.startsWith(`${item.path}/`) && target !== dirOf(item.path)) folder = target;
        }
      }
      return { machine, folder: machine ? undefined : folder, overDock };
    };

    const move = (ev: PointerEvent) => {
      const z = viewRef.current.z;
      const dx = ev.clientX - drag.startX;
      const dy = ev.clientY - drag.startY;
      if (!drag.moved) {
        if (Math.hypot(dx, dy) < 5) return;
        drag.moved = true;
        if (mode === 'move') {
          setDragging(item);
          // Machines slide out by themselves when something they can take is picked up.
          if (file && anyMachineAccepts(file) && !dockOpenRef.current) {
            drag.openedDock = true;
            setDockOpen(true);
          }
        }
      }
      if (mode === 'resize') {
        setLive({ path: item.path, box: { ...box, w: Math.max(120, box.w + dx / z), h: Math.max(120, box.h + dy / z) } });
        return;
      }
      setLive({ path: item.path, box: { ...box, x: box.x + dx / z, y: box.y + dy / z } });
      const { machine, folder, overDock } = targetUnder(ev.clientX, ev.clientY);
      setHoverMachine(machine?.id ?? null);
      setHoverFolder(folder);
      const rect = hostRef.current?.getBoundingClientRect();
      setGhost(overDock ? { x: ev.clientX - (rect?.left ?? 0), y: ev.clientY - (rect?.top ?? 0) } : null);
    };

    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      dragRef.current = null;
      setDragging(null);
      setHoverMachine(null);
      setHoverFolder(undefined);
      setGhost(null);
      setLive(null);

      if (!drag.moved) {
        if (mode !== 'move' || ev.type !== 'pointerup') return;
        if (file) { sfx('click', 0.4); setViewer(item.path); }
        else enter(item.path);
        return;
      }
      const z = viewRef.current.z;
      const dx = (ev.clientX - drag.startX) / z;
      const dy = (ev.clientY - drag.startY) / z;

      if (mode === 'move') {
        const { machine, folder, overDock } = targetUnder(ev.clientX, ev.clientY);
        if (machine && file) {
          sfx('select', 0.6);
          setPending({ file: item.path, machineId: machine.id });
          return;
        }
        if (drag.openedDock) setDockOpen(false);
        if (folder !== undefined) {
          sfx('select', 0.5);
          void mutate(api.movePaths(id, [item.path], folder));
          return;
        }
        // Let go over the dock but not on a machine: the card goes back where it was.
        if (overDock) return;
      }

      const next: ItemBox =
        mode === 'move'
          ? { ...box, x: snap(box.x + dx), y: snap(box.y + dy) }
          : { ...box, w: Math.max(120, snap(box.w + dx)), h: Math.max(120, snap(box.h + dy)) };
      setProject((p) => ({ ...p, layout: { ...p.layout, [item.path]: next } }));
      void mutate(api.saveLayout(id, { [item.path]: next }));
    };

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }, [id, mutate, enter, setViewer]);

  const onStats = useCallback((path: string, s: ModelStats) => {
    setStats((prev) => (prev[path] ? prev : { ...prev, [path]: s }));
  }, []);

  // A picture's card starts at a stock size; once the picture loads, the card
  // takes its real proportions so nothing is letterboxed.
  const onImageSize = useCallback((path: string, w: number, h: number) => {
    const box = projectRef.current.layout[path];
    if (!box || !w || !h || box.w !== 280 || box.h !== 220) return;
    const height = Math.min(520, Math.max(120, Math.round((box.w * h) / w))) + 26;
    if (Math.abs(height - box.h) < 4) return;
    const next = { ...box, h: height };
    setProject((p) => ({ ...p, layout: { ...p.layout, [path]: next } }));
    void mutate(api.saveLayout(id, { [path]: next }));
  }, [id, mutate]);

  const removeFile = useCallback((file: ProjectFile) => {
    void mutate(api.deletePath(id, file.path)).then((ok) => {
      if (ok) notify('Moved to trash', `${file.name} is in the projects trash folder if you need it back.`, 'info', 5000);
    });
    setViewer((v) => (v === file.path ? null : v));
  }, [id, mutate, setViewer]);

  const removeFolder = useCallback((folder: ProjectFolder) => {
    void mutate(api.deletePath(id, folder.path)).then((ok) => {
      if (ok) notify('Folder moved to trash', `${folder.name} and its ${folder.count} file${folder.count === 1 ? '' : 's'} are in the projects trash folder if you need them back.`, 'info', 6000);
    });
  }, [id, mutate]);

  // ── Adding files and folders ──────────────────────────────────────────────
  const toWorld = useCallback((clientX: number, clientY: number) => {
    const rect = hostRef.current?.getBoundingClientRect();
    const v = viewRef.current;
    return { x: (clientX - (rect?.left ?? 0) - v.tx) / v.z, y: (clientY - (rect?.top ?? 0) - v.ty) / v.z };
  }, []);

  const addFiles = useCallback(async (incoming: Incoming[], at?: { x: number; y: number }) => {
    if (!incoming.length) return;
    const target = dirRef.current;
    setUploading((n) => n + incoming.length);
    sfx('hologram', 0.5);
    for (const { file, relPath } of incoming) {
      // Every file is sent with the drop point; the server slides each one to the nearest gap.
      await mutate(api.uploadFile(id, file, { dir: target, relPath, spot: at }));
      setUploading((n) => n - 1);
    }
  }, [id, mutate]);

  const centre = useCallback(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    const rect = host.getBoundingClientRect();
    const at = toWorld(rect.left + (host.clientWidth + (panelOpenRef.current ? PANEL_WIDTH : 0)) / 2, rect.top + host.clientHeight / 2);
    return { x: at.x - 140, y: at.y - 110 };
  }, [toWorld]);

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (isTyping(e.target)) return;
      const files = Array.from(e.clipboardData?.files ?? []);
      if (!files.length) return;
      e.preventDefault();
      void addFiles(files.map((file) => ({ file })), centre());
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [addFiles, centre]);

  const newNote = async () => {
    const result = await mutate(api.writeTextFile(id, dirRef.current ? `${dirRef.current}/Note.md` : 'Note.md', ''));
    if (result) setViewer(result.file.path);
  };

  const makeFolder = async (name: string) => {
    setNamingFolder(null);
    if (!name.trim()) return;
    await mutate(api.makeFolder(id, dirRef.current, name.trim()));
  };

  const renameDir = useCallback((name: string) => {
    void mutate(api.renamePath(id, dirRef.current, name)).then((result) => {
      if (result) { dirRef.current = result.path; setDir(result.path); }
    });
  }, [id, mutate]);

  const tidy = useCallback(async (who: 'user' | 'jarvis' = 'user') => {
    const result = await mutate(api.tidy(id, dirRef.current, who));
    if (result) fit(result.project);
  }, [id, mutate, fit]);

  // ── Jarvis organizes the project ──────────────────────────────────────────
  // He reads the file list, asks to see files whose names say nothing, and is
  // shown small pictures of just those. The pictures are drawn here in the
  // browser (a shrunken image, or four views of a model on one sheet), so the
  // only thing that uses the account's AI allowance is the deciding itself.
  const organize = useCallback(async () => {
    if (organizingRef.current) return;
    organizingRef.current = true;
    const report = (detail: Omit<OrganizedDetail, 'id'>) =>
      window.dispatchEvent(new CustomEvent<OrganizedDetail>(ORGANIZED_EVENT, { detail: { id, ...detail } }));
    try {
      report({ started: true });
      setOrganizing('Reading the file list…');
      sfx('calculating', 0.4);
      const dims = Object.fromEntries(Object.entries(statsRef.current).map(([path, s]) => [path, formatDims(s.size)]));
      let answer = await api.planOrganize(id, dims);
      if (api.failed(answer)) throw new Error(answer.error);

      if (answer.inspect?.length) {
        const previews: Record<string, string> = {};
        const files = new Map(projectRef.current.files.map((f) => [f.path, f]));
        for (const [i, path] of answer.inspect.entries()) {
          const file = files.get(path);
          if (!file) continue;
          setOrganizing(`Looking at ${file.name} (${i + 1} of ${answer.inspect.length})…`);
          const url = fileUrl(id, path, file.mtime);
          let picture: string | null = null;
          if (file.kind === 'image') {
            picture = await shrinkImage(url);
          } else if (file.kind === 'model') {
            const loaded = await loadModel(url, file.ext);
            if (loaded.ok) picture = renderContactSheet(loaded.model);
            else if (loaded.thumbnail) picture = await shrinkImage(loaded.thumbnail);
          }
          if (picture) previews[path] = picture;
          // Let the page draw between renders so the status line keeps up.
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
        setOrganizing('Deciding on names and folders…');
        answer = await api.planOrganize(id, dims, previews);
        if (api.failed(answer)) throw new Error(answer.error);
      }

      const plan = answer.plan;
      if (!plan) throw new Error('Jarvis did not come back with a plan. Try again.');
      if (!plan.renames.length && !plan.folders.length) {
        const summary = plan.summary || 'Everything already has a clear name and place.';
        notify('Nothing to organize', summary, 'info', 7000);
        report({ summary });
        return;
      }

      setOrganizing('Moving things into place…');
      const result = await mutate(api.applyOrganize(id, plan));
      if (!result) throw new Error('The changes could not be made.');
      setUndo(result.undo.moves.length ? result.undo : null);
      dirRef.current = '';
      setDir('');
      fit(result.project, '');
      const counted = [
        result.renamed ? `renamed ${result.renamed} file${result.renamed === 1 ? '' : 's'}` : '',
        result.moved ? `sorted ${result.moved} into folders` : '',
      ].filter(Boolean).join(' and ');
      const summary = plan.summary || (counted ? `I ${counted}.` : 'Nothing needed changing.');
      sfx('select_confirm', 0.7);
      notify('Project organized', `${summary} You can undo this from the side panel.`, 'success', 10000);
      report({ summary });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Organizing failed.';
      notify('Could not organize', message, 'error', 9000);
      report({ error: message });
    } finally {
      organizingRef.current = false;
      setOrganizing(null);
    }
  }, [id, mutate, fit]);

  const undoOrganize = async () => {
    if (!undo) return;
    const result = await mutate(api.undoOrganize(id, undo));
    if (!result) return;
    setUndo(null);
    dirRef.current = '';
    setDir('');
    fit(result.project, '');
    notify('Put back', 'Names, folders and layout are as they were before Jarvis organized.', 'info', 6000);
  };

  // ── Keeping in step with the folder ───────────────────────────────────────
  // Jarvis (or Finder) can add files at any time, so the folder is re-read
  // every few seconds and whenever a voice command says something changed.
  const refresh = useCallback(async () => {
    if (dragRef.current || saving.current > 0 || organizingRef.current) return;
    const result = await api.getProject(id);
    if (dragRef.current || saving.current > 0 || organizingRef.current) return;
    if (api.failed(result)) {
      if (result.error.includes('does not exist')) onGone();
      return;
    }
    apply(result.project);
  }, [id, apply, onGone]);

  useEffect(() => {
    void api.patchProject(id, { active: true });
    const timer = window.setInterval(() => void refresh(), 4000);
    const onCommand = (e: Event) => {
      const detail = (e as CustomEvent<ProjectsCommand>).detail;
      if (detail?.command === 'refresh') void refresh();
      if (detail?.command === 'tools') setDockOpen(detail.show);
      if (detail?.command === 'organize' && detail.id === id) void organize();
      if (detail?.command === 'tidy' && detail.id === id) void tidy('jarvis');
      if (detail?.command === 'enter' && detail.id === id && detail.dir !== dirRef.current) {
        // A folder Jarvis has just made is not known here until a refresh brings it in.
        void refresh().then(() => window.setTimeout(() => {
          if (detail.dir === '' || projectRef.current.folders.some((f) => f.path === detail.dir)) enter(detail.dir);
        }, 80));
      }
    };
    window.addEventListener(PROJECTS_EVENT, onCommand);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener(PROJECTS_EVENT, onCommand);
    };
  }, [id, refresh, organize, tidy, enter]);

  // ── Keys ──────────────────────────────────────────────────────────────────
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (pending) setPending(null);
        else if (viewerStack.length > 1) viewerBack();
        else if (viewer) setViewer(null);
        else if (armed) setArmed(null);
        else if (dockOpen) setDockOpen(false);
        else if (dirRef.current && !isTyping(e.target)) enter(dirOf(dirRef.current));
        return;
      }
      if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey || viewer || pending) return;
      const key = e.key.toLowerCase();
      if (key === 't') { setDockOpen((o) => !o); sfx('slide1', 0.4); }
      if (key === 'f') fit();
      if (key === 'm') setPanelOpen((o) => !o);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pending, viewer, viewerStack.length, viewerBack, setViewer, armed, dockOpen, fit, enter]);

  // ── Sending to a machine ──────────────────────────────────────────────────
  const fileByPath = useMemo(() => new Map(project.files.map((f) => [f.path, f])), [project.files]);
  const viewerFile = viewer ? fileByPath.get(viewer) ?? null : null;
  const armedFile = armed ? fileByPath.get(armed) ?? null : null;
  const pendingFile = pending ? fileByPath.get(pending.file) ?? null : null;
  const pendingMachine = pending ? findMachine(pending.machineId) : null;

  const send = async (settings: JobSettings) => {
    if (!pendingFile || !pendingMachine) return;
    setSending(true);
    const result = await mutate(api.sendJob(id, pendingFile.path, pendingMachine.id, settings));
    setSending(false);
    if (!result) return;
    setPending(null);
    setArmed(null);
    setDockOpen(false);
    sfx('select_confirm', 0.7);
    notify(`${pendingFile.name} → ${pendingMachine.name}`, `${result.handoff.text}. The job is saved on the project.`, result.handoff.kind === 'none' ? 'warn' : 'success', 8000);
    if (result.handoff.kind === 'cnc') {
      window.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { page: 'cnc', ncFile: result.handoff.path } }));
    }
  };

  const pickMachine = (machine: Machine) => {
    if (!armedFile) return;
    sfx('select', 0.6);
    setPending({ file: armedFile.path, machineId: machine.id });
  };

  // ── Asking Jarvis ─────────────────────────────────────────────────────────
  const ask = (kind: 'next' | 'plan') => {
    const p = projectRef.current;
    const open = p.tasks.filter((t) => !t.done).map((t) => t.text);
    const done = p.tasks.filter((t) => t.done).map((t) => t.text);
    const context =
      `The user is on the Projects page with the project "${p.name}" open` +
      (p.description ? ` (${p.description})` : '') + '. ' +
      `Files: ${p.files.slice(0, 40).map((f) => f.path).join(', ') || 'none yet'}. ` +
      `Open steps: ${open.slice(0, 20).join('; ') || 'none'}. Finished steps: ${done.slice(0, 20).join('; ') || 'none'}. ` +
      (p.notes.trim() ? `Notes: ${p.notes.trim().slice(0, 500)}. ` : '');
    askJarvis(
      kind === 'next'
        ? `${context}They pressed "Tell me what's next". In two or three sentences, tell them the single most useful thing to do next to finish this project, and why.`
        : `${context}They pressed "Plan the build". Work out five to eight concrete steps that would take this project to finished. If you have the project_command tool, add them with action "add_tasks" and then say in one sentence what you added. If you do not have it, read the steps out briefly.`,
    );
  };

  // ── What is on screen ─────────────────────────────────────────────────────
  const folders = useMemo(() => project.folders.filter((f) => f.dir === dir), [project.folders, dir]);
  const files = useMemo(() => project.files.filter((f) => f.dir === dir), [project.files, dir]);
  const crumbs = useMemo(() => {
    const parts = dir ? dir.split('/') : [];
    return [{ label: project.name, path: '' }, ...parts.map((part, i) => ({ label: part, path: parts.slice(0, i + 1).join('/') }))];
  }, [dir, project.name]);
  const minor = GRID * view.z;
  const major = GRID * 5 * view.z;
  const gridPos = `${view.tx}px ${view.ty}px`;
  const leftInset = panelOpen ? PANEL_WIDTH : 96;
  const empty = folders.length === 0 && files.length === 0 && !uploading;

  return (
    <div
      ref={hostRef}
      className={`pj-blueprint ${panning ? 'is-panning' : ''}`}
      onPointerDown={onBackgroundDown}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        if (!osDrop) setOsDrop(true);
      }}
      onDragLeave={(e) => { if (e.currentTarget === e.target || !e.currentTarget.contains(e.relatedTarget as Node | null)) setOsDrop(false); }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setOsDrop(false);
        const at = toWorld(e.clientX, e.clientY);
        const spot = { x: at.x - 130, y: at.y - 110 };
        const entries = entriesOf(e.dataTransfer);
        // Browsers without folder support still hand over plain files.
        const plain = Array.from(e.dataTransfer.files).map((file) => ({ file }));
        void (async () => {
          if (!entries.length) { await addFiles(plain, spot); return; }
          const { incoming, cut } = await readEntries(entries);
          if (cut) notify('Large folder', `Only the first ${MAX_DROPPED_FILES} files were added.`, 'warn', 8000);
          await addFiles(incoming, spot);
        })();
      }}
      style={{
        backgroundImage: [
          'linear-gradient(rgba(var(--accent-rgb),0.17) 1px, transparent 1px)',
          'linear-gradient(90deg, rgba(var(--accent-rgb),0.17) 1px, transparent 1px)',
          ...(minor >= 9
            ? ['linear-gradient(rgba(var(--accent-rgb),0.055) 1px, transparent 1px)', 'linear-gradient(90deg, rgba(var(--accent-rgb),0.055) 1px, transparent 1px)']
            : []),
        ].join(','),
        backgroundSize: [`${major}px ${major}px`, `${major}px ${major}px`, ...(minor >= 9 ? [`${minor}px ${minor}px`, `${minor}px ${minor}px`] : [])].join(','),
        backgroundPosition: [gridPos, gridPos, ...(minor >= 9 ? [gridPos, gridPos] : [])].join(','),
      }}
    >
      <div className="pj-blueprint-vignette" />
      <div className="pj-blueprint-scan" key={`scan-${dir}`} />

      <div className="pj-world" style={{ transform: `translate(${view.tx}px, ${view.ty}px) scale(${view.z})` }}>
        {folders.map((folder, index) => {
          const box = live?.path === folder.path ? live.box : project.layout[folder.path];
          if (!box) return null;
          return (
            <FolderCard
              key={folder.path}
              projectId={id}
              folder={folder}
              box={box}
              index={index}
              dragging={dragging?.path === folder.path}
              dropTarget={hoverFolder === folder.path}
              onPointerDown={onItemDown}
              onDelete={removeFolder}
            />
          );
        })}
        {files.map((file, index) => {
          const box = live?.path === file.path ? live.box : project.layout[file.path];
          if (!box) return null;
          const held = dragging?.path === file.path;
          return (
            <ItemCard
              key={file.path}
              projectId={id}
              file={file}
              box={box}
              index={folders.length + index}
              dragging={held}
              overMachine={held && (!!ghost || hoverFolder !== undefined)}
              onPointerDown={onItemDown}
              onDelete={removeFile}
              onStats={onStats}
              onImageSize={onImageSize}
            />
          );
        })}
      </div>

      {empty && (
        <div className="pj-empty" style={{ marginLeft: panelOpen ? PANEL_WIDTH / 2 : 0 }} onPointerDown={(e) => e.stopPropagation()}>
          <p className="jv-title text-[20px] font-semibold text-[var(--jv-ink)]">
            {dir ? 'This folder is empty' : 'Drop files or whole folders here'}
          </p>
          <p className="mx-auto mt-2 max-w-[42ch] text-[13.5px] leading-relaxed text-[var(--jv-faint)]">
            Pictures, STL and 3MF models, PDFs, code, G-code. Models spin as holograms; everything else opens when you click it.
            You can also paste, or ask Jarvis to add something to this project.
          </p>
          <div className="mt-5 flex justify-center gap-2">
            <button type="button" className="jv-btn primary" onClick={() => fileInput.current?.click()}>Add files</button>
            <button type="button" className="jv-btn" onClick={() => void newNote()}>New note</button>
          </div>
        </div>
      )}

      {organizing && (
        <div className="pj-organizing">
          <div className="pj-organizing-pill" style={{ marginLeft: panelOpen ? PANEL_WIDTH / 2 : 0 }}>
            <span className="pj-loader" style={{ width: 16, height: 16 }} />
            {organizing}
          </div>
        </div>
      )}

      <Crumbs
        crumbs={crumbs}
        dir={dir}
        left={panelOpen ? PANEL_WIDTH : 150}
        dragging={!!dragging}
        dropPath={hoverFolder}
        onEnter={enter}
        onRename={renameDir}
      />

      {/* Drawing title block */}
      <dl className="pj-titleblock" onPointerDown={(e) => e.stopPropagation()}>
        <div className="wide"><dt>Project</dt><dd>{project.name}</dd></div>
        {dir && <div className="wide"><dt>Folder</dt><dd>{dir}</dd></div>}
        <div><dt>Files</dt><dd>{project.files.length}</dd></div>
        <div><dt>Scale</dt><dd>{Math.round(view.z * 100)}%</dd></div>
      </dl>

      {/* Tools along the bottom; the machines dock takes their place when it is open */}
      {!dockOpen && (
        <div className="pj-toolbar" style={{ left: leftInset }} onPointerDown={(e) => e.stopPropagation()}>
          <div className="pj-toolbar-bar">
            <button type="button" className="jv-btn sm primary" onClick={() => fileInput.current?.click()}>
              {uploading ? `Adding ${uploading}…` : 'Add files'}
            </button>
            {namingFolder === null ? (
              <button type="button" className="jv-btn sm" onClick={() => setNamingFolder('')}>New folder</button>
            ) : (
              <input
                autoFocus
                className="jv-input"
                style={{ height: 30, width: 150, fontSize: 12.5 }}
                placeholder="Folder name"
                value={namingFolder}
                onChange={(e) => setNamingFolder(e.target.value)}
                onBlur={() => void makeFolder(namingFolder)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') e.currentTarget.blur();
                  if (e.key === 'Escape') setNamingFolder(null);
                }}
              />
            )}
            <button type="button" className="jv-btn sm" onClick={() => void newNote()}>New note</button>
            <span className="pj-toolbar-sep" />
            <button type="button" className="jv-btn sm" onClick={() => void tidy()} title="Arrange the cards in neat rows">Tidy</button>
            <button type="button" className="jv-btn sm" onClick={() => fit()} title="Frame everything (F)">Fit</button>
            <button type="button" className="jv-icon-btn" style={{ width: 30, height: 30 }} onClick={() => zoomBy(1 / 1.25)} aria-label="Zoom out">−</button>
            <button type="button" className="jv-icon-btn" style={{ width: 30, height: 30 }} onClick={() => zoomBy(1.25)} aria-label="Zoom in">+</button>
            <span className="pj-toolbar-sep" />
            <button type="button" className="jv-btn sm" onClick={() => { setDockOpen(true); sfx('slide1', 0.4); }} title="Show your machines (T)">
              Machines <span className="pj-kbd">T</span>
            </button>
          </div>
        </div>
      )}
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? []);
          e.target.value = '';
          void addFiles(picked.map((file) => ({ file })));
        }}
      />

      {panelOpen ? (
        <MissionPanel
          key={project.id}
          project={project}
          organizing={organizing}
          canUndoOrganize={!!undo}
          onOrganize={() => void organize()}
          onUndoOrganize={() => void undoOrganize()}
          onPatch={patch}
          onAsk={ask}
          onRevealFolder={() => void api.patchProject(id, { reveal: true })}
          onTrashProject={() => {
            void api.deleteProject(id).then((result) => {
              if (api.failed(result)) { fail(result); return; }
              notify('Project moved to trash', `${project.name} is in the projects trash folder if you need it back.`, 'info', 6000);
              onGone();
            });
          }}
          onCollapse={() => setPanelOpen(false)}
        />
      ) : (
        <button type="button" className="jv-btn sm pj-mission-tab" onPointerDown={(e) => e.stopPropagation()} onClick={() => setPanelOpen(true)} title="Show Jarvis and the checklist (M)">
          Jarvis &amp; steps
        </button>
      )}

      <ToolDock
        open={dockOpen}
        candidate={dragging?.file ?? armedFile}
        armed={!!armedFile && !dragging}
        hoverId={hoverMachine}
        leftInset={leftInset}
        onToggle={() => { setDockOpen((o) => !o); sfx('slide1', 0.4); }}
        onPick={pickMachine}
        onCancelArmed={() => setArmed(null)}
      />

      <AnimatePresence>
        {pendingFile && pendingMachine && (
          <QuickSettings
            key={`${pendingFile.path}-${pendingMachine.id}`}
            projectId={id}
            file={pendingFile}
            machine={pendingMachine}
            stats={stats[pendingFile.path] ?? null}
            busy={sending}
            onSend={(settings) => void send(settings)}
            onCancel={() => setPending(null)}
          />
        )}
      </AnimatePresence>

      {osDrop && (
        <div className="pj-drop">
          <p className="jv-title jv-glow-text text-[22px] font-semibold uppercase tracking-[0.16em]">
            Release to add to {dir ? baseOf(dir) : project.name}
          </p>
        </div>
      )}

      {ghost && dragging && (
        <div className="pj-ghost" style={{ left: ghost.x, top: ghost.y }}>
          {dragging.name}
        </div>
      )}

      <div className="pj-viewer-layer">
        <AnimatePresence>
          {viewerFile && (
            <FileViewer
              key={viewerFile.path}
              projectId={id}
              file={viewerFile}
              canSend={anyMachineAccepts(viewerFile)}
              onClose={() => setViewer(null)}
              onRename={async (to) => {
                const result = await mutate(api.renamePath(id, viewerFile.path, to));
                if (!result) return false;
                setViewerStack((stack) => [...stack.slice(0, -1), result.path]);
                return true;
              }}
              files={project.files}
              onOpenPath={openFromLink}
              onBack={viewerStack.length > 1 ? viewerBack : undefined}
              backLabel={viewerStack.length > 1 ? baseOf(viewerStack[viewerStack.length - 2]).replace(/\.[^.]+$/, '') : undefined}
              onDelete={() => removeFile(viewerFile)}
              onReveal={() => void api.revealPath(id, viewerFile.path)}
              onSend={() => { setArmed(viewerFile.path); setViewer(null); setDockOpen(true); }}
              onSaveText={async (content) => !!(await mutate(api.writeTextFile(id, viewerFile.path, content, true)))}
            />
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
