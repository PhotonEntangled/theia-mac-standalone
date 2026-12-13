'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ORDER_ETA, ORDER_PARTS, ORDER_VENDOR, type OrderKind } from '../../lib/workshopScene';
import { PCBWAY_GREEN, PcbwayLogo } from './PcbwayLogo';
import { sfx } from '../../lib/sfx';

/**
 * The parts order to PCBWay, played on the home screen. Parts appear on the
 * left, fly over the top of the visualizer and land as lines on the PCBWay
 * order on the right. A "Send to PCBWay" button then waits to be pressed; if
 * nobody presses it, it presses itself, so the voice scene never stalls. Once
 * sent, the confirmation stays up until the scene closes it.
 * The middle of the screen is left clear for the visualizer.
 *
 * It is an animation. Nothing is uploaded to or ordered from PCBWay.
 */

const STEP_MS = 430;
const FLY_MS = 760;
const START_MS = 450;
/** How long the button waits for a press before it sends by itself. */
const AUTO_SEND_MS = 2600;
const SENDING_MS = 1100;
/** After the confirmation appears, how long before the scene is told (so Jarvis can speak). */
const CONFIRM_BEAT_MS = 1300;

function PartArt({ kind }: { kind: OrderKind }) {
  const p = { fill: 'none', stroke: 'currentColor', strokeWidth: 2.2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  return (
    <svg viewBox="0 0 64 64" width="100%" height="100%" aria-hidden>
      {kind === 'pcb' && (
        <g {...p}>
          <rect x="9" y="12" width="46" height="40" rx="3" />
          <rect x="25" y="24" width="14" height="14" rx="1.5" />
          <path d="M25 28h-8v-8M25 34h-9v9M39 28h8v-7M39 34h7v10M30 24v-6M34 38v8" />
          <circle cx="17" cy="20" r="1.6" /><circle cx="47" cy="21" r="1.6" /><circle cx="16" cy="43" r="1.6" /><circle cx="46" cy="44" r="1.6" />
        </g>
      )}
      {kind === 'pcba' && (
        <g {...p}>
          <rect x="8" y="14" width="48" height="38" rx="3" />
          <rect x="15" y="21" width="15" height="12" rx="1" />
          <path d="M18 21v-4M22 21v-4M26 21v-4M18 33v4M22 33v4M26 33v4" />
          <rect x="37" y="20" width="12" height="8" rx="4" />
          <rect x="36" y="35" width="6" height="10" rx="1" /><rect x="45" y="35" width="6" height="10" rx="1" />
          <path d="M14 44h14M14 40h8" opacity={0.6} />
        </g>
      )}
      {kind === 'cnc' && (
        <g {...p}>
          <path d="M26 6h12v14H26zM29 20v14l3 5 3-5V20" />
          <path d="M29 25l6 3M29 30l6 3" />
          <path d="M8 44h18v-5h12v5h18v12H8z" />
          <path d="M14 50h36" opacity={0.55} />
        </g>
      )}
      {kind === 'print' && (
        <g {...p}>
          <path d="M32 8l20 11v24L32 54 12 43V19z" />
          <path d="M12 19l20 11 20-11M32 30v24" />
          <path d="M12 27l20 11 20-11M12 35l20 11 20-11" opacity={0.55} />
        </g>
      )}
      {kind === 'sheet' && (
        <g {...p}>
          <path d="M8 46l14-8h34l-14 8z" />
          <path d="M8 46V26l14-8v20" />
          <path d="M22 18h34v20" />
          <circle cx="34" cy="42" r="1.8" /><circle cx="44" cy="42" r="1.8" />
          <path d="M13 31v8M17 29v8" opacity={0.55} />
        </g>
      )}
    </svg>
  );
}

/** Where part n waits on the left, in viewport units. Two columns of four. */
function slot(n: number): { x: number; y: number } {
  return { x: 4 + (n % 2) * 14.5, y: 21 + Math.floor(n / 2) * 16 };
}

type Stage = 'building' | 'ready' | 'sending' | 'sent';

export function OrderParts({
  onConfirmed,
  onClose,
}: {
  /** The order has been confirmed on screen. */
  onConfirmed: () => void;
  onClose: () => void;
}) {
  const [shown, setShown] = useState(0);
  const [flying, setFlying] = useState<number[]>([]);
  const [landed, setLanded] = useState(0);
  const [stage, setStage] = useState<Stage>('building');
  const stageRef = useRef<Stage>('building');
  const timers = useRef<number[]>([]);
  const confirmed = useRef(onConfirmed);
  useEffect(() => { confirmed.current = onConfirmed; }, [onConfirmed]);

  const at = (ms: number, fn: () => void) => { timers.current.push(window.setTimeout(fn, ms)); };
  const go = (next: Stage) => { stageRef.current = next; setStage(next); };

  const send = useCallback(() => {
    if (stageRef.current !== 'ready') return;
    go('sending');
    sfx('select_confirm', 0.9);
    at(SENDING_MS, () => { go('sent'); sfx('command_done', 0.95); });
    at(SENDING_MS + CONFIRM_BEAT_MS, () => confirmed.current());
  }, []);

  useEffect(() => {
    sfx('command', 0.7);
    ORDER_PARTS.forEach((_, i) => {
      const t = START_MS + i * STEP_MS;
      at(t, () => { setShown(i + 1); sfx('tick', 0.55, 0.9 + i * 0.04); });
      at(t + 380, () => setFlying((f) => [...f, i]));
      at(t + 380 + FLY_MS, () => { setLanded(i + 1); setFlying((f) => f.filter((n) => n !== i)); sfx('data', 0.35, 1 + i * 0.05); });
    });
    const end = START_MS + (ORDER_PARTS.length - 1) * STEP_MS + 380 + FLY_MS;
    at(end + 300, () => { go('ready'); sfx('hologram', 0.6); });
    at(end + 300 + AUTO_SEND_MS, send);
    const pending = timers.current;
    return () => pending.forEach((t) => window.clearTimeout(t));
  }, [send]);

  const count = ORDER_PARTS.length;
  const sent = stage === 'sent';

  return (
    <motion.div
      className="hud-font pointer-events-none fixed inset-0 z-[66]"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.45 }}
      style={{
        background:
          'radial-gradient(circle at 50% 52%, rgba(2,8,14,0) 0, rgba(2,8,14,0) 21vmin, rgba(2,8,14,0.78) 46vmin, rgba(2,8,14,0.9) 100%)',
      }}
    >
      <div className="absolute" style={{ left: '4vw', top: '7vh' }}>
        <div style={{ fontSize: 'clamp(10px, 0.85vw, 13px)', letterSpacing: '0.42em', color: 'var(--accent-hex)' }}>EMAG BOOT · ORDERING FROM</div>
        <div style={{ marginTop: '1vh' }}><PcbwayLogo height="clamp(44px, 7vh, 80px)" /></div>
      </div>

      {/* Parts waiting to be sent */}
      {ORDER_PARTS.slice(0, shown).map((part, i) => {
        const s = slot(i);
        const gone = landed > i || flying.includes(i);
        return (
          <motion.div
            key={part.id}
            className="absolute"
            initial={{ opacity: 0, scale: 0.6, filter: 'blur(8px)' }}
            animate={{ opacity: gone ? 0.32 : 1, scale: 1, filter: 'blur(0px)' }}
            transition={{ duration: 0.32 }}
            style={{ left: `${s.x}vw`, top: `${s.y}vh`, width: '13vw' }}
          >
            <div style={{ width: 'clamp(40px, 4.2vw, 76px)', height: 'clamp(40px, 4.2vw, 76px)', color: 'var(--accent-hex)', filter: 'drop-shadow(0 0 10px rgba(var(--accent-rgb),0.7))' }}>
              <PartArt kind={part.kind} />
            </div>
            <div style={{ fontSize: 'clamp(11px, 1vw, 16px)', color: 'var(--hud-ink)', marginTop: 6, lineHeight: 1.2 }}>{part.name}</div>
            <div style={{ fontSize: 'clamp(9px, 0.72vw, 12px)', letterSpacing: '0.08em', color: 'var(--hud-ink-dim)' }}>{part.spec}</div>
            <div className="hud-num" style={{ fontSize: 'clamp(9px, 0.72vw, 12px)', letterSpacing: '0.2em', color: gone ? 'var(--hud-mint)' : 'var(--accent-hex)', marginTop: 2 }}>
              {gone ? 'ADDED' : `× ${part.qty}`}
            </div>
          </motion.div>
        );
      })}

      {/* Parts in flight: up and over the visualizer */}
      {flying.map((i) => {
        const s = slot(i);
        const part = ORDER_PARTS[i];
        return (
          <motion.div
            key={`fly-${part.id}`}
            className="absolute"
            initial={{ left: `${s.x + 1}vw`, top: `${s.y}vh`, scale: 1, opacity: 1, rotate: 0 }}
            animate={{
              left: [`${s.x + 1}vw`, '47vw', '76vw'],
              top: [`${s.y}vh`, '5vh', `${26 + i * 5.2}vh`],
              scale: [1, 1.5, 0.45],
              opacity: [1, 1, 0.2],
              rotate: [0, 160, 360],
            }}
            transition={{ duration: FLY_MS / 1000, ease: [0.45, 0, 0.3, 1], times: [0, 0.5, 1] }}
            style={{ width: 'clamp(40px, 4.2vw, 76px)', height: 'clamp(40px, 4.2vw, 76px)', color: '#fff', filter: `drop-shadow(0 0 16px ${PCBWAY_GREEN}) drop-shadow(0 0 36px ${PCBWAY_GREEN})` }}
          >
            <PartArt kind={part.kind} />
          </motion.div>
        );
      })}

      {/* The PCBWay order */}
      <div className="pointer-events-auto absolute" style={{ right: '3.5vw', top: '11vh', width: 'clamp(290px, 26vw, 480px)' }}>
        <div className="flex items-center justify-between" style={{ borderBottom: `2px solid ${PCBWAY_GREEN}`, paddingBottom: 10 }}>
          <PcbwayLogo height="clamp(34px, 5vh, 56px)" />
          <span className="hud-num" style={{ fontSize: 'clamp(10px, 0.8vw, 13px)', letterSpacing: '0.24em', color: 'var(--hud-ink-dim)' }}>INSTANT QUOTE</span>
        </div>
        <div style={{ minHeight: `${count * 5.2}vh`, paddingTop: '1vh' }}>
          {ORDER_PARTS.slice(0, landed).map((part) => (
            <motion.div
              key={part.id}
              initial={{ opacity: 0, x: 26 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.25 }}
              className="flex items-center gap-3"
              style={{ height: '5.2vh', borderBottom: '1px solid rgba(31,131,59,0.4)' }}
            >
              <span style={{ width: '2.6vh', height: '2.6vh', color: 'var(--hud-mint)', flex: 'none' }}><PartArt kind={part.kind} /></span>
              <span className="min-w-0 flex-1 truncate" style={{ fontSize: 'clamp(11px, 0.95vw, 15px)', color: 'var(--hud-ink)' }}>{part.name}</span>
              <span style={{ fontSize: 'clamp(8px, 0.66vw, 11px)', letterSpacing: '0.16em', textTransform: 'uppercase', color: 'var(--hud-ink-dim)' }}>{part.service}</span>
              <span className="hud-num" style={{ fontSize: 'clamp(10px, 0.85vw, 14px)', color: 'var(--hud-ink)', minWidth: '2.4em', textAlign: 'right' }}>× {part.qty}</span>
            </motion.div>
          ))}
        </div>
        <div className="flex items-baseline justify-between hud-num" style={{ marginTop: '1.2vh', fontSize: 'clamp(10px, 0.8vw, 13px)', letterSpacing: '0.28em', color: 'var(--hud-ink-dim)' }}>
          <span>{landed} OF {count} PARTS</span>
          <span>GERBERS · STEP · STL</span>
        </div>

        {/* The button. A press sends it; left alone, it sends itself. */}
        <AnimatePresence mode="wait">
          {(stage === 'ready' || stage === 'sending') && (
            <motion.button
              key="send"
              onClick={send}
              onPointerDown={(e) => e.stopPropagation()}
              initial={{ opacity: 0, y: 14, scale: 0.94 }}
              animate={{ opacity: 1, y: 0, scale: stage === 'sending' ? 0.97 : [1, 1.035, 1] }}
              exit={{ opacity: 0, scale: 0.9 }}
              transition={stage === 'sending' ? { duration: 0.15 } : { scale: { duration: 1.1, repeat: Infinity }, default: { duration: 0.3 } }}
              className="relative flex w-full items-center justify-center overflow-hidden"
              style={{
                marginTop: '2vh', height: 'clamp(52px, 7.6vh, 84px)', gap: '0.8vw',
                borderRadius: 14, cursor: 'pointer',
                background: PCBWAY_GREEN, color: '#fff',
                boxShadow: `0 0 0 2px rgba(255,255,255,0.22) inset, 0 0 44px -6px ${PCBWAY_GREEN}, 0 16px 34px -16px #000`,
              }}
            >
              {stage === 'sending' && (
                <motion.span
                  className="absolute inset-y-0 left-0"
                  initial={{ width: '0%' }}
                  animate={{ width: '100%' }}
                  transition={{ duration: SENDING_MS / 1000, ease: 'easeInOut' }}
                  style={{ background: 'rgba(255,255,255,0.3)' }}
                />
              )}
              <span className="relative" style={{ fontWeight: 800, letterSpacing: '0.16em', fontSize: 'clamp(13px, 1.25vw, 21px)' }}>
                {stage === 'sending' ? 'SENDING TO' : 'SEND TO'}
              </span>
              <span className="relative"><PcbwayLogo height="clamp(32px, 5vh, 56px)" /></span>
            </motion.button>
          )}
          {sent && (
            <motion.div
              key="sent"
              initial={{ opacity: 0, scale: 1.5, rotate: -8 }}
              animate={{ opacity: 1, scale: 1, rotate: -2 }}
              transition={{ type: 'spring', stiffness: 400, damping: 17 }}
              className="relative flex flex-col items-center text-center"
              style={{
                marginTop: '2vh', padding: '1.8vh 1.2vw 1.6vh',
                borderRadius: 14,
                border: `2px solid ${PCBWAY_GREEN}`,
                background: 'rgba(31,131,59,0.2)',
                boxShadow: `0 0 50px -8px ${PCBWAY_GREEN}, inset 0 0 30px -12px ${PCBWAY_GREEN}`,
              }}
            >
              <PcbwayLogo height="clamp(44px, 7vh, 82px)" />
              <div style={{ marginTop: '1.1vh', fontSize: 'clamp(16px, 1.7vw, 30px)', letterSpacing: '0.1em', color: '#fff', lineHeight: 1.15 }}>
                {count} PARTS ORDERED FROM {ORDER_VENDOR.toUpperCase()}
              </div>
              <div style={{ marginTop: '0.6vh', fontSize: 'clamp(11px, 1.05vw, 18px)', letterSpacing: '0.14em', color: 'var(--hud-ink)' }}>{ORDER_ETA}</div>
              <button
                aria-label="Close order"
                onClick={() => { sfx('app_close'); onClose(); }}
                onPointerDown={(e) => e.stopPropagation()}
                className="absolute flex items-center justify-center"
                style={{ right: -14, top: -14, width: 38, height: 38, borderRadius: '50%', background: 'rgba(4,16,26,0.92)', color: 'var(--hud-ink)', fontSize: 19, boxShadow: `inset 0 0 0 1px ${PCBWAY_GREEN}`, cursor: 'pointer' }}
              >
                ×
              </button>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </motion.div>
  );
}
