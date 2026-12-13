'use client';

import { animate, motion, useDragControls, useIsPresent, useMotionValue, useReducedMotion } from 'framer-motion';
import { useEffect, useRef, useState } from 'react';
import { sfx } from '../../lib/sfx';
import { fxAbsorb, fxBuildFrame } from '../../lib/fx';
import { HudRevealContext } from '../fx/reveal';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

const HEADER_H = 30;

function staggerFor(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return (h % 250) / 1000;
}

/**
 * How a widget is dressed. Not every widget belongs in the same box:
 *  - panel: the chamfered instrument plate with a titled header rail. For dense readouts and consoles.
 *  - card:  soft liquid glass with no header. The content speaks for itself.
 *  - bare:  no plate at all. The content floats on the HUD (a clock, a gauge, pictures).
 *  - media: edge to edge, for a picture, map, document or video.
 * Without a header rail the title and controls live in a strip that appears on hover.
 */
export type HudFrame = 'panel' | 'card' | 'bare' | 'media';
export type HudTone = 'accent' | 'amber' | 'violet' | 'mint';

const TONE_RGB: Record<Exclude<HudTone, 'accent'>, string> = {
  amber: '255, 181, 71',
  violet: '183, 156, 255',
  mint: '124, 245, 196',
};

interface HUDModuleProps {
  id: string;
  /** The widget's dress. Defaults to the classic panel. */
  frame?: HudFrame;
  /** Tints the frame only; the content keeps the theme colour. */
  tone?: HudTone;
  title?: string;
  initialX?: number;
  initialY?: number;
  width?: number | string;
  height?: number | string;
  children: React.ReactNode;
  onDelete?: (id: string) => void;
  className?: string;
  isExpanded?: boolean;
  onToggleExpand?: (id: string) => void;
  onResize?: (id: string, width: number, height: number) => void;
  /** Called when a drag ends, so the layout can remember where the panel was put. */
  onMove?: (id: string, x: number, y: number) => void;
  /** Where the pointer is while the panel is dragged. */
  onDragPoint?: (id: string, x: number, y: number) => void;
  /** Where the pointer let go. Returning true means the panel was taken (into memory) and is not to be placed. */
  onDropPoint?: (id: string, x: number, y: number) => boolean;
  /** Reports the height the panel needs for its content, so the layout can fit it. */
  onContentHeight?: (id: string, height: number) => void;
  /** Called on any pointer-down inside the panel, to raise it above the others. */
  onFocus?: (id: string) => void;
  zIndex?: number;
  /** Short status shown beside the title, e.g. "building" or "live". */
  status?: string;
  /** Keeps the edge light orbiting — for panels that are working or streaming. */
  busy?: boolean;
  /** When false the widget stays hidden; it materializes the moment this becomes true */
  scanReady?: boolean;
  /** Seconds to wait before this panel is built, so a whole layout assembles one panel after another. */
  revealDelay?: number;
  /** Full-bleed content (e.g. PDF iframe) without inner padding or scroll */
  embedContent?: boolean;
  /** Larger panel when expanded (for document viewing) */
  expandedSize?: 'standard' | 'large';
}

/**
 * The frame every HUD widget sits in: a chamfered glass plate that the Jarvis
 * core builds — particles fly out and trace the frame, brackets lock on, the
 * plate unfolds from a line and a scan reveals the content. Closing collapses
 * it to a line and the pieces are drawn back into the core.
 */
export function HUDModule({
  id,
  title,
  initialX = 0,
  initialY = 0,
  width = 300,
  height = 200,
  children,
  onDelete,
  className,
  isExpanded = false,
  onToggleExpand,
  onResize,
  onMove,
  onDragPoint,
  onDropPoint,
  onFocus,
  onContentHeight,
  zIndex = 10,
  status,
  busy = false,
  scanReady = true,
  revealDelay,
  embedContent = false,
  expandedSize = 'standard',
  frame = 'panel',
  tone = 'accent',
}: HUDModuleProps) {
  const isPanel = frame === 'panel';
  // Full-bleed frames never pad or scroll; their content fills them.
  const embed = embedContent || frame === 'media';
  const headerH = isPanel ? HEADER_H : 0;
  const pad = frame === 'bare' ? 8 : 16;
  const frameRgb = tone === 'accent' ? 'var(--accent-rgb)' : TONE_RGB[tone];
  const reduceMotion = useReducedMotion();
  const dragControls = useDragControls();
  const x = useMotionValue(initialX);
  const y = useMotionValue(initialY);
  const [hovered, setHovered] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [edgeOnce, setEdgeOnce] = useState(false);
  const draggingRef = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const isPresent = useIsPresent();
  // Seconds between asking the core for a frame and the frame being complete.
  const [build, setBuild] = useState<number | null>(null);
  // A panel that mounts into a running HUD is built at once; a boot-time panel waits its turn.
  const bootRef = useRef(!scanReady);
  const measureRef = useRef<HTMLDivElement>(null);
  const resizeRef = useRef({ startX: 0, startY: 0, startWidth: 0, startHeight: 0 });
  // Once the frame has been traced the panel opens straight away.
  const delay = { current: build ?? 0 };
  const ready = scanReady && build !== null;

  // Hidden again (standby): forget the build, so it is rebuilt in turn like at start-up.
  useEffect(() => {
    if (scanReady) return;
    bootRef.current = true;
    queueMicrotask(() => setBuild(null));
  }, [scanReady]);

  // Ask the core to build this panel: particles trace its frame, then it opens.
  useEffect(() => {
    if (!scanReady || build !== null) return;
    const wait = reduceMotion ? 0 : bootRef.current ? (revealDelay ?? staggerFor(id)) : 0;
    const timer = window.setTimeout(() => {
      const el = rootRef.current;
      const ms = el && !reduceMotion ? fxBuildFrame(el.getBoundingClientRect()) : 0;
      setBuild(ms / 1000);
      if (bootRef.current && ms > 0) {
        // One tick per panel as its frame lands, climbing slightly in pitch.
        window.setTimeout(() => sfx('tick', 0.5, 1 + Math.min(0.3, wait * 0.25)), ms * 0.8);
      }
    }, wait * 1000);
    return () => window.clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanReady]);

  // Closing: the panel breaks up and is drawn back into the core.
  useEffect(() => {
    if (isPresent || reduceMotion) return;
    const el = rootRef.current;
    if (el) fxAbsorb(el.getBoundingClientRect());
  }, [isPresent, reduceMotion]);

  const numW = typeof width === 'number' ? width : 300;
  const numH = typeof height === 'number' ? height : 200;

  // Follow layout-driven moves (window resize, preset load) unless being dragged.
  useEffect(() => {
    if (draggingRef.current || isExpanded) return;
    animate(x, initialX, { type: 'spring', stiffness: 260, damping: 32 });
    animate(y, initialY, { type: 'spring', stiffness: 260, damping: 32 });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialX, initialY]);

  // Expand to the centre of the screen; collapse back to the remembered spot.
  useEffect(() => {
    const spring = { type: 'spring' as const, stiffness: 300, damping: 32 };
    if (isExpanded) {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const w = expandedSize === 'large' ? Math.min(960, vw * 0.9) : vw * 0.6;
      const h = expandedSize === 'large' ? Math.min(vh * 0.88, 1200) : vh * 0.62;
      animate(x, (vw - w) / 2, spring);
      animate(y, (vh - h) / 2, spring);
    } else {
      animate(x, initialX, spring);
      animate(y, initialY, spring);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isExpanded]);

  // Measure the content (not the scroll box) and report what the panel needs.
  useEffect(() => {
    const el = measureRef.current;
    if (!el || !onContentHeight || isExpanded || embed) return;
    let frame = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => onContentHeight(id, Math.ceil(el.scrollHeight) + pad * 2 + headerH));
    });
    ro.observe(el);
    return () => { ro.disconnect(); cancelAnimationFrame(frame); };
  }, [id, onContentHeight, isExpanded, embed, pad, headerH]);

  useEffect(() => {
    if (!isExpanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onToggleExpand?.(id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isExpanded, id, onToggleExpand]);

  const expandedDims = () => {
    if (typeof window === 'undefined') return { width: numW, height: numH };
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    return expandedSize === 'large'
      ? { width: Math.min(960, vw * 0.9), height: Math.min(vh * 0.88, 1200) }
      : { width: vw * 0.6, height: vh * 0.62 };
  };

  const handleResizeStart = (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (typeof width !== 'number' || typeof height !== 'number') return;
    resizeRef.current = { startX: e.clientX, startY: e.clientY, startWidth: width, startHeight: height };

    const move = (ev: PointerEvent) => {
      if (!onResize) return;
      const w = Math.max(200, resizeRef.current.startWidth + ev.clientX - resizeRef.current.startX);
      const h = Math.max(140, resizeRef.current.startHeight + ev.clientY - resizeRef.current.startY);
      onResize(id, Math.round(w), Math.round(h));
    };
    const up = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
  };

  const dims = isExpanded ? expandedDims() : { width: numW, height: numH };
  const unfold = reduceMotion ? 0.01 : 0.46;

  return (
    <motion.div
      ref={rootRef}
      drag={!isExpanded}
      dragControls={dragControls}
      dragMomentum={false}
      dragListener={false}
      style={{ x, y, zIndex: isExpanded ? 50 : zIndex }}
      initial={{ width: numW, height: numH }}
      animate={dims}
      exit={{
        clipPath: reduceMotion
          ? 'inset(0% 0% 0% 0%)'
          : ['inset(0% 0% 0% 0%)', 'inset(49.5% 0% 49.5% 0%)', 'inset(49.5% 50% 49.5% 50%)'],
        opacity: [1, 1, 0],
        transition: { duration: reduceMotion ? 0.1 : 0.38, times: [0, 0.6, 1], ease: 'easeIn' },
      }}
      transition={{ type: 'spring', stiffness: 300, damping: 32 }}
      onHoverStart={() => setHovered(true)}
      onHoverEnd={() => setHovered(false)}
      onPointerDownCapture={() => onFocus?.(id)}
      onDragStart={() => { draggingRef.current = true; }}
      onDrag={onDragPoint ? (_, info) => onDragPoint(id, info.point.x, info.point.y) : undefined}
      onDragEnd={(_, info) => {
        draggingRef.current = false;
        if (onDropPoint?.(id, info.point.x, info.point.y)) return;
        // Dropped partly off screen: slide it back in before reporting where it is.
        const edge = 8;
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const w = Math.min(numW, vw - edge * 2);
        const h = Math.min(numH, vh - edge * 2);
        const nx = Math.round(Math.max(edge, Math.min(x.get(), vw - w - edge)));
        const ny = Math.round(Math.max(edge, Math.min(y.get(), vh - h - edge)));
        const spring = { type: 'spring' as const, stiffness: 300, damping: 30 };
        if (nx !== Math.round(x.get())) animate(x, nx, spring);
        if (ny !== Math.round(y.get())) animate(y, ny, spring);
        onMove?.(id, nx, ny);
      }}
      className={cn('jv-no-drag hud-noselect absolute left-0 top-0 flex flex-col pointer-events-auto', className)}
      data-hud-frame={frame}
      data-hud-id={id}
    >
      {/* Brackets lock on just outside the plate, then settle. */}
      {isPanel && <motion.div
        aria-hidden
        className="pointer-events-none absolute -inset-[5px] z-10"
        initial={{ opacity: 0, scale: 0.55 }}
        animate={ready
          ? { opacity: hovered || isExpanded ? 1 : 0.55, scale: 1 }
          : { opacity: 0, scale: 0.55 }}
        transition={{ duration: reduceMotion ? 0 : 0.26, ease: [0.2, 0.9, 0.3, 1], delay: revealed ? 0 : delay.current * 0.55 }}
      >
        <span className="absolute left-0 top-0 h-2.5 w-2.5 border-l border-t" style={{ borderColor: 'rgb(var(--accent-rgb))' }} />
        <span className="absolute right-0 bottom-0 h-2.5 w-2.5 border-r border-b" style={{ borderColor: 'rgb(var(--accent-rgb))' }} />
      </motion.div>}

      {/* Unfold: a line draws across, then opens into the plate. */}
      <motion.div
        className="relative h-full w-full"
        style={{
          filter: frame === 'bare' && !isExpanded
            ? undefined
            : isExpanded ? `drop-shadow(0 0 40px rgba(${frameRgb},0.25))` : `drop-shadow(0 0 14px rgba(${frameRgb},0.12))`,
        }}
        initial={{ clipPath: 'inset(49.5% 50% 49.5% 50%)' }}
        animate={ready
          ? { clipPath: ['inset(49.5% 50% 49.5% 50%)', 'inset(49.5% 0% 49.5% 0%)', 'inset(0% 0% 0% 0%)'] }
          : { clipPath: 'inset(49.5% 50% 49.5% 50%)' }}
        transition={revealed
          ? { duration: 0 }
          : { duration: unfold, times: [0, 0.45, 1], ease: [0.7, 0, 0.2, 1], delay: delay.current * 0.8 }}
        onAnimationComplete={() => {
          if (ready && !revealed) {
            setRevealed(true);
            setEdgeOnce(true);
          }
        }}
      >
        <div
          className={cn(
            'group',
            isPanel ? 'hud-plate' : frame === 'card' ? 'hud-card' : frame === 'media' ? 'hud-media' : 'hud-bare',
            !isPanel && (busy || hovered || isExpanded) && 'is-live',
            // A floating widget needs a backing once it is opened large over the rest.
            frame === 'bare' && isExpanded && 'is-backed',
          )}
          style={{ ['--frame-rgb' as string]: frameRgb }}
        >
          {isPanel && (
            <>
              <div
                className={cn('hud-edge', busy || hovered || isExpanded ? 'is-live' : edgeOnce && 'is-once')}
                onAnimationEnd={() => setEdgeOnce(false)}
              />
              <span className="hud-cut tr" />
              <span className="hud-cut bl" />
            </>
          )}

          {/* Header rail (panel) or hover strip (everything else) — the drag handle */}
          <div
            onPointerDown={(e) => { if (!isExpanded) dragControls.start(e); }}
            onDoubleClick={() => onToggleExpand?.(id)}
            className={cn(
              'z-[8] flex items-center justify-between gap-2 select-none',
              isPanel ? 'relative pl-3 pr-5' : 'hud-strip absolute inset-x-0 top-0 pl-3 pr-2',
              !isPanel && (hovered || isExpanded ? 'is-shown' : 'focus-within:opacity-100'),
              !isExpanded ? 'cursor-grab active:cursor-grabbing' : 'cursor-default',
            )}
            style={isPanel ? { height: HEADER_H, borderBottom: `1px solid rgba(${frameRgb},0.14)` } : { height: 28 }}
          >
            <div className="flex min-w-0 items-center gap-2">
              {isPanel && <span className="hud-pip shrink-0" />}
              <span
                className={cn('hud-font truncate font-semibold', isPanel ? 'text-[11.5px] tracking-[0.14em]' : 'text-[10px] tracking-[0.16em]')}
                style={{ color: isPanel ? 'var(--hud-ink)' : 'var(--hud-ink-dim)' }}
                title={title}
              >
                {title || (isPanel ? 'MODULE' : '')}
              </span>
              {status && (
                <span className="hud-font shrink-0 text-[10px] tracking-[0.1em]" style={{ color: `rgba(${frameRgb},0.75)` }}>
                  {status}
                </span>
              )}
            </div>
            <div
              className={cn(
                'flex items-center gap-0.5 transition-opacity duration-150',
                !isPanel || hovered || isExpanded ? 'opacity-100' : 'opacity-0 focus-within:opacity-100',
              )}
              onPointerDown={(e) => e.stopPropagation()}
            >
              {onToggleExpand && (
                <button
                  type="button"
                  aria-label={isExpanded ? 'Collapse widget' : 'Expand widget'}
                  title={isExpanded ? 'Collapse (Esc)' : 'Expand'}
                  className="hud-iconbtn"
                  onClick={() => { sfx('click', 0.35); onToggleExpand(id); }}
                >
                  {isExpanded ? (
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square"><path d="M9 3v6H3M15 3v6h6M9 21v-6H3M15 21v-6h6" /></svg>
                  ) : (
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square"><path d="M3 9V3h6M21 9V3h-6M3 15v6h6M21 15v6h-6" /></svg>
                  )}
                </button>
              )}
              {onDelete && (
                <button
                  type="button"
                  aria-label="Close widget"
                  title="Close"
                  className="hud-iconbtn danger"
                  onClick={() => { sfx('app_close', 0.6); onDelete(id); }}
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square"><path d="M6 6l12 12M18 6L6 18" /></svg>
                </button>
              )}
            </div>
          </div>

          {/* Content */}
          <motion.div
            className={cn(
              'relative z-[2]',
              embed
                ? 'min-h-0 overflow-hidden p-0'
                : 'hud-scroll overflow-y-auto overflow-x-hidden text-white/80',
            )}
            style={{ height: `calc(100% - ${headerH}px)`, ...(embed ? {} : { padding: pad }) }}
            initial={{ opacity: 0 }}
            animate={{ opacity: revealed ? 1 : 0 }}
            transition={{ duration: reduceMotion ? 0 : 0.22 }}
          >
            <HudRevealContext.Provider value={revealed}>
              {embed ? children : <div ref={measureRef}>{children}</div>}
            </HudRevealContext.Provider>
          </motion.div>

          {/* One scan sweep as the content arrives */}
          {revealed && !reduceMotion && frame !== 'bare' && (
            <motion.div
              aria-hidden
              className="pointer-events-none absolute inset-x-0 z-[6] h-px"
              style={{
                background: 'linear-gradient(90deg, transparent, rgba(var(--accent-rgb),0.9) 50%, transparent)',
                boxShadow: '0 0 14px 4px rgba(var(--accent-rgb),0.35)',
              }}
              initial={{ top: headerH, opacity: 1 }}
              animate={{ top: '100%', opacity: 0 }}
              transition={{ duration: 0.55, ease: 'easeIn' }}
            />
          )}

          {!isExpanded && onResize && (
            <div
              role="presentation"
              className="absolute bottom-0 right-0 z-[7] h-5 w-5 cursor-nwse-resize opacity-0 transition-opacity group-hover:opacity-100"
              onPointerDown={handleResizeStart}
            >
              <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden>
                <path d="M19 9L9 19M19 14l-5 5" stroke={`rgba(${frameRgb},0.7)`} strokeWidth="1" />
              </svg>
            </div>
          )}
        </div>
      </motion.div>
    </motion.div>
  );
}
