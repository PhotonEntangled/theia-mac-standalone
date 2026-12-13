'use client';

import { useSyncExternalStore } from 'react';
import type { JarvisResult, JarvisServerAccount, JarvisSpeaker } from '../window-electron';

/**
 * Jarvis Speakers, as run by the local server (app/lib/server/speakers). The
 * status streams in over server-sent events, so any page on any device that
 * opens Jarvis sees the same speakers.
 */

export interface SpeakerHubState {
  speakers: JarvisSpeaker[];
  account: JarvisServerAccount;
  /** Why the last speaker conversation could not start, if it failed. */
  lastError: string | null;
}

const EMPTY: SpeakerHubState = {
  speakers: [],
  account: { linked: false, email: null, error: null },
  lastError: null,
};
let snapshot: SpeakerHubState = EMPTY;
let source: EventSource | null = null;
const listeners = new Set<() => void>();

function start() {
  if (source || typeof window === 'undefined') return;
  source = new EventSource('/api/speakers/events');
  source.onmessage = (event) => {
    try {
      snapshot = JSON.parse(event.data) as SpeakerHubState;
    } catch {
      return;
    }
    for (const listener of listeners) listener();
  };
}

function subscribe(listener: () => void) {
  start();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSpeakerHub(): SpeakerHubState {
  return useSyncExternalStore(subscribe, () => snapshot, () => EMPTY);
}

export function useSpeakers(): JarvisSpeaker[] {
  return useSpeakerHub().speakers;
}

async function call(url: string, method: string, body?: unknown): Promise<JarvisResult> {
  try {
    const res = await fetch(url, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return (await res.json().catch(() => ({ ok: res.ok }))) as JarvisResult;
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

export interface SpeakerPatch {
  name?: string;
  enabled?: boolean;
  volume?: number;
  mode?: 'jarvis' | 'speaker';
  follow?: string;
}

const api = {
  add: (speaker: { id: string; name: string; host: string; ip: string; token: string; volume?: number }) =>
    call('/api/speakers', 'POST', speaker),
  update: (id: string, patch: SpeakerPatch) => call(`/api/speakers/${encodeURIComponent(id)}`, 'PATCH', patch),
  remove: (id: string) => call(`/api/speakers/${encodeURIComponent(id)}`, 'DELETE'),
  /** Plays a chime and sweeps the LED ring. */
  test: (id: string) => call(`/api/speakers/${encodeURIComponent(id)}`, 'POST', { action: 'test' }),
  reconnect: (id: string) => call(`/api/speakers/${encodeURIComponent(id)}`, 'POST', { action: 'reconnect' }),
  unlinkServer: () => call('/api/server-account', 'DELETE'),
};

export function speakersApi() {
  return api;
}

/** Setting up a speaker needs USB and the Wi-Fi list, which only the desktop app has. */
export function speakerSetupSupported(): boolean {
  return typeof window !== 'undefined' && Boolean(window.electron?.speakers?.wifi);
}

/* ── The computer's Jarvis ───────────────────────────────────────── */

/**
 * Asks the server whether this computer should answer a wake word. False means
 * a speaker already answered the same "Jarvis". Without a server to ask, the
 * computer answers.
 */
export async function claimWake(): Promise<boolean> {
  try {
    const res = await fetch('/api/voice/wake', { method: 'POST' });
    const data = (await res.json()) as { ok?: boolean };
    return data.ok !== false;
  } catch {
    return true;
  }
}

/** Tells the server this computer is in a conversation, so speakers do not start another. */
export function reportConversation(active: boolean) {
  void fetch('/api/voice/state', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ active }),
    keepalive: true,
  }).catch(() => {});
}

/* ── Computer voice → speakers ───────────────────────────────────── */

/** Chunks are batched to about 80 ms so the server is not sent fifty requests a second. */
const BATCH_BYTES = 2_560;
const BATCH_MAX_WAIT_MS = 100;
let batch: Uint8Array[] = [];
let batchBytes = 0;
let batchTimer: ReturnType<typeof setTimeout> | null = null;

function flushAudio() {
  if (batchTimer) clearTimeout(batchTimer);
  batchTimer = null;
  if (!batchBytes) return;
  const body = new Uint8Array(batchBytes);
  let offset = 0;
  for (const part of batch) {
    body.set(part, offset);
    offset += part.byteLength;
  }
  batch = [];
  batchBytes = 0;
  void fetch('/api/speakers/audio', { method: 'POST', body }).catch(() => {});
}

/** 16 kHz, 16-bit mono PCM of the computer's Jarvis speaking. */
export function sendComputerAudio(chunk: ArrayBuffer) {
  batch.push(new Uint8Array(chunk));
  batchBytes += chunk.byteLength;
  if (batchBytes >= BATCH_BYTES) flushAudio();
  else if (!batchTimer) batchTimer = setTimeout(flushAudio, BATCH_MAX_WAIT_MS);
}

const MUTE_KEY = 'jarvis-speakers-mute-computer';
const muteListeners = new Set<() => void>();
let muteComputer: boolean | null = null;

function readMuteComputer(): boolean {
  if (muteComputer === null) {
    try {
      muteComputer = localStorage.getItem(MUTE_KEY) === '1';
    } catch {
      muteComputer = false;
    }
  }
  return muteComputer;
}

/** Whether Jarvis stays quiet on this computer while a speaker is playing him. */
export function useMuteComputer(): boolean {
  return useSyncExternalStore(
    (listener) => {
      muteListeners.add(listener);
      return () => muteListeners.delete(listener);
    },
    readMuteComputer,
    () => false,
  );
}

export function setMuteComputer(muted: boolean) {
  muteComputer = muted;
  try {
    localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
  } catch {
    /* storage unavailable: the choice lasts until reload */
  }
  for (const listener of muteListeners) listener();
}

/** The secret a speaker checks before it accepts audio from this computer. */
export function newPairingToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Whether firmware version `version` ("1.2.0") is `min` or newer. */
export function firmwareAtLeast(version: string, min: string): boolean {
  const a = version.split('.').map((n) => parseInt(n, 10) || 0);
  const b = min.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return true;
}

/** "Excellent" … "Weak" from a Wi-Fi RSSI in dBm. */
export function signalLabel(rssi: number | null): string | null {
  if (rssi == null) return null;
  if (rssi >= -55) return 'Excellent';
  if (rssi >= -65) return 'Good';
  if (rssi >= -75) return 'Fair';
  return 'Weak';
}
