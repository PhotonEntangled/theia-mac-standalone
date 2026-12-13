'use client';

/**
 * The Jarvis core leans toward the pointer, wherever it is on the screen —
 * the same effect as the core on the website's What's New page. The rings
 * tilt in 3D (up to 14° up/down, 16° left/right) and the wordmark drifts a
 * little further toward the pointer, so it seems to float in front of them.
 *
 * Writes CSS variables on the element instead of re-rendering:
 *   --tilt-x, --tilt-y   rotation for the whole core
 *   --shift-x, --shift-y parallax offset for the wordmark
 * JarvisAssistant applies them inline on the core and the wordmark.
 */

import { useEffect, type RefObject } from 'react';

const MAX_TILT_X = 14;   // degrees, leaning up/down
const MAX_TILT_Y = 16;   // degrees, turning left/right
const MAX_SHIFT = 10;    // px the wordmark drifts
const EASE = 0.09;       // how quickly it follows (per frame)

/**
 * `reach` is how far, as a share of the window, the pointer has to be from the
 * core for it to lean fully. 0.5 suits the core in the middle of the screen
 * (full lean at the edges). The mini core sits in a corner, where nearly the
 * whole screen is up and to the left of it, so it uses 1: it turns gradually
 * across the screen instead of sitting at full tilt.
 */
export function useCoreTilt(ref: RefObject<HTMLElement | null>, enabled: boolean, reach = 0.5): void {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const reset = () => {
      el.style.setProperty('--tilt-x', '0deg');
      el.style.setProperty('--tilt-y', '0deg');
      el.style.setProperty('--shift-x', '0px');
      el.style.setProperty('--shift-y', '0px');
    };
    if (!enabled || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      reset();
      return;
    }

    let raf = 0;
    let tx = 0, ty = 0, x = 0, y = 0;

    const step = () => {
      raf = 0;
      x += (tx - x) * EASE;
      y += (ty - y) * EASE;
      el.style.setProperty('--tilt-x', `${(-y * MAX_TILT_X).toFixed(2)}deg`);
      el.style.setProperty('--tilt-y', `${(x * MAX_TILT_Y).toFixed(2)}deg`);
      el.style.setProperty('--shift-x', `${(x * MAX_SHIFT).toFixed(1)}px`);
      el.style.setProperty('--shift-y', `${(y * MAX_SHIFT).toFixed(1)}px`);
      if (Math.abs(tx - x) > 0.002 || Math.abs(ty - y) > 0.002) raf = requestAnimationFrame(step);
    };
    const wake = () => { if (!raf) raf = requestAnimationFrame(step); };

    const onMove = (e: PointerEvent) => {
      // Touch screens have no hovering pointer to follow.
      if (e.pointerType === 'touch') return;
      const r = el.getBoundingClientRect();
      // Offset from the core's centre, as a share of `reach` of the window.
      tx = Math.max(-1, Math.min(1, (e.clientX - (r.left + r.width / 2)) / (window.innerWidth * reach)));
      ty = Math.max(-1, Math.min(1, (e.clientY - (r.top + r.height / 2)) / (window.innerHeight * reach)));
      wake();
    };
    // Settle back to face forward when the pointer leaves the window.
    const onLeave = (e: MouseEvent) => {
      if (e.relatedTarget) return;
      tx = 0; ty = 0;
      wake();
    };
    const onBlur = () => { tx = 0; ty = 0; wake(); };

    window.addEventListener('pointermove', onMove, { passive: true });
    document.addEventListener('mouseout', onLeave);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('pointermove', onMove);
      document.removeEventListener('mouseout', onLeave);
      window.removeEventListener('blur', onBlur);
      cancelAnimationFrame(raf);
      reset();
    };
  }, [ref, enabled, reach]);
}
