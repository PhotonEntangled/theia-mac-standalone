/**
 * What Jarvis is doing during a call, worked out from signals the voice
 * session already has (A114). Nothing here asks a model or a voice for
 * anything: it only reads what has already happened.
 */

export type CallPhase = 'listening' | 'thinking' | 'speaking';

/** What a voice session knows about itself at one moment. */
export interface CallSignals {
  /** Audio from Jarvis is coming out of the speakers. */
  playing: boolean;
  /** A reply is being worked out or written. */
  replying: boolean;
  /** Tools are still running for the reply. */
  working?: number;
}

export function emptySignals(): CallSignals {
  return { playing: false, replying: false, working: 0 };
}

/** Speaking wins over thinking: he can be saying one sentence while the next is written. */
export function phaseOf(signals: CallSignals | null | undefined): CallPhase {
  if (!signals) return 'listening';
  if (signals.playing) return 'speaking';
  if (signals.replying || (signals.working ?? 0) > 0) return 'thinking';
  return 'listening';
}

/**
 * Applies one event from the cloud voice's data channel. Events that say
 * nothing about the phase leave the signals as they were (same object back).
 */
export function applyRealtimeEvent(signals: CallSignals, type: string): CallSignals {
  switch (type) {
    case 'response.created':
      return { ...signals, replying: true };
    case 'response.done':
      return { ...signals, replying: false };
    case 'output_audio_buffer.started':
      return { ...signals, playing: true };
    case 'output_audio_buffer.stopped':
    case 'output_audio_buffer.cleared':
      return { ...signals, playing: false };
    default:
      return signals;
  }
}

export function toolStarted(signals: CallSignals): CallSignals {
  return { ...signals, working: (signals.working ?? 0) + 1 };
}

export function toolEnded(signals: CallSignals): CallSignals {
  return { ...signals, working: Math.max(0, (signals.working ?? 0) - 1) };
}

/** How long a phase must be gone before the screen lets go of it. */
export const PHASE_HOLD_MS = 350;

export interface ShownPhase {
  phase: CallPhase;
  /** The phase seen last, when it differs from the one shown. */
  pending: CallPhase | null;
  pendingSince: number;
}

export function shownPhase(phase: CallPhase = 'listening'): ShownPhase {
  return { phase, pending: null, pendingSince: 0 };
}

/**
 * Keeps the screen from flickering in the short gaps between sentences and
 * between a tool finishing and the next reply starting. Moving up (towards
 * speaking) is shown at once; falling back has to last PHASE_HOLD_MS.
 * Returns the same object when nothing changed.
 */
export function settlePhase(shown: ShownPhase, seen: CallPhase, now: number, holdMs = PHASE_HOLD_MS): ShownPhase {
  if (seen === shown.phase) {
    return shown.pending === null ? shown : { phase: shown.phase, pending: null, pendingSince: 0 };
  }
  if (RANK[seen] > RANK[shown.phase]) return { phase: seen, pending: null, pendingSince: 0 };
  if (shown.pending !== seen) return { phase: shown.phase, pending: seen, pendingSince: now };
  if (now - shown.pendingSince >= holdMs) return { phase: seen, pending: null, pendingSince: 0 };
  return shown;
}

const RANK: Record<CallPhase, number> = { listening: 0, thinking: 1, speaking: 2 };

/** The words on the home screen. A muted microphone is said plainly instead of "Listening". */
export function phaseLabel(phase: CallPhase, muted: boolean): string {
  if (phase === 'speaking') return 'Speaking';
  if (phase === 'thinking') return 'Thinking';
  return muted ? 'Muted' : 'Listening';
}

export function phaseReadout(phase: CallPhase, muted: boolean): string {
  if (phase === 'speaking') return 'Speaking · talk over to interrupt · tap to end';
  if (phase === 'thinking') return 'Thinking · tap to end';
  return muted ? 'Microphone muted · Jarvis cannot hear you' : 'Listening · tap to end';
}
