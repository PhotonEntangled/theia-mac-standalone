'use client';

/**
 * Pieces that let the Jarvis core "build" content with particles.
 *
 *  - HudRevealContext: true once the panel around you has finished opening.
 *  - TracedPath: an SVG path the core draws — particles fly to it in order and
 *    the stroke appears where they land.
 *  - FxAssemble: any block; particles gather where it will be, then it fades in.
 *
 * Each plays once per mount. Later data refreshes just update in place.
 */

import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { fxStream, type FxPoint } from '../../lib/fx';

export const HudRevealContext = createContext(true);

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

type TracedPathProps = Omit<React.SVGProps<SVGPathElement>, 'ref'> & {
  /** Later lines in the same chart start a beat after earlier ones. */
  order?: number;
  /** Called when the line has finished drawing. */
  onDrawn?: () => void;
};

export function TracedPath({ d, order = 0, onDrawn, ...rest }: TracedPathProps) {
  const ref = useRef<SVGPathElement>(null);
  const revealed = useContext(HudRevealContext);
  const startedRef = useRef(false);
  const doneRef = useRef(false);
  const onDrawnRef = useRef(onDrawn);
  useEffect(() => { onDrawnRef.current = onDrawn; }, [onDrawn]);

  // Keep the stroke hidden until it has been drawn.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || doneRef.current || !d) return;
    const len = el.getTotalLength();
    el.style.strokeDasharray = `${len}`;
    if (!startedRef.current) el.style.strokeDashoffset = `${len}`;
  }, [d]);

  useEffect(() => {
    const el = ref.current;
    if (!el || !d || !revealed || startedRef.current) return;
    startedRef.current = true;

    const finish = () => {
      doneRef.current = true;
      el.style.strokeDasharray = '';
      el.style.strokeDashoffset = '';
      onDrawnRef.current?.();
    };

    const len = el.getTotalLength();
    if (prefersReducedMotion() || len < 2) { finish(); return; }

    const ctm = el.getScreenCTM();
    const targets: FxPoint[] = [];
    if (ctm) {
      const n = Math.max(10, Math.min(70, Math.round(len / 7)));
      for (let i = 0; i <= n; i++) {
        const p = el.getPointAtLength((i / n) * len);
        const s = new DOMPoint(p.x, p.y).matrixTransform(ctm);
        targets.push({ x: s.x, y: s.y });
      }
    }
    const draw = Math.max(450, Math.min(900, len * 2.2));
    const { first } = fxStream({ targets, travel: 480, spread: draw, hold: 220, size: 1.3, curve: 0.3 });
    const anim = el.animate(
      [{ strokeDashoffset: len }, { strokeDashoffset: 0 }],
      { duration: draw, delay: first + order * 140, easing: 'linear', fill: 'forwards' },
    );
    anim.onfinish = () => { anim.cancel(); finish(); };
  }, [d, revealed, order]);

  return <path ref={ref} d={d} {...rest} />;
}

/** Particles gather where the block will be, then the block resolves into view. */
export function FxAssemble({
  children, className, style, ready = true,
}: {
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
  /** Hold the effect until the content has real data to show. */
  ready?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const revealed = useContext(HudRevealContext);
  const startedRef = useRef(false);
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || !revealed || !ready || startedRef.current) return;
    startedRef.current = true;
    if (prefersReducedMotion()) { window.setTimeout(() => setShown(true), 0); return; }
    const box = el.getBoundingClientRect();
    const n = Math.max(12, Math.min(44, Math.round((box.width * box.height) / 800)));
    const targets: FxPoint[] = Array.from({ length: n }, () => ({
      x: box.left + Math.random() * box.width,
      y: box.top + Math.random() * box.height,
    }));
    const { first } = fxStream({ targets, travel: 440, spread: 220, hold: 300, size: 1.3 });
    // No cleanup on purpose: the effect is guarded to run once, so cancelling
    // the timer on a strict-mode remount would leave the block hidden forever.
    window.setTimeout(() => setShown(true), first * 0.85);
  }, [revealed, ready]);

  return (
    <div
      ref={ref}
      className={className}
      style={{
        ...style,
        opacity: shown ? 1 : 0,
        filter: shown ? 'none' : 'blur(6px) brightness(1.8)',
        transition: 'opacity 380ms ease-out, filter 420ms ease-out',
      }}
    >
      {children}
    </div>
  );
}
