/**
 * Notes about a finished task that could not be spoken because no call was
 * open. They wait here and are handed back when the next call connects, so the
 * outcome is not lost. Kept in memory only: a reload of the window drops them
 * (the result panel on screen is the lasting record).
 *
 * Cost: each note handed back is one short spoken turn on the next call, a turn
 * that used to be dropped. At most MAX_HELD notes, none older than MAX_AGE_MS.
 */

export interface HeldNote<O = unknown> {
  note: string;
  owner?: O;
  heldAt: number;
}

export const MAX_HELD = 3;
export const MAX_AGE_MS = 60 * 60_000;
/** A note held at least this long is marked as old news when handed back. */
export const LATE_AFTER_MS = 60_000;

export const LATE_MARK = '(This ended earlier, while no call was open. Say so briefly.)';

/** A note as it was first written, without the mark it gets when handed back late. */
export function plainNote(note: string): string {
  const text = note.trim();
  return text.endsWith(LATE_MARK) ? text.slice(0, -LATE_MARK.length).trim() : text;
}

/**
 * A note that asks the user to answer something on screen now ("is paused",
 * "is waiting on the user") is not kept: by the next call the question has
 * lapsed, and saying it then would be wrong. Outcomes are kept.
 */
export function worthHolding(note: string): boolean {
  return !/\bis paused\b|\bis waiting on the user\b/i.test(note);
}

/** Adds a note held since `heldAt`. One already waiting is not added twice; only the newest few are kept. */
export function addHeld<O>(queue: HeldNote<O>[], note: string, owner: O | undefined, heldAt: number): HeldNote<O>[] {
  const plain = plainNote(note);
  if (!plain || !worthHolding(plain) || queue.some((h) => h.note === plain)) return queue;
  return [...queue, { note: plain, owner, heldAt }].slice(-MAX_HELD);
}

/** The notes still worth saying, oldest first, each marked if it has been waiting a while. */
export function dueNotes<O>(queue: HeldNote<O>[], now: number): { note: string; owner?: O }[] {
  return queue
    .filter((h) => now - h.heldAt <= MAX_AGE_MS)
    .map((h) => ({ note: now - h.heldAt >= LATE_AFTER_MS ? `${h.note} ${LATE_MARK}` : h.note, owner: h.owner }));
}

// ── In the window ──────────────────────────────────────────────────────────

let held: HeldNote[] = [];
/** When each note was first held, so one that misses a second call still ages from the start. */
const firstHeld = new Map<string, number>();

/** Called where a note would otherwise be dropped. */
export function holdNote(note: string, owner?: unknown): void {
  const plain = plainNote(note);
  if (!plain) return;
  const at = firstHeld.get(plain) ?? Date.now();
  firstHeld.set(plain, at);
  held = addHeld(held, plain, owner, at);
}

export function heldCount(): number {
  return held.length;
}

/**
 * Hands waiting notes back when a call connects, through the same event they
 * first arrived on, so they wait out the greeting like any other note. If the
 * call has gone again by the time one is due, the listener holds it once more.
 * Returns the function that stops listening.
 */
export function deliverHeldNotesOnConnect(): () => void {
  if (typeof window === 'undefined') return () => {};
  const onConnected = () => {
    const now = Date.now();
    const due = dueNotes(held, now);
    held = [];
    for (const [note, at] of firstHeld) if (now - at > MAX_AGE_MS) firstHeld.delete(note);
    for (const d of due) {
      window.dispatchEvent(new CustomEvent('jarvis:computer-use-done', { detail: { note: d.note, owner: d.owner } }));
    }
  };
  window.addEventListener('jarvis:voice-connected', onConnected);
  return () => window.removeEventListener('jarvis:voice-connected', onConnected);
}
