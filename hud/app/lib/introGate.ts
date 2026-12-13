/**
 * Keeps Jarvis from talking over his own boot-up line.
 *
 * The start-up sequence plays a recorded voice line. The live Jarvis used to
 * connect and greet while it was still playing, so the two overlapped. Whoever
 * plays an intro line registers it here; the voice session waits for it to
 * finish before it says a word.
 */

let pending: Promise<void> = Promise.resolve();
let active = 0;

/** Registers an intro line that is playing. Pass the promise that settles when it ends. */
export function holdForIntroSpeech(playing: Promise<unknown>): void {
  active += 1;
  const done = playing.then(() => undefined, () => undefined).finally(() => { active -= 1; });
  pending = Promise.all([pending, done]).then(() => undefined);
}

export function introSpeechPlaying(): boolean {
  return active > 0;
}

/**
 * Resolves once every registered intro line has finished, plus a short beat
 * so the greeting does not land on its last syllable. Never waits longer than
 * `maxMs`: a stuck audio element must not keep Jarvis silent.
 */
export async function whenIntroSpeechDone(maxMs = 30_000): Promise<void> {
  if (!active) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    pending,
    new Promise<void>((resolve) => { timer = setTimeout(resolve, maxMs); }),
  ]);
  if (timer) clearTimeout(timer);
  await new Promise<void>((resolve) => setTimeout(resolve, 350));
}
