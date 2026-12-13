/**
 * Jarvis's voice during the first-run tour.
 *
 * The lines are recorded ahead of time in the Jarvis voice (see
 * `voice/tour-clips.json`) and ship as files, because on a first launch the
 * voice engine is still downloading. One line plays at a time: moving to the
 * next scene cuts the previous one off. Each line also holds back the live
 * Jarvis, so he never greets over the tour.
 */

import { holdForIntroSpeech } from './introGate';
import { bootClipId } from './tourScript';

export type TourLine =
  | 'boot'
  | 'chapter-voice'
  | 'chapter-hud'
  | 'chapter-nav'
  | 'chapter-action'
  | 'welcome'
  | 'suite'
  // A108: spoken on the home screen as the dashboard assembles itself.
  | 'arrival-online'
  | 'arrival-ready';

let current: HTMLAudioElement | null = null;
let finishCurrent: (() => void) | null = null;

/** The boot line matches the greeting on screen. */
function clipId(line: TourLine): string {
  return line === 'boot' ? bootClipId(new Date().getHours()) : line;
}

export function stopTourLine(): void {
  if (current) {
    current.pause();
    current.src = '';
  }
  current = null;
  finishCurrent?.();
  finishCurrent = null;
}

/**
 * Plays one tour line, replacing any line still playing. Missing clips are skipped quietly.
 * The promise resolves when the line has ended, was stopped, or could not play.
 */
export function playTourLine(line: TourLine, volume = 1): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  stopTourLine();
  const audio = new Audio(`/assets/voice/tour/${clipId(line)}.wav`);
  audio.volume = Math.max(0, Math.min(1, volume));
  current = audio;
  const ended = new Promise<void>((resolve) => {
    const done = () => {
      if (finishCurrent === done) finishCurrent = null;
      if (current === audio) current = null;
      resolve();
    };
    finishCurrent = done;
    audio.addEventListener('ended', done, { once: true });
    audio.addEventListener('error', done, { once: true });
    void audio.play().catch(done);
  });
  holdForIntroSpeech(ended);
  return ended;
}
