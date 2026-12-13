'use client';

import { useEffect, useState } from 'react';

const PUBLISHER_KEY = 'jarvis.security.publisher';
const SAVED_KEY = 'jarvis.security.share';
const FRAME_MS = 500;
const MAX_WIDTH = 640;

type FacingMode = 'user' | 'environment';

export type VideoInput = {
  deviceId: string;
  label: string;
  facing: FacingMode | null;
};

type SavedShare = {
  name: string;
  deviceId: string;
  facing: FacingMode;
  customName: boolean;
};

export type ShareState = {
  sharing: boolean;
  saved: boolean;
  name: string;
  cameraId: string | null;
  inputs: VideoInput[];
  activeDeviceId: string;
  facing: FacingMode;
  busy: boolean;
  error: string;
  /** 0 is the least sensitive. 100 trips on small changes. */
  sensitivity: number;
};

const state: ShareState = {
  sharing: false,
  saved: false,
  name: '',
  cameraId: null,
  inputs: [],
  activeDeviceId: '',
  facing: 'environment',
  busy: false,
  error: '',
  sensitivity: 20,
};

const listeners = new Set<(next: ShareState) => void>();
const knownInputs = new Map<string, VideoInput>();

let installed = false;
let starting: Promise<void> | null = null;
let stream: MediaStream | null = null;
let session: { id: string; publisherId: string } | null = null;
let captureTimer = 0;
let sending = false;
let reregistering = false;
let wakeLock: WakeLockSentinel | null = null;
let captureVideo: HTMLVideoElement | null = null;
let captureCanvas: HTMLCanvasElement | null = null;
let sampleCanvas: HTMLCanvasElement | null = null;
let preview: HTMLVideoElement | null = null;
let prevGray: Uint8Array | null = null;
let motionActive = false;
let quietAt = 0;
let motionWarmup = 0;
let sensitivityTouched = 0;

const MOTION_W = 32;
const MOTION_H = 18;
const MOTION_QUIET_MS = 8_000;
const SENSITIVITY_KEY = 'jarvis.security.motion-sensitivity';
const DEFAULT_SENSITIVITY = 20;

function clampSensitivity(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_SENSITIVITY;
  return Math.min(100, Math.max(0, Math.round(value)));
}

/** Higher sensitivity needs a smaller change across less of the frame. */
function motionLimits(sensitivity: number): { pixel: number; ratio: number } {
  const t = clampSensitivity(sensitivity) / 100;
  return {
    pixel: 52 - t * 38,
    ratio: 0.2 - t * 0.175,
  };
}

function snapshot(): ShareState {
  return { ...state, inputs: state.inputs.slice() };
}

function emit() {
  const next = snapshot();
  listeners.forEach((listener) => listener(next));
}

function patch(partial: Partial<ShareState>) {
  Object.assign(state, partial);
  emit();
}

export function subscribeShare(listener: (next: ShareState) => void): () => void {
  listeners.add(listener);
  listener(snapshot());
  return () => listeners.delete(listener);
}

export function useSecurityCameraShare(): ShareState {
  const [snap, setSnap] = useState<ShareState>(snapshot);
  useEffect(() => subscribeShare(setSnap), []);
  return snap;
}

function publisherId(): string {
  const existing = localStorage.getItem(PUBLISHER_KEY);
  if (existing && /^[0-9a-f-]{16,80}$/i.test(existing)) return existing;
  const id = crypto.randomUUID();
  localStorage.setItem(PUBLISHER_KEY, id);
  return id;
}

function readSaved(): SavedShare | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(SAVED_KEY) || '') as SavedShare;
    if (!parsed || typeof parsed.name !== 'string') return null;
    if (parsed.facing !== 'user' && parsed.facing !== 'environment') return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeSaved(saved: SavedShare) {
  localStorage.setItem(SAVED_KEY, JSON.stringify(saved));
  state.saved = true;
}

function clearSaved() {
  localStorage.removeItem(SAVED_KEY);
  state.saved = false;
}

function facingFromLabel(label: string): FacingMode | null {
  const lower = label.toLowerCase();
  if (/\b(back|rear|environment)\b/.test(lower)) return 'environment';
  if (/\b(front|user|selfie)\b/.test(lower)) return 'user';
  return null;
}

function friendlyTrackLabel(label: string): string {
  const facingMode = facingFromLabel(label);
  if (facingMode === 'environment') return 'Back';
  if (facingMode === 'user') return 'Front';
  const cleaned = label.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.slice(0, 40) || 'This device';
}

function labelCameras(devices: MediaDeviceInfo[]): VideoInput[] {
  const named = devices
    .filter((device) => device.kind === 'videoinput' && device.deviceId)
    .map((device, index) => {
      const facing = facingFromLabel(device.label);
      const cleaned = device.label.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
      const label = facing === 'environment' ? 'Back' : facing === 'user' ? 'Front' : (cleaned || `Camera ${index + 1}`);
      return { deviceId: device.deviceId, label, facing };
    });
  const counts = new Map<string, number>();
  for (const cam of named) counts.set(cam.label, (counts.get(cam.label) ?? 0) + 1);
  const seen = new Map<string, number>();
  return named.map((cam) => {
    if ((counts.get(cam.label) ?? 0) < 2) return cam;
    const n = (seen.get(cam.label) ?? 0) + 1;
    seen.set(cam.label, n);
    return { ...cam, label: `${cam.label} ${n}` };
  });
}

async function listVideoInputs(): Promise<VideoInput[]> {
  try {
    return labelCameras(await navigator.mediaDevices.enumerateDevices());
  } catch {
    return [];
  }
}

async function openCamera(choice: { deviceId?: string; facingMode?: FacingMode } = {}): Promise<MediaStream> {
  const size = { width: { ideal: 1280 }, height: { ideal: 720 } };
  const video: MediaTrackConstraints[] = [];
  if (choice.deviceId) video.push({ ...size, deviceId: { exact: choice.deviceId } });
  if (choice.facingMode) {
    video.push({ ...size, facingMode: { exact: choice.facingMode } });
    video.push({ ...size, facingMode: { ideal: choice.facingMode } });
  }
  if (!choice.deviceId && !choice.facingMode) {
    video.push({ ...size, facingMode: { ideal: 'environment' } });
  }
  video.push(size);
  video.push({});

  let last: unknown;
  for (const constraints of video) {
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: false, video: constraints });
    } catch (err) {
      last = err;
    }
  }
  throw last instanceof Error ? last : new Error('Camera unavailable');
}

function trackFacing(opened: MediaStream): FacingMode | null {
  const mode = opened.getVideoTracks()[0]?.getSettings().facingMode;
  return mode === 'user' || mode === 'environment' ? mode : null;
}

function cameraError(err: unknown): string {
  const name = err instanceof DOMException ? err.name : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Camera permission was blocked. Allow the camera for this site, then try again.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
    return 'That camera is not on this device.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'That camera is busy. Wait a moment and try again.';
  }
  return err instanceof Error ? err.message : 'Could not start the camera.';
}

function resetMotion() {
  prevGray = null;
  motionActive = false;
  quietAt = 0;
  motionWarmup = 3;
}

function seenMotion(video: HTMLVideoElement): boolean {
  if (!sampleCanvas) sampleCanvas = document.createElement('canvas');
  sampleCanvas.width = MOTION_W;
  sampleCanvas.height = MOTION_H;
  const ctx = sampleCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return false;
  ctx.drawImage(video, 0, 0, MOTION_W, MOTION_H);
  const pixels = ctx.getImageData(0, 0, MOTION_W, MOTION_H).data;
  const gray = new Uint8Array(MOTION_W * MOTION_H);
  for (let i = 0; i < gray.length; i += 1) {
    const offset = i * 4;
    gray[i] = (pixels[offset] * 0.3 + pixels[offset + 1] * 0.59 + pixels[offset + 2] * 0.11) | 0;
  }
  if (motionWarmup > 0) {
    motionWarmup -= 1;
    prevGray = gray;
    return false;
  }
  if (!prevGray || prevGray.length !== gray.length) {
    prevGray = gray;
    return false;
  }
  const limits = motionLimits(state.sensitivity);
  let changed = 0;
  for (let i = 0; i < gray.length; i += 1) {
    if (Math.abs(gray[i] - prevGray[i]) >= limits.pixel) changed += 1;
  }
  prevGray = gray;
  const hot = changed / gray.length >= limits.ratio;
  const now = Date.now();
  if (hot) {
    const started = !motionActive && (quietAt === 0 || now - quietAt >= MOTION_QUIET_MS);
    motionActive = true;
    return started;
  }
  if (motionActive) {
    motionActive = false;
    quietAt = now;
  }
  return false;
}

function reportMotion(current: { id: string; publisherId: string }) {
  void fetch('/api/security/cameras/motion', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(current),
  }).catch(() => {});
}

function ensureElements() {
  if (captureVideo && captureCanvas) return;
  captureVideo = document.createElement('video');
  captureVideo.muted = true;
  captureVideo.playsInline = true;
  captureVideo.setAttribute('playsinline', '');
  captureVideo.style.cssText = 'position:fixed;width:2px;height:2px;opacity:0;pointer-events:none;left:0;top:0';
  captureCanvas = document.createElement('canvas');
  document.body.appendChild(captureVideo);
}

function playOn(node: HTMLVideoElement | null, opened: MediaStream | null) {
  if (!node) return;
  if (!opened) {
    node.srcObject = null;
    return;
  }
  if (node.srcObject !== opened) node.srcObject = opened;
  void node.play().catch(() => {});
}

async function holdWake() {
  try {
    wakeLock = await navigator.wakeLock?.request('screen') ?? null;
  } catch {
    wakeLock = null;
  }
}

async function rememberInputs(opened: MediaStream, requested?: FacingMode) {
  stream = opened;
  playOn(captureVideo, opened);
  playOn(preview, opened);
  resetMotion();
  const mode = trackFacing(opened) ?? requested ?? state.facing;
  const deviceId = opened.getVideoTracks()[0]?.getSettings().deviceId ?? '';
  for (const cam of await listVideoInputs()) knownInputs.set(cam.deviceId, cam);
  patch({
    facing: mode,
    activeDeviceId: deviceId,
    inputs: [...knownInputs.values()],
  });
}

function rememberChoice(opened: MediaStream) {
  const saved = readSaved();
  if (!saved) return;
  writeSaved({
    ...saved,
    name: state.name || saved.name,
    deviceId: opened.getVideoTracks()[0]?.getSettings().deviceId ?? saved.deviceId,
    facing: state.facing,
  });
}

async function register(name: string): Promise<{ id: string; name: string }> {
  const res = await fetch('/api/security/cameras', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, publisherId: publisherId() }),
  });
  const data = (await res.json().catch(() => null)) as { camera?: { id: string; name: string }; error?: string } | null;
  if (!res.ok || !data?.camera) throw new Error(data?.error || 'Could not add this camera.');
  return data.camera;
}

function startCapture() {
  if (captureTimer) return;
  captureTimer = window.setInterval(() => {
    const current = session;
    const video = captureVideo;
    const canvas = captureCanvas;
    if (!current || !video || video.readyState < 2) return;
    if (seenMotion(video)) reportMotion(current);
    if (!canvas || sending) return;
    const scale = Math.min(1, MAX_WIDTH / (video.videoWidth || MAX_WIDTH));
    canvas.width = Math.max(2, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(2, Math.round(video.videoHeight * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    sending = true;
    canvas.toBlob((blob) => {
      if (!blob || session?.id !== current.id) {
        sending = false;
        return;
      }
      void fetch(
        `/api/security/cameras/frame?id=${encodeURIComponent(current.id)}&publisher=${encodeURIComponent(current.publisherId)}`,
        { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: blob },
      ).then(async (res) => {
        if (res.status === 404 || res.status === 403) void reregister();
        if (!res.ok) return;
        const data = (await res.json().catch(() => null)) as { sensitivity?: number } | null;
        if (typeof data?.sensitivity === 'number') applyRemoteSensitivity(data.sensitivity);
      }).catch(() => {}).finally(() => {
        sending = false;
      });
    }, 'image/jpeg', 0.55);
  }, FRAME_MS);
}

function stopCapture() {
  window.clearInterval(captureTimer);
  captureTimer = 0;
  sending = false;
}

async function reregister() {
  if (reregistering) return;
  const saved = readSaved();
  if (!saved) return;
  reregistering = true;
  try {
    const camera = await register(saved.name);
    session = { id: camera.id, publisherId: publisherId() };
    patch({ cameraId: camera.id, name: camera.name, sharing: true });
  } catch {
    /* the next frame tries again */
  } finally {
    reregistering = false;
  }
}

async function begin(saved: SavedShare): Promise<void> {
  if (state.sharing && stream?.getVideoTracks().some((track) => track.readyState === 'live')) return;
  if (starting) return starting;
  starting = (async () => {
    patch({ busy: true, error: '' });
    ensureElements();
    let opened: MediaStream | null = null;
    try {
      opened = await openCamera(saved.deviceId
        ? { deviceId: saved.deviceId, facingMode: saved.facing }
        : { facingMode: saved.facing });
      await rememberInputs(opened, saved.facing);
      const label = saved.customName && saved.name.trim()
        ? saved.name.trim()
        : friendlyTrackLabel(opened.getVideoTracks()[0]?.label ?? '');
      const camera = await register(label);
      session = { id: camera.id, publisherId: publisherId() };
      writeSaved({
        name: camera.name,
        deviceId: opened.getVideoTracks()[0]?.getSettings().deviceId ?? saved.deviceId,
        facing: trackFacing(opened) ?? saved.facing,
        customName: saved.customName,
      });
      patch({ sharing: true, saved: true, name: camera.name, cameraId: camera.id, busy: false, error: '' });
      startCapture();
      void holdWake();
    } catch (err) {
      opened?.getTracks().forEach((track) => track.stop());
      if (stream === opened) {
        stream = null;
        resetMotion();
        playOn(captureVideo, null);
        playOn(preview, null);
      }
      patch({ busy: false, sharing: false, error: cameraError(err), saved: Boolean(readSaved()) });
    } finally {
      starting = null;
    }
  })();
  return starting;
}

function onVisible() {
  if (document.visibilityState !== 'visible') return;
  const saved = readSaved();
  if (!saved) return;
  void holdWake();
  const track = stream?.getVideoTracks()[0];
  if (!track || track.readyState === 'ended') void begin(saved);
}

function writeSensitivity(sensitivity: number) {
  try {
    localStorage.setItem(SENSITIVITY_KEY, String(sensitivity));
  } catch { /* private mode */ }
  if (sensitivity !== state.sensitivity) patch({ sensitivity });
}

export function setMotionSensitivity(value: number) {
  sensitivityTouched = Date.now();
  writeSensitivity(clampSensitivity(value));
}

function applyRemoteSensitivity(value: number) {
  if (Date.now() - sensitivityTouched < 2500) return;
  writeSensitivity(clampSensitivity(value));
}

export function installSecurityCameraShare() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  ensureElements();
  const savedSensitivity = localStorage.getItem(SENSITIVITY_KEY);
  state.sensitivity = savedSensitivity == null
    ? DEFAULT_SENSITIVITY
    : clampSensitivity(Number(savedSensitivity));
  state.saved = Boolean(readSaved());
  emit();
  document.addEventListener('visibilitychange', onVisible);
  const saved = readSaved();
  if (saved) void begin(saved);
}

export function attachPreview(node: HTMLVideoElement | null) {
  preview = node;
  playOn(node, stream);
}

export function startSharing(requestedName: string) {
  installSecurityCameraShare();
  const customName = requestedName.trim().length > 0;
  return begin({
    name: requestedName.trim(),
    deviceId: '',
    facing: 'environment',
    customName,
  });
}

export function resumeSharing() {
  const saved = readSaved();
  if (!saved) return startSharing('');
  return begin(saved);
}

export function stopSharing() {
  const current = session;
  session = null;
  stopCapture();
  stream?.getTracks().forEach((track) => track.stop());
  stream = null;
  resetMotion();
  playOn(captureVideo, null);
  playOn(preview, null);
  knownInputs.clear();
  clearSaved();
  void wakeLock?.release().catch(() => {});
  wakeLock = null;
  patch({
    sharing: false,
    saved: false,
    cameraId: null,
    inputs: [],
    activeDeviceId: '',
    busy: false,
    error: '',
  });
  if (current) {
    void fetch('/api/security/cameras', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(current),
      keepalive: true,
    });
  }
}

export async function selectCamera(choice: { deviceId?: string; facingMode?: FacingMode }) {
  if (!session || state.busy) return;
  if (choice.deviceId && choice.deviceId === state.activeDeviceId) return;
  patch({ busy: true, error: '' });
  const previous = readSaved();
  stream?.getTracks().forEach((track) => track.stop());
  stream = null;
  try {
    const opened = await openCamera(choice);
    await rememberInputs(opened, choice.facingMode);
    const saved = readSaved();
    if (saved && !saved.customName) {
      const nextName = friendlyTrackLabel(opened.getVideoTracks()[0]?.label ?? '');
      const camera = await register(nextName);
      session = { id: camera.id, publisherId: publisherId() };
      patch({ name: camera.name, cameraId: camera.id });
    }
    rememberChoice(opened);
  } catch (err) {
    patch({ error: cameraError(err) });
    if (previous) {
      try {
        const restored = await openCamera(previous.deviceId
          ? { deviceId: previous.deviceId, facingMode: previous.facing }
          : { facingMode: previous.facing });
        await rememberInputs(restored, previous.facing);
      } catch {
        /* the error above is the one that matters */
      }
    }
  } finally {
    patch({ busy: false });
  }
}

export function flipCamera() {
  const nextFacing: FacingMode = state.facing === 'user' ? 'environment' : 'user';
  const match = state.inputs.find((cam) => cam.facing === nextFacing && cam.deviceId !== state.activeDeviceId);
  void selectCamera(match ? { deviceId: match.deviceId, facingMode: nextFacing } : { facingMode: nextFacing });
}

export function SecurityCameraKeeper() {
  useEffect(() => {
    installSecurityCameraShare();
  }, []);
  return null;
}
