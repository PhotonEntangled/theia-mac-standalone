/**
 * What the frame around the home screen knows about the app.
 *
 * The frame (components/fx/HudFrame) draws the app's state as shapes, with no
 * words. It cannot reach into the voice session or the settings itself, so
 * they are handed to it here: the assistant reports its status and whether
 * the frame is switched on, and the frame listens.
 */

export type VoiceStatus = 'idle' | 'listening' | 'active' | 'error';

interface FrameState {
  enabled: boolean;
  voice: VoiceStatus;
}

const state: FrameState = { enabled: true, voice: 'idle' };
const listeners = new Set<() => void>();

/** The setting as last saved, read before the assistant has had a chance to report it. */
function savedEnabled(): boolean {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem('jarvis_settings') : null;
    return raw ? (JSON.parse(raw) as { disableHudFrame?: boolean }).disableHudFrame !== true : true;
  } catch {
    return true;
  }
}
let primed = false;

export function hudFrameState(): FrameState {
  if (!primed && typeof window !== 'undefined') {
    primed = true;
    state.enabled = savedEnabled();
  }
  return state;
}

function changed() {
  for (const listener of listeners) listener();
}

export function setHudFrameEnabled(enabled: boolean): void {
  primed = true;
  if (state.enabled === enabled) return;
  state.enabled = enabled;
  changed();
}

export function setHudFrameVoice(voice: VoiceStatus): void {
  if (state.voice === voice) return;
  state.voice = voice;
  changed();
}

export function onHudFrameChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Plays the frame's opening again (Settings uses this when the frame is switched on). */
export function replayHudFrameIntro(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('jarvis:hud-frame-intro'));
}
