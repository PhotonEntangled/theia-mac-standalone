/**
 * One-off speech in the Jarvis voice, made on this computer by the local voice
 * helper (Pocket TTS). Used for scripted automation lines and the Audio Lab.
 * Nothing is sent to a speech service and nothing is billed.
 *
 * Only the desktop app can do this: the helper runs beside it, and a browser
 * on the LAN has no way to reach it.
 */

import { probeLocalVoice, type LocalVoiceInfo } from './localVoice';
import { isLocalOwnerMode } from './access';

export interface VoiceSetupState {
  /** installing | starting | loading | ready | unavailable */
  phase: NonNullable<LocalVoiceInfo['phase']>;
  /** What is happening right now, in plain words. */
  detail: string;
  /** Present once the helper is reachable. */
  info?: LocalVoiceInfo;
}

const pause = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

/** Where the local voice is in getting ready. Never throws. */
export async function localVoiceState(): Promise<VoiceSetupState> {
  let info: LocalVoiceInfo | null = null;
  try {
    if (window.electron?.localVoice?.info) {
      info = (await window.electron.localVoice.info()) ?? null;
    } else if (isLocalOwnerMode()) {
      const res = await fetch('/api/voice/local-info', { cache: 'no-store' });
      if (res.ok) info = (await res.json()) as LocalVoiceInfo;
    }
  } catch {
    info = null;
  }
  if (!info) return { phase: 'unavailable', detail: 'The Jarvis voice runs in the desktop app.' };
  if (!info.available) {
    if (info.starting || info.phase === 'installing' || info.phase === 'starting') {
      return { phase: info.phase === 'installing' ? 'installing' : 'starting', detail: info.detail ?? 'Starting the voice engine', info };
    }
    return { phase: 'unavailable', detail: info.reason ?? 'The voice engine cannot run on this computer.', info };
  }
  const health = await probeLocalVoice(info);
  if (health.ready) return { phase: 'ready', detail: 'Ready', info };
  if (health.loading) return { phase: 'loading', detail: health.detail, info };
  // Reachable a moment ago but not answering now: it is restarting.
  return { phase: 'unavailable', detail: health.detail, info };
}

/**
 * Waits for the local voice to be ready, reporting each stage on the way.
 * Resolves with the helper's address, or null if it cannot run here or the
 * wait ran out.
 */
export async function whenLocalVoiceReady(
  options: { timeoutMs?: number; onState?: (state: VoiceSetupState) => void; signal?: AbortSignal } = {},
): Promise<LocalVoiceInfo | null> {
  const deadline = Date.now() + (options.timeoutMs ?? 30_000);
  let unavailableSince = 0;
  for (;;) {
    if (options.signal?.aborted) return null;
    const state = await localVoiceState();
    options.onState?.(state);
    if (state.phase === 'ready' && state.info) return state.info;
    if (state.phase === 'unavailable') {
      // A restart looks like "unavailable" for a moment; only a lasting one counts.
      unavailableSince ||= Date.now();
      if (Date.now() - unavailableSince > 6_000) return null;
    } else {
      unavailableSince = 0;
    }
    if (Date.now() > deadline) return null;
    await pause(state.phase === 'installing' ? 1500 : 500);
  }
}

/**
 * Speaks `text` in the Jarvis voice and resolves with the audio as a WAV file.
 * Throws an Error whose message can be shown to the user.
 */
export async function synthLocal(text: string, options: { waitMs?: number; signal?: AbortSignal } = {}): Promise<Blob> {
  const script = text.trim();
  if (!script) throw new Error('There is nothing to say.');
  let last: VoiceSetupState | null = null;
  const info = await whenLocalVoiceReady({
    timeoutMs: options.waitMs ?? 20_000,
    signal: options.signal,
    onState: (state) => { last = state; },
  });
  if (!info?.origin || !info.secret) {
    const state = last as VoiceSetupState | null;
    throw new Error(
      state && state.phase !== 'unavailable'
        ? `The Jarvis voice is still getting ready (${state.detail}). Try again in a moment.`
        : state?.detail ?? 'The Jarvis voice is not available.',
    );
  }
  const res = await fetch(`${info.origin}/synth`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${info.secret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: script }),
    signal: options.signal,
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `The voice engine answered ${res.status}.`);
  }
  return res.blob();
}

/**
 * Says a short fixed line in the Jarvis voice from this computer, and only
 * from this computer: unlike `speakLineBlob` it never falls back to paid
 * speech. Resolves false, without throwing, when the local voice cannot say it.
 */
export async function sayLocalLine(text: string): Promise<boolean> {
  try {
    const blob = await synthLocal(text, { waitMs: 1500 });
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    const done = () => URL.revokeObjectURL(url);
    audio.onended = done;
    audio.onerror = done;
    await audio.play();
    return true;
  } catch {
    return false;
  }
}

/**
 * A scripted line as audio: the Jarvis voice from this computer, or, where the
 * local engine cannot run (a LAN browser, an unsupported computer), OpenAI's
 * voice through the signed-in account. Returns null if neither could say it.
 */
export async function speakLineBlob(text: string): Promise<Blob | null> {
  try {
    return await synthLocal(text, { waitMs: 12_000 });
  } catch (localError) {
    try {
      const res = await fetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      if (res.ok) return await res.blob();
      const failed = (await res.json().catch(() => null)) as { error?: string } | null;
      console.warn('[speech] Could not say a line:', localError instanceof Error ? localError.message : localError, '|', res.status, failed?.error ?? '');
    } catch (err) {
      console.warn('[speech] Could not say a line:', err);
    }
    return null;
  }
}
