'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { sfx } from '../lib/sfx';
import { cleanPadStyle, cleanPinLength, padDigits, verifyPin, type LockPadStyle } from '../lib/pin';

export const LOCK_EVENT = 'jarvis:lock';
export const UNLOCK_EVENT = 'jarvis:unlock';
export const LOCKED_FLAG_KEY = 'jarvis_locked';

/** Read the lock config straight from saved settings so this component works
 *  no matter where it's mounted (page.tsx, above everything). */
interface LockConfig {
  enabled: boolean;
  pinHash: string;
  autoMinutes: number;
  padStyle: LockPadStyle;
  shuffle: boolean;
  pinLength: number;
}

const NO_LOCK: LockConfig = { enabled: false, pinHash: '', autoMinutes: 0, padStyle: 'numpad', shuffle: false, pinLength: 4 };

function readLockConfig(): LockConfig {
  try {
    const raw = localStorage.getItem('jarvis_settings');
    if (!raw) return NO_LOCK;
    const s = JSON.parse(raw) as {
      lockEnabled?: boolean; lockPinHash?: string; lockAutoMinutes?: number;
      lockPadStyle?: unknown; lockPadShuffle?: unknown; lockPinLength?: unknown;
    };
    return {
      enabled: !!s.lockEnabled && !!s.lockPinHash,
      pinHash: s.lockPinHash ?? '',
      autoMinutes: s.lockAutoMinutes ?? 0,
      padStyle: cleanPadStyle(s.lockPadStyle),
      shuffle: s.lockPadShuffle === true,
      pinLength: cleanPinLength(s.lockPinLength),
    };
  } catch {
    return NO_LOCK;
  }
}

export function isInterfaceLocked(): boolean {
  if (typeof window === 'undefined') return false;
  return localStorage.getItem(LOCKED_FLAG_KEY) === '1' && readLockConfig().enabled;
}

const RING_RADIUS = 130;          // lock ring radius (px)
const DROP_THRESHOLD = 110;       // px from center that counts as "dropped in"

interface BubbleSpec {
  digit: number;
  angle: number;   // radians
  radius: number;  // distance from center
  floatDur: number;
  floatDelay: number;
}

function randomBubbles(): BubbleSpec[] {
  // 10 digits spread around the circle with jittered angles and radii so the
  // arrangement is different every time (also thwarts pattern-watching)
  const digits = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].sort(() => Math.random() - 0.5);
  return digits.map((digit, i) => ({
    digit,
    angle: (i / 10) * Math.PI * 2 + (Math.random() - 0.5) * 0.35,
    radius: RING_RADIUS + 90 + Math.random() * 80,
    floatDur: 3 + Math.random() * 2.5,
    floatDelay: Math.random() * 2,
  }));
}

/**
 * PIN lock. Two ways in, chosen in Settings → Security:
 *  - Number pad (default): a standard keypad, tap the digits.
 *  - Floating numbers: a large lock glyph sits inside an arc-reactor style
 * ring; number bubbles float around it on tether lines. Drag a bubble into
 * the ring to enter that digit — the lock flashes the number and one of the
 * four dots below fills in. Wrong PIN scatters the bubbles and shakes.
 */
export function LockScreen({ onUnlock }: { onUnlock: () => void }) {
  const [bubbles, setBubbles] = useState<BubbleSpec[]>([]);
  const [entered, setEntered] = useState<number[]>([]);
  const [flashDigit, setFlashDigit] = useState<number | null>(null);
  const [shake, setShake] = useState(0);
  const [failCount, setFailCount] = useState(0);
  const [unlocking, setUnlocking] = useState(false);
  const centerRef = useRef<HTMLDivElement>(null);
  const flashTimeout = useRef<number | null>(null);
  const enteredRef = useRef<number[]>([]);
  // Read once: this only mounts on the client, at the moment the lock comes up
  const [config] = useState(readLockConfig);
  const orbit = config.padStyle === 'orbit';
  const pinLength = config.pinLength;
  const shufflePad = !orbit && config.shuffle;
  const [padKeys, setPadKeys] = useState(() => padDigits(shufflePad));

  useEffect(() => {
    enteredRef.current = entered;
  }, [entered]);

  useEffect(() => {
    // Deferred so the bubbles animate in after the backdrop appears
    const t = window.setTimeout(() => { if (orbit) setBubbles(randomBubbles()); }, 50);
    return () => {
      window.clearTimeout(t);
      if (flashTimeout.current) window.clearTimeout(flashTimeout.current);
    };
  }, [orbit]);

  const registerDigit = useCallback((digit: number) => {
    if (unlocking) return;
    const current = enteredRef.current;
    if (current.length >= pinLength) return;
    sfx('click', 0.6);
    setFlashDigit(digit);
    if (flashTimeout.current) window.clearTimeout(flashTimeout.current);
    flashTimeout.current = window.setTimeout(() => setFlashDigit(null), 650);

    const next = [...current, digit];
    setEntered(next);

    if (next.length === pinLength) {
      const { pinHash } = readLockConfig();
      window.setTimeout(() => {
        if (verifyPin(next.join(''), pinHash)) {
          sfx('select_confirm', 0.7);
          setUnlocking(true);
          window.setTimeout(onUnlock, 700);
        } else {
          sfx('error', 0.6);
          setShake((s) => s + 1);
          setFailCount((f) => f + 1);
          setEntered([]);
          if (orbit) setBubbles(randomBubbles());
          else if (shufflePad) setPadKeys(padDigits(true));
        }
      }, 350);
    }
  }, [onUnlock, unlocking, orbit, pinLength, shufflePad]);

  const backspace = useCallback(() => setEntered((prev) => prev.slice(0, -1)), []);

  // Keyboard entry works with either style
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (/^[0-9]$/.test(e.key)) registerDigit(parseInt(e.key, 10));
      if (e.key === 'Backspace') backspace();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [registerDigit, backspace]);

  const intruder = failCount >= 3;
  const accent = intruder ? '#f87171' : '#22d3ee';
  // The number pad takes the look's own colour; red once it turns hostile
  const padRgb = intruder ? '248, 113, 113' : 'var(--accent-rgb)';

  const ringSegments = useMemo(() => Array.from({ length: 48 }, (_, i) => (i / 48) * 360), []);

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.45 } }}
      className="fixed inset-0 z-[90] flex items-center justify-center overflow-hidden select-none"
      style={{
        background: 'rgba(0,0,0,0.55)',
        backdropFilter: 'blur(18px)',
        WebkitBackdropFilter: 'blur(18px)',
      }}
    >
      {/* Status line */}
      <div className="absolute top-8 inset-x-0 flex flex-col items-center gap-1 pointer-events-none">
        <span className="font-mono text-[11px] uppercase tracking-[0.5em]" style={{ color: accent }}>
          {intruder ? 'Unauthorized access detected' : 'Interface locked'}
        </span>
        <span className="font-mono text-[9px] uppercase tracking-[0.3em] text-white/25">
          {intruder ? `${failCount} failed attempts logged` : orbit ? 'Drag a number into the reactor to enter your PIN' : 'Enter your PIN'}
        </span>
      </div>

      {/* Floating numbers: center assembly — shakes on wrong PIN */}
      {orbit && <motion.div
        key={shake}
        ref={centerRef}
        initial={shake > 0 ? { x: 0 } : false}
        animate={shake > 0 ? { x: [0, -14, 12, -8, 6, 0] } : {}}
        transition={{ duration: 0.45 }}
        className="relative flex items-center justify-center"
        style={{ width: RING_RADIUS * 2, height: RING_RADIUS * 2 }}
      >
        {/* Tether lines + bubbles live in an oversized layer around the ring */}
        <div className="absolute left-1/2 top-1/2 pointer-events-none" style={{ width: 0, height: 0 }}>
          <svg
            className="absolute overflow-visible"
            style={{ left: 0, top: 0 }}
            width="1" height="1"
          >
            {bubbles.map((b) => {
              const x1 = Math.cos(b.angle) * RING_RADIUS;
              const y1 = Math.sin(b.angle) * RING_RADIUS;
              const x2 = Math.cos(b.angle) * b.radius;
              const y2 = Math.sin(b.angle) * b.radius;
              return (
                <line
                  key={`line-${b.digit}`}
                  x1={x1} y1={y1} x2={x2} y2={y2}
                  stroke={accent} strokeOpacity="0.25" strokeWidth="1"
                  strokeDasharray="3 5"
                />
              );
            })}
          </svg>

          {bubbles.map((b) => (
            <NumberBubble
              key={`bubble-${b.digit}-${shake}`}
              spec={b}
              accent={accent}
              disabled={unlocking}
              onDrop={registerDigit}
              getCenter={() => {
                const rect = centerRef.current?.getBoundingClientRect();
                return rect
                  ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
                  : { x: window.innerWidth / 2, y: window.innerHeight / 2 };
              }}
            />
          ))}
        </div>

        {/* Segmented reactor ring */}
        <motion.svg
          className="absolute inset-0 pointer-events-none"
          viewBox={`0 0 ${RING_RADIUS * 2} ${RING_RADIUS * 2}`}
          animate={{ rotate: unlocking ? 180 : 360 }}
          transition={unlocking
            ? { duration: 0.7, ease: 'easeInOut' }
            : { duration: 40, repeat: Infinity, ease: 'linear' }}
        >
          {ringSegments.map((deg) => (
            <rect
              key={deg}
              x={RING_RADIUS - 1}
              y={2}
              width={2}
              height={10}
              fill={accent}
              opacity={0.55}
              transform={`rotate(${deg} ${RING_RADIUS} ${RING_RADIUS})`}
            />
          ))}
          <circle cx={RING_RADIUS} cy={RING_RADIUS} r={RING_RADIUS - 18} fill="none" stroke={accent} strokeOpacity="0.35" strokeWidth="1" />
          <circle cx={RING_RADIUS} cy={RING_RADIUS} r={RING_RADIUS - 24} fill="none" stroke={accent} strokeOpacity="0.12" strokeWidth="8" />
        </motion.svg>

        {/* Glow */}
        <div
          className="absolute inset-6 rounded-full pointer-events-none"
          style={{ boxShadow: `0 0 60px ${accent}33, inset 0 0 60px ${accent}1a` }}
        />

        {/* Lock glyph / flashed digit */}
        <AnimatePresence mode="wait">
          {flashDigit !== null ? (
            <motion.span
              key={`digit-${flashDigit}-${entered.length}`}
              initial={{ opacity: 0, scale: 1.8 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.6 }}
              transition={{ duration: 0.2 }}
              className="font-mono font-bold pointer-events-none"
              style={{ fontSize: 96, color: accent, textShadow: `0 0 30px ${accent}` }}
            >
              {flashDigit}
            </motion.span>
          ) : (
            <motion.svg
              key={unlocking ? 'unlocked' : 'locked'}
              initial={{ opacity: 0, scale: 0.8 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.8 }}
              viewBox="0 0 24 24" width="88" height="88" fill="none"
              stroke={unlocking ? '#34d399' : accent} strokeWidth="1.4"
              strokeLinecap="round" strokeLinejoin="round"
              style={{ filter: `drop-shadow(0 0 14px ${unlocking ? '#34d399' : accent})` }}
              className="pointer-events-none"
            >
              <rect x="4.5" y="10.5" width="15" height="10" rx="1.5" />
              {unlocking
                ? <path d="M8 10.5V7a4 4 0 0 1 7.5-1.9" />
                : <path d="M8 10.5V7a4 4 0 0 1 8 0v3.5" />}
              <circle cx="12" cy="15" r="1.4" fill={unlocking ? '#34d399' : accent} stroke="none" />
            </motion.svg>
          )}
        </AnimatePresence>
      </motion.div>}

      {orbit && (
        <div className="absolute bottom-[18%] inset-x-0 flex items-center justify-center gap-5 pointer-events-none">
          <PinDots length={pinLength} filled={entered.length} color={accent} />
        </div>
      )}

      {/* Number pad: lock, dots and keys in one column — shakes on wrong PIN */}
      {!orbit && (
        <motion.div
          key={shake}
          initial={shake > 0 ? { x: 0 } : false}
          animate={shake > 0 ? { x: [0, -14, 12, -8, 6, 0] } : {}}
          transition={{ duration: 0.45 }}
          className="relative flex flex-col items-center gap-7"
        >
          <LockGlyph open={unlocking} color={unlocking ? '#34d399' : `rgb(${padRgb})`} />
          <div className="flex items-center justify-center gap-4 pointer-events-none">
            <PinDots length={pinLength} filled={entered.length} color={`rgb(${padRgb})`} />
          </div>
          <NumberPad
            digits={padKeys}
            rgb={padRgb}
            disabled={unlocking}
            canBackspace={entered.length > 0}
            onDigit={registerDigit}
            onBackspace={backspace}
          />
        </motion.div>
      )}
    </motion.div>
  );
}

// ── PIN dots (both styles) ───────────────────────────────────────────────────

function PinDots({ length, filled, color }: { length: number; filled: number; color: string }) {
  return (
    <>
      {Array.from({ length }, (_, i) => {
        const on = i < filled;
        return (
          <motion.div
            key={i}
            animate={on ? { scale: [1, 1.4, 1] } : { scale: 1 }}
            transition={{ duration: 0.25 }}
            className="rounded-full"
            style={{
              width: 12,
              height: 12,
              background: on ? color : 'transparent',
              border: `1px solid ${on ? color : 'rgba(255,255,255,0.25)'}`,
              boxShadow: on ? `0 0 12px ${color}` : 'none',
            }}
          />
        );
      })}
    </>
  );
}

// ── Standard number pad ──────────────────────────────────────────────────────

function LockGlyph({ open, color }: { open: boolean; color: string }) {
  return (
    <svg
      viewBox="0 0 24 24" width="46" height="46" fill="none"
      stroke={color} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"
      style={{ filter: `drop-shadow(0 0 10px ${color})`, transition: 'stroke 0.2s' }}
      className="pointer-events-none"
      aria-hidden
    >
      <rect x="4.5" y="10.5" width="15" height="10" rx="1.5" />
      {open
        ? <path d="M8 10.5V7a4 4 0 0 1 7.5-1.9" />
        : <path d="M8 10.5V7a4 4 0 0 1 8 0v3.5" />}
      <circle cx="12" cy="15" r="1.4" fill={color} stroke="none" />
    </svg>
  );
}

const PAD_KEY_SIZE = 'clamp(54px, 11vh, 76px)';

function NumberPad({
  digits, rgb, disabled, canBackspace, onDigit, onBackspace,
}: {
  /** Ten digits in reading order; the last one sits alone on the bottom row */
  digits: number[];
  /** "r, g, b" or a CSS variable holding that */
  rgb: string;
  disabled: boolean;
  canBackspace: boolean;
  onDigit: (digit: number) => void;
  onBackspace: () => void;
}) {
  const keyStyle: React.CSSProperties = {
    width: PAD_KEY_SIZE,
    height: PAD_KEY_SIZE,
    fontSize: 26,
    color: `rgb(${rgb})`,
    background: `linear-gradient(180deg, rgba(${rgb}, 0.14), rgba(${rgb}, 0.04))`,
    border: `1px solid rgba(${rgb}, 0.45)`,
    boxShadow: `inset 0 1px 0 rgba(255,255,255,0.12), 0 0 18px -6px rgba(${rgb}, 0.6)`,
    textShadow: `0 0 10px rgba(${rgb}, 0.7)`,
    touchAction: 'manipulation',
  };
  const key = (digit: number) => (
    <motion.button
      key={digit}
      type="button"
      disabled={disabled}
      whileTap={{ scale: 0.9, backgroundColor: `rgba(${rgb}, 0.35)` }}
      whileHover={{ scale: 1.05 }}
      onClick={() => onDigit(digit)}
      className="flex items-center justify-center rounded-2xl font-mono font-semibold outline-none focus-visible:ring-2 focus-visible:ring-white/60"
      style={keyStyle}
    >
      {digit}
    </motion.button>
  );

  return (
    <div className="grid grid-cols-3 gap-3.5" role="group" aria-label="PIN number pad">
      {digits.slice(0, 9).map(key)}
      <span aria-hidden />
      {key(digits[9])}
      <motion.button
        type="button"
        disabled={disabled || !canBackspace}
        whileTap={{ scale: 0.9 }}
        onClick={onBackspace}
        aria-label="Delete last digit"
        className="flex items-center justify-center rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-white/60"
        style={{
          width: PAD_KEY_SIZE,
          height: PAD_KEY_SIZE,
          color: `rgb(${rgb})`,
          opacity: canBackspace ? 0.85 : 0.25,
          transition: 'opacity 0.15s',
          touchAction: 'manipulation',
        }}
      >
        <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M9 5.5h10.5a1.5 1.5 0 0 1 1.5 1.5v10a1.5 1.5 0 0 1-1.5 1.5H9L3 12z" />
          <path d="m12 9.5 5 5m0-5-5 5" />
        </svg>
      </motion.button>
    </div>
  );
}

// ── Individual draggable number bubble ───────────────────────────────────────

function NumberBubble({
  spec, accent, disabled, onDrop, getCenter,
}: {
  spec: BubbleSpec;
  accent: string;
  disabled: boolean;
  onDrop: (digit: number) => void;
  getCenter: () => { x: number; y: number };
}) {
  const anchorX = Math.cos(spec.angle) * spec.radius;
  const anchorY = Math.sin(spec.angle) * spec.radius;
  const [dragging, setDragging] = useState(false);

  return (
    // Outer layer: anchor position + gentle idle float
    <motion.div
      className="absolute pointer-events-none"
      style={{ left: anchorX - 26, top: anchorY - 26 }}
      animate={dragging ? { x: 0, y: 0 } : { x: [0, 6, -4, 0], y: [0, -6, 5, 0] }}
      transition={{ duration: spec.floatDur, delay: spec.floatDelay, repeat: Infinity, ease: 'easeInOut' }}
    >
      {/* Inner layer: the draggable bubble; springs back after release */}
      <motion.div
        drag={!disabled}
        dragSnapToOrigin
        dragMomentum={false}
        dragElastic={0.12}
        whileDrag={{ scale: 1.25, zIndex: 10 }}
        whileHover={{ scale: 1.1 }}
        onDragStart={() => setDragging(true)}
        onDragEnd={(_e, info) => {
          setDragging(false);
          const center = getCenter();
          const dist = Math.hypot(info.point.x - center.x, info.point.y - center.y);
          if (dist < DROP_THRESHOLD) onDrop(spec.digit);
        }}
        className="pointer-events-auto flex items-center justify-center rounded-full cursor-grab active:cursor-grabbing font-mono font-bold"
        style={{
          width: 52,
          height: 52,
          fontSize: 20,
          color: accent,
          background: 'rgba(0,0,0,0.7)',
          border: `1px solid ${accent}88`,
          boxShadow: `0 0 16px ${accent}44, inset 0 0 12px ${accent}22`,
          textShadow: `0 0 8px ${accent}`,
        }}
      >
        {spec.digit}
      </motion.div>
    </motion.div>
  );
}

/**
 * Controller that owns lock state. Mount once in page.tsx above everything.
 * Listens for jarvis:lock / jarvis:unlock events, persists across reloads,
 * and auto-locks after the configured idle timeout.
 */
export function LockController() {
  const [locked, setLocked] = useState(false);

  // Restore lock state after hydration + subscribe to lock/unlock events
  useEffect(() => {
    const restore = window.setTimeout(() => {
      if (isInterfaceLocked()) setLocked(true);
    }, 0);

    const lockHandler = () => {
      if (!readLockConfig().enabled) return;
      localStorage.setItem(LOCKED_FLAG_KEY, '1');
      sfx('switch_interface', 0.6);
      setLocked(true);
    };
    const unlockHandler = () => {
      localStorage.removeItem(LOCKED_FLAG_KEY);
      setLocked(false);
    };
    window.addEventListener(LOCK_EVENT, lockHandler);
    window.addEventListener(UNLOCK_EVENT, unlockHandler);
    return () => {
      window.clearTimeout(restore);
      window.removeEventListener(LOCK_EVENT, lockHandler);
      window.removeEventListener(UNLOCK_EVENT, unlockHandler);
    };
  }, []);

  // Auto-lock on idle
  useEffect(() => {
    let idleTimer: number | null = null;

    const arm = () => {
      if (idleTimer) window.clearTimeout(idleTimer);
      const { enabled, autoMinutes } = readLockConfig();
      if (!enabled || !autoMinutes || autoMinutes <= 0) return;
      idleTimer = window.setTimeout(() => {
        window.dispatchEvent(new CustomEvent(LOCK_EVENT));
      }, autoMinutes * 60_000);
    };

    const events: (keyof WindowEventMap)[] = ['pointermove', 'pointerdown', 'keydown', 'wheel'];
    events.forEach((ev) => window.addEventListener(ev, arm, { passive: true }));
    arm();
    return () => {
      if (idleTimer) window.clearTimeout(idleTimer);
      events.forEach((ev) => window.removeEventListener(ev, arm));
    };
  }, [locked]);

  const unlock = () => {
    localStorage.removeItem(LOCKED_FLAG_KEY);
    setLocked(false);
  };

  return (
    <AnimatePresence>
      {locked && <LockScreen key="lockscreen" onUnlock={unlock} />}
    </AnimatePresence>
  );
}
