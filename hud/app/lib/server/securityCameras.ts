/**
 * Cameras published by browsers on this Jarvis host.
 *
 * A tablet captures its own camera and posts JPEG frames here. Every other
 * screen on the same host reads them back. The camera stays in the list until
 * that device removes it. Frames stay in memory.
 */

import fs from 'fs';
import path from 'path';
import { isPlainObject, readJsonFile, writeJsonAtomic } from './jsonFile';

const STALE_MS = 8_000;
const MAX_CAMERAS = 8;
export const MAX_FRAME_BYTES = 200 * 1024;

type StoredCamera = {
  id: string;
  name: string;
  publisherId: string;
  createdAt: number;
  updatedAt: number;
  frame: Buffer | null;
  motionAt: number;
  motionClaimedAt: number;
  sensitivity: number;
};

type SavedCamera = {
  id: string;
  name: string;
  publisherId: string;
  createdAt: number;
  sensitivity?: number;
};

export type SecurityCameraInfo = {
  id: string;
  name: string;
  live: boolean;
  updatedAt: number;
  motionAt: number;
  mine: boolean;
  /** 0 barely notices movement. 100 trips on small changes. */
  sensitivity: number;
};

const g = globalThis as typeof globalThis & {
  _jarvisSecurityCameras?: Map<string, StoredCamera>;
};

function dataFile(): string {
  const base = process.env.JARVIS_DATA_DIR || process.cwd();
  return path.join(base, 'jarvis-security-cameras', 'index.json');
}

/**
 * True when the saved camera list exists but could not be read. Saving is then
 * refused, so the cameras still in that file are not replaced by whatever is
 * added during this run.
 */
let savedListDamaged = false;

function readSaved(): SavedCamera[] {
  try {
    const parsed = readJsonFile<{ cameras?: SavedCamera[] }>(
      dataFile(),
      { cameras: [] },
      (value) => isPlainObject(value) && Array.isArray(value.cameras),
    );
    savedListDamaged = false;
    return (parsed.cameras ?? []).filter(
      (cam) => cam && typeof cam.id === 'string' && typeof cam.publisherId === 'string',
    );
  } catch (err) {
    savedListDamaged = true;
    console.error('[SecurityCameras]', err instanceof Error ? err.message : err);
    return [];
  }
}

function writeSaved(): void {
  if (savedListDamaged) {
    console.error('[SecurityCameras] Not saving: the saved camera list is damaged and was left untouched.');
    return;
  }
  const cameras = [...store().values()].map((cam) => ({
    id: cam.id,
    name: cam.name,
    publisherId: cam.publisherId,
    createdAt: cam.createdAt,
    sensitivity: cam.sensitivity ?? DEFAULT_SENSITIVITY,
  }));
  const file = dataFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeJsonAtomic(file, { cameras });
}

const DEFAULT_SENSITIVITY = 20;

function clampSensitivity(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return DEFAULT_SENSITIVITY;
  return Math.min(100, Math.max(0, Math.round(n)));
}

function store(): Map<string, StoredCamera> {
  if (!g._jarvisSecurityCameras) {
    const map = new Map<string, StoredCamera>();
    for (const saved of readSaved()) {
      map.set(saved.id, {
        ...saved,
        sensitivity: clampSensitivity(saved.sensitivity),
        updatedAt: 0,
        frame: null,
        motionAt: 0,
        motionClaimedAt: 0,
      });
    }
    g._jarvisSecurityCameras = map;
  }
  return g._jarvisSecurityCameras;
}

export function sanitizeCameraName(value: unknown): string {
  const raw = typeof value === 'string' ? value : '';
  const cleaned = raw.replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
  return cleaned || 'Camera';
}

export function isPublisherId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f-]{16,80}$/i.test(value);
}

function info(cam: StoredCamera, publisherId: string | null, now: number): SecurityCameraInfo {
  return {
    id: cam.id,
    name: cam.name,
    live: cam.frame != null && now - cam.updatedAt < STALE_MS,
    updatedAt: cam.updatedAt,
    motionAt: cam.motionAt,
    mine: publisherId != null && cam.publisherId === publisherId,
    sensitivity: cam.sensitivity ?? DEFAULT_SENSITIVITY,
  };
}

export function listCameras(publisherId: string | null): SecurityCameraInfo[] {
  const now = Date.now();
  return [...store().values()].map((cam) => info(cam, publisherId, now));
}

export function registerCamera(
  name: string,
  publisherId: string,
): { ok: true; camera: SecurityCameraInfo } | { ok: false; error: string; status: number } {
  const existing = [...store().values()].find((cam) => cam.publisherId === publisherId);
  if (existing) {
    existing.name = name;
    writeSaved();
    return { ok: true, camera: info(existing, publisherId, Date.now()) };
  }
  if (store().size >= MAX_CAMERAS) {
    return { ok: false, error: 'This host already has the maximum number of cameras.', status: 409 };
  }
  const cam: StoredCamera = {
    id: crypto.randomUUID(),
    name,
    publisherId,
    createdAt: Date.now(),
    updatedAt: 0,
    frame: null,
    motionAt: 0,
    motionClaimedAt: 0,
    sensitivity: DEFAULT_SENSITIVITY,
  };
  store().set(cam.id, cam);
  writeSaved();
  return { ok: true, camera: info(cam, publisherId, Date.now()) };
}

export function removeCamera(id: string, publisherId: string): boolean {
  const cam = store().get(id);
  if (!cam || cam.publisherId !== publisherId) return false;
  store().delete(id);
  writeSaved();
  return true;
}

export function writeFrame(
  id: string,
  publisherId: string,
  frame: Buffer,
): 'ok' | 'missing' | 'forbidden' | 'large' | 'invalid' {
  if (frame.length <= 0 || frame.length > MAX_FRAME_BYTES) return 'large';
  if (frame[0] !== 0xff || frame[1] !== 0xd8) return 'invalid';
  const cam = store().get(id);
  if (!cam) return 'missing';
  if (cam.publisherId !== publisherId) return 'forbidden';
  cam.frame = frame;
  cam.updatedAt = Date.now();
  return 'ok';
}

export function cameraSensitivity(id: string): number {
  return store().get(id)?.sensitivity ?? DEFAULT_SENSITIVITY;
}

export function setCameraSensitivity(id: string, value: unknown): number | null {
  const cam = store().get(id);
  if (!cam) return null;
  cam.sensitivity = clampSensitivity(value);
  writeSaved();
  return cam.sensitivity;
}

export function noteMotion(id: string, publisherId: string): number | null {
  const cam = store().get(id);
  if (!cam || cam.publisherId !== publisherId) return null;
  cam.motionAt = Date.now();
  return cam.motionAt;
}

/** One Jarvis screen claims a motion moment so the automation runs once. */
export function claimMotion(id: string, motionAt: number): boolean {
  const cam = store().get(id);
  if (!cam || !motionAt || cam.motionAt !== motionAt) return false;
  if (cam.motionClaimedAt >= motionAt) return false;
  cam.motionClaimedAt = motionAt;
  return true;
}

export function readFrame(id: string): { frame: Buffer; updatedAt: number } | null {
  const cam = store().get(id);
  if (!cam?.frame) return null;
  return { frame: cam.frame, updatedAt: cam.updatedAt };
}
