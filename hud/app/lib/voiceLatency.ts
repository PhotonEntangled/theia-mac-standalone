/**
 * How long one spoken turn took, stage by stage (A67).
 *
 * Numbers only: nothing that was said, and no names. A turn is timed from the
 * moment the helper's "heard" event arrives to the moment the first piece of
 * Jarvis's voice starts to play. A turn that never produced audio (interrupted,
 * or answered without speaking) is not timed.
 *
 * No field name here holds "token" or "key": the local log blanks the value of
 * anything named that way.
 */

export interface TurnTiming {
  /** Silence the voice detector waited before ending the person's turn (from the helper). */
  waited_ms: number;
  /** Speech-to-text (from the helper). */
  stt_ms: number;
  /** "heard" arriving → first text from the model. Includes any tool rounds before he speaks. */
  first_text_ms: number;
  /** "heard" arriving → the first piece of his voice starting to play. */
  first_audio_ms: number;
  /** Making that first piece of audio (from the helper). */
  gen_ms: number;
  /** How long that first piece plays for (from the helper). */
  audio_ms: number;
}

export const TIMING_FIELDS = ['waited_ms', 'stt_ms', 'first_text_ms', 'first_audio_ms', 'gen_ms', 'audio_ms'] as const;
export type TimingField = (typeof TIMING_FIELDS)[number];

/** A day, in ms: anything longer is a clock fault, not a wait. */
const MAX_MS = 86_400_000;

function ms(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) && n >= 0 && n <= MAX_MS ? Math.round(n) : null;
}

/** What is known about a turn so far. */
export interface TurnInProgress {
  heardAt: number;
  waited_ms: number | null;
  stt_ms: number | null;
  first_text_ms: number | null;
  done: boolean;
}

/** Starts timing a turn from a "heard" event. `now` is a millisecond clock reading. */
export function turnHeard(event: { stt_ms?: unknown; waited_ms?: unknown }, now: number): TurnInProgress {
  return { heardAt: now, waited_ms: ms(event.waited_ms), stt_ms: ms(event.stt_ms), first_text_ms: null, done: false };
}

/** The model's first text for this turn. Later text changes nothing. */
export function turnFirstText(turn: TurnInProgress, now: number): void {
  if (turn.first_text_ms === null && !turn.done) turn.first_text_ms = ms(now - turn.heardAt);
}

/**
 * The first piece of audio for this turn. `startsInMs` is how far ahead it was
 * scheduled to play. Returns the finished timing once, and null after that or
 * when a stage is missing (a turn is never recorded with a guessed number).
 */
export function turnFirstAudio(
  turn: TurnInProgress,
  event: { gen_ms?: unknown; audio_ms?: unknown },
  now: number,
  startsInMs = 0,
): TurnTiming | null {
  if (turn.done) return null;
  turn.done = true;
  const timing = {
    waited_ms: turn.waited_ms,
    stt_ms: turn.stt_ms,
    first_text_ms: turn.first_text_ms,
    first_audio_ms: ms(now - turn.heardAt + Math.max(0, startsInMs)),
    gen_ms: ms(event.gen_ms),
    audio_ms: ms(event.audio_ms),
  };
  for (const field of TIMING_FIELDS) if (timing[field] === null) return null;
  return timing as TurnTiming;
}

export function median(values: number[]): number | null {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const mid = sorted.length >> 1;
  return Math.round(sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2);
}

export type CallLatency = { turns_timed: number } & Record<TimingField, number>;

/** Per-call medians of each stage, or null when no turn was timed. */
export function callMedians(turns: TurnTiming[]): CallLatency | null {
  if (turns.length === 0) return null;
  const out = { turns_timed: turns.length } as CallLatency;
  for (const field of TIMING_FIELDS) out[field] = median(turns.map((t) => t[field])) ?? 0;
  return out;
}
