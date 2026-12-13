/**
 * Rear projection: the whole interface is mirrored left to right, so it reads
 * the right way round when projected onto the back of a screen.
 *
 * It is one CSS flip of the page body (see `html.rear-projection` in
 * globals.css) and nothing else changes. The choice is kept on this device
 * only, not in the shared settings, so a phone or second screen on the same
 * account is not mirrored along with the projector.
 */

const KEY = 'jarvis_rear_projection';
export const REAR_PROJECTION_EVENT = 'jarvis:rear-projection';

export function isRearProjection(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

/** Puts the page in the state that was saved. Call once when the app opens. */
export function applyRearProjection(): void {
  document.documentElement.classList.toggle('rear-projection', isRearProjection());
}

export function setRearProjection(on: boolean): void {
  try {
    if (on) localStorage.setItem(KEY, '1');
    else localStorage.removeItem(KEY);
  } catch { /* storage unavailable: it still applies until the app closes */ }
  document.documentElement.classList.toggle('rear-projection', on);
  window.dispatchEvent(new CustomEvent(REAR_PROJECTION_EVENT, { detail: { on } }));
}
