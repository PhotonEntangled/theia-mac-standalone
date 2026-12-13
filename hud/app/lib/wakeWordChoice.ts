/**
 * The wake word as it is offered on the last first-run screen.
 *
 * It stays off unless the user switches it on: listening itself runs on this
 * computer and costs nothing, but every time the word is heard a voice call is
 * started, and a call started by a television or a passing mention is one the
 * user did not ask for. So the screen offers it, and the line that tells the
 * user how to reach Jarvis says only what is true for the switch as it stands.
 *
 * No imports, so it can be tested without the app.
 */

/** Fired when the choice is saved while the assistant is already on screen (tour replay). */
export const WAKE_WORD_CHOICE_EVENT = 'jarvis:set-wake-word';

export interface WakeWordChoiceDetail {
  enabled: boolean;
}

/** How to reach Jarvis, true for the switch as it stands. */
export function wakeLine(wakeWordOn: boolean): string {
  return wakeWordOn
    ? 'Say “Jarvis” whenever you need him.'
    : 'Tap the core to talk to him.';
}

function parseSettings(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    /* damaged settings read as "nothing saved" */
  }
  return null;
}

/** Whether saved settings have the wake word on. Missing or unreadable settings mean off. */
export function readWakeWord(raw: string | null | undefined): boolean {
  return parseSettings(raw)?.wakeWordEnabled === true;
}

/**
 * Saved settings with the wake word set, every other saved value kept.
 * Returns null when nothing needs saving (the saved value already matches),
 * so a user who never touched the switch leaves no settings behind.
 */
export function withWakeWord(raw: string | null | undefined, enabled: boolean): string | null {
  if (readWakeWord(raw) === enabled) return null;
  return JSON.stringify({ ...(parseSettings(raw) ?? {}), wakeWordEnabled: enabled });
}
