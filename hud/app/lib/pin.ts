/**
 * PIN hashing for the lock screen.
 *
 * Deliberately a small synchronous hash (salted djb2 variant, double pass)
 * rather than crypto.subtle — the app also runs over plain http on LAN
 * clients where SubtleCrypto is unavailable. This is a UI lock, not a
 * cryptographic boundary; the goal is that the raw PIN never sits in
 * settings in plaintext.
 */

const SALT = 'jarvis-lock-v1';

function djb2(input: string): number {
  let h = 5381;
  for (let i = 0; i < input.length; i++) {
    h = ((h << 5) + h + input.charCodeAt(i)) >>> 0;
  }
  return h >>> 0;
}

export function hashPin(pin: string): string {
  const a = djb2(`${SALT}:${pin}`);
  const b = djb2(`${pin}:${SALT}:${a}`);
  return `${a.toString(16)}-${b.toString(16)}`;
}

export function verifyPin(pin: string, storedHash: string | undefined): boolean {
  if (!storedHash) return false;
  return hashPin(pin) === storedHash;
}

// ── Lock screen options (Settings → Security) ───────────────────────────────

export const PIN_MIN_LENGTH = 4;
export const PIN_MAX_LENGTH = 6;

/** How the PIN is entered: a standard number pad, or the floating numbers
 *  dragged into the ring. */
export type LockPadStyle = 'numpad' | 'orbit';

export function isValidPin(pin: string): boolean {
  return /^\d+$/.test(pin) && pin.length >= PIN_MIN_LENGTH && pin.length <= PIN_MAX_LENGTH;
}

/** Saved PIN length. PINs set before the length was recorded are 4 digits. */
export function cleanPinLength(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= PIN_MIN_LENGTH && value <= PIN_MAX_LENGTH
    ? value
    : PIN_MIN_LENGTH;
}

export function cleanPadStyle(value: unknown): LockPadStyle {
  return value === 'orbit' ? 'orbit' : 'numpad';
}

/** Number pad keys in reading order: three rows of three, then the last key
 *  alone on the bottom row. Shuffled puts the ten digits in random places. */
export function padDigits(shuffle: boolean, random: () => number = Math.random): number[] {
  const digits = [1, 2, 3, 4, 5, 6, 7, 8, 9, 0];
  if (!shuffle) return digits;
  for (let i = digits.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [digits[i], digits[j]] = [digits[j], digits[i]];
  }
  return digits;
}
