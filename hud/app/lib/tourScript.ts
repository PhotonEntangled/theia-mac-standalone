/**
 * What the first-run tour says and shows, kept in one place so the recorded
 * voice (`voice/tour-clips.json`) and the words on screen cannot drift apart.
 *
 * `tests/tour-script.test.mjs` holds each line here against the recorded text.
 *
 * No imports, so it can be tested without the app.
 */

export type BootClipId = 'boot-late' | 'boot-morning' | 'boot-afternoon' | 'boot-evening';

/** The second half of the boot line, the same at every hour. */
export const BOOT_TAIL = 'Allow me to show you around.';

/** Which recorded greeting matches the hour (0–23). */
export function bootClipId(hour: number): BootClipId {
  if (hour < 5) return 'boot-late';
  if (hour < 12) return 'boot-morning';
  if (hour < 18) return 'boot-afternoon';
  return 'boot-evening';
}

const GREETINGS: Record<BootClipId, string> = {
  'boot-late': 'Working late, I see.',
  'boot-morning': 'Good morning.',
  'boot-afternoon': 'Good afternoon.',
  'boot-evening': 'Good evening.',
};

/** The boot line as typed on screen; the clip for the same hour speaks these words. */
export function bootLine(hour: number): string {
  return `${GREETINGS[bootClipId(hour)]} ${BOOT_TAIL}`;
}

/**
 * Chapter 1, on screen. The wake word is off on a new install, so the tour
 * promises only the tap, which works whatever the setting, and says where the
 * wake word is switched on. The recorded `chapter-voice` line says the same.
 */
export const VOICE_BODY =
  'Tap the reactor and talk. He listens, answers out loud, and gets things done — no menus, no typing. Prefer hands-free? Switch on the wake word in Settings.';

/**
 * Chapter 2, on screen: the same pitch as the recorded `chapter-hud` line
 * (ask for a widget, a custom one included), with the examples the picture shows.
 */
export const HUD_BODY =
  'Ask Jarvis for a widget and it appears on your dashboard: weather, markets, your calendar, a timer, or a custom one that tracks your progress. Drag and resize them however you like.';

/** Begin never shows sooner than this after the boot line starts (the line is still typing). */
export const BEGIN_MIN_MS = 1300;
/** Begin shows by this point even if the clip never reports an end. The longest boot clip is about 3.4 s. */
export const BEGIN_MAX_MS = 5000;

/**
 * Resolves when a spoken line has ended, but never before `minMs` and never
 * after `maxMs`. A line that cannot play (no file, sound blocked) ends at once,
 * so the wait is then just `minMs`.
 */
export function afterLine(ended: Promise<void>, minMs: number, maxMs: number): Promise<void> {
  const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });
  const finished = ended.catch(() => undefined);
  return Promise.race([
    Promise.all([finished, wait(minMs)]).then(() => undefined),
    wait(Math.max(minMs, maxMs)),
  ]);
}
