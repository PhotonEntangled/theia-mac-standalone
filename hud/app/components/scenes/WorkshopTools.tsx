'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { WORKSHOP_TOOLS, type ToolArt, type WorkshopTool } from '../../lib/workshopScene';
import { sfx } from '../../lib/sfx';

/**
 * The workshop tool repository: a dial that rises from the bottom of the
 * screen. The tools ride its rim on a slight curve; the one at the top is the
 * selected one and is larger, the rest shrink away to either side. Spin it
 * with a finger, a mouse drag or the wheel, or tap a tool to bring it round.
 * Tools on hand show a picture; tools the workshop lacks are an empty outline
 * with a name. It sits below the visualizer and never over it.
 *
 * Dragging is handled here with pointer events, not browser scrolling, so it
 * behaves the same on the touch screen as with a mouse.
 */

function Art({ art }: { art: ToolArt }) {
  const p = { fill: 'none', stroke: 'currentColor', strokeWidth: 2.4, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  const warm = '#fbbf24';
  return (
    <svg viewBox="0 0 120 120" width="100%" height="100%" aria-hidden>
      {art === 'iron' && (
        <g {...p}>
          <path d="M14 104l30-30" stroke={warm} />
          <path d="M44 74l8-8 4 4-8 8z" />
          <path d="M52 62l34-34 8 8-34 34z" />
          <path d="M90 32l10-10c4-4 10 2 6 6L96 38" />
          <path d="M60 58l12 12M68 50l12 12" opacity={0.5} />
          <path d="M106 22c6-2 8 4 4 10-6 8-2 16 4 20" opacity={0.6} />
          <path d="M20 86c-4-6 0-10 2-14M30 80c-4-6 0-10 2-14" stroke={warm} opacity={0.7} />
        </g>
      )}
      {art === 'drill' && (
        <g {...p}>
          <path d="M22 28h48l8 6v18l-8 6H46l-4 8H28l2-8h-8z" stroke={warm} />
          <path d="M78 36h12v14H78zM90 40h20M90 46h20" />
          <path d="M106 43h8" strokeWidth={4} />
          <path d="M30 66l-6 26h22l4-26" stroke={warm} />
          <path d="M18 92h34v14H18z" />
          <path d="M26 99h18" opacity={0.6} />
          <path d="M44 58l4 8" /><path d="M30 36h30M30 44h22" opacity={0.5} stroke={warm} />
        </g>
      )}
      {art === 'meter' && (
        <g {...p}>
          <rect x="34" y="8" width="52" height="96" rx="9" stroke={warm} />
          <rect x="42" y="16" width="36" height="22" rx="3" />
          <path d="M48 31h6l3-8 4 8h11" opacity={0.8} />
          <circle cx="60" cy="64" r="15" />
          <path d="M60 64l8-10" strokeWidth={3.4} />
          <path d="M60 45v3M79 64h-3M41 64h3M73 51l-2 2M47 51l2 2" opacity={0.6} />
          <circle cx="46" cy="92" r="3.4" /><circle cx="60" cy="92" r="3.4" /><circle cx="74" cy="92" r="3.4" />
          <path d="M46 95c0 14-22 6-28 18M74 95c0 14 22 6 28 18" opacity={0.6} />
        </g>
      )}
      {art === 'calipers' && (
        <g {...p}>
          <path d="M10 34h100v12H10z" />
          <path d="M10 34V22l12 12M10 46v40l14-22V46" />
          <path d="M52 30h30v20H52z" />
          <path d="M52 50v32l12-18V50" />
          <rect x="58" y="35" width="18" height="10" rx="1.5" opacity={0.8} />
          <path d="M88 37v6M94 37v4M100 37v6M106 37v4M32 37v6M38 37v4M44 37v6" opacity={0.55} />
        </g>
      )}
      {art === 'drivers' && (
        <g {...p}>
          <path d="M22 12h12v34l-3 6h-6l-3-6z" /><path d="M28 52v40l-2 8h4l-2-8" />
          <path d="M54 12h12v34l-3 6h-6l-3-6z" /><path d="M60 52v44M56 96h8" />
          <path d="M86 12h12v34l-3 6h-6l-3-6z" /><path d="M92 52v40l-3 6 3 4 3-4-3-6" />
          <path d="M22 22h12M54 22h12M86 22h12M22 30h12M54 30h12M86 30h12" opacity={0.5} />
        </g>
      )}
      {art === 'glue' && (
        <g {...p}>
          <path d="M20 30h58l10 8v10l-10 6H50l-6 10H30l4-10H20z" />
          <path d="M88 40h14l6 3-6 3H88" />
          <path d="M34 64l-8 34h22l6-34" />
          <path d="M44 56l6 8" />
          <path d="M20 38H8M20 46H8" opacity={0.7} />
          <path d="M110 50c0 5-3 6-3 10s3 5 3 8" opacity={0.6} />
        </g>
      )}
      {art === 'cutters' && (
        <g {...p}>
          <path d="M60 46L46 14c-2-5 6-8 9-3l11 27" />
          <path d="M60 46l14-32c2-5-6-8-9-3L54 38" />
          <circle cx="60" cy="48" r="5" />
          <path d="M56 52L36 104c-2 5 6 8 9 3l17-52" />
          <path d="M64 52l20 52c2 5-6 8-9 3L58 55" />
          <path d="M42 96l6 2M78 96l-6 2" opacity={0.6} />
        </g>
      )}
    </svg>
  );
}

function Picture({ tool }: { tool: WorkshopTool }) {
  // A real photo, when one has been dropped in, replaces the drawing.
  const [photo, setPhoto] = useState(true);
  if (photo) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={`/assets/workshop/tools/${tool.id}.png`}
        alt={tool.name}
        draggable={false}
        onError={() => setPhoto(false)}
        style={{ width: '100%', height: '100%', objectFit: 'contain', filter: 'drop-shadow(0 10px 22px rgba(0,0,0,0.6))' }}
      />
    );
  }
  return (
    <div style={{ width: '100%', height: '100%', color: 'var(--accent-hex)', filter: 'drop-shadow(0 0 12px rgba(var(--accent-rgb),0.65))' }}>
      <Art art={tool.art} />
    </div>
  );
}

const N = WORKSHOP_TOOLS.length;
/** How many tools either side of the selected one are drawn. */
const REACH = 4.6;

interface Geometry { spacing: number; radius: number; item: number }

function measure(): Geometry {
  const w = window.innerWidth;
  const spacing = Math.max(150, Math.min(250, w * 0.135));
  // A big circle, so the part on screen is only a slight curve.
  return { spacing, radius: Math.max(1500, w * 1.25), item: Math.max(104, Math.min(170, w * 0.095)) };
}

export function WorkshopTools({
  acquired,
  onClose,
}: {
  /** Tool id → picture of what was just bought for it. */
  acquired: Record<string, string>;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState(0);
  const [geo, setGeo] = useState<Geometry>(() => measure());
  const itemRefs = useRef<(HTMLDivElement | null)[]>([]);
  const rimRef = useRef<HTMLDivElement>(null);
  const geoRef = useRef(geo);
  /** Where the dial is, in tools: 0 is the first, 2.5 is halfway between the third and fourth. */
  const pos = useRef(0);
  const target = useRef(0);
  const raf = useRef(0);
  const drag = useRef<{ id: number; x: number; pos: number; lastX: number; lastT: number; v: number; moved: boolean } | null>(null);
  const selectedRef = useRef(0);

  /** Puts every tool where the dial's position says it should be. */
  const place = useCallback(() => {
    const { spacing, radius } = geoRef.current;
    const p = pos.current;
    for (let i = 0; i < N; i++) {
      const el = itemRefs.current[i];
      if (!el) continue;
      const d = i - p;
      const far = Math.abs(d);
      if (far > REACH) { el.style.visibility = 'hidden'; continue; }
      const angle = (d * spacing) / radius;
      const x = Math.sin(angle) * radius;
      const y = (1 - Math.cos(angle)) * radius;
      const near = Math.max(0, 1 - far);                 // 1 at the top of the dial, 0 one step away
      const scale = 0.74 + 0.5 * (near * near * (3 - 2 * near));
      el.style.visibility = 'visible';
      el.style.transform = `translate(-50%, 0) translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${angle.toFixed(4)}rad) scale(${scale.toFixed(3)})`;
      el.style.opacity = String(Math.max(0, Math.min(1, REACH - far)) * (0.55 + 0.45 * near));
      el.style.zIndex = String(100 - Math.round(far * 10));
    }
    if (rimRef.current) rimRef.current.style.transform = `rotate(${(-(p * spacing) / radius).toFixed(4)}rad)`;
    const now = Math.max(0, Math.min(N - 1, Math.round(p)));
    if (now !== selectedRef.current) {
      selectedRef.current = now;
      setSelected(now);
      sfx('tick', 0.35, 1.2);
    }
  }, []);

  /** Glides the dial to rest on a tool. */
  const settle = useCallback((to: number) => {
    target.current = Math.max(0, Math.min(N - 1, Math.round(to)));
    cancelAnimationFrame(raf.current);
    const step = () => {
      const gap = target.current - pos.current;
      if (Math.abs(gap) < 0.002) { pos.current = target.current; place(); return; }
      pos.current += gap * 0.16;
      place();
      raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
  }, [place]);

  useEffect(() => {
    sfx('hologram', 0.7);
    place();
    const onResize = () => { const g = measure(); geoRef.current = g; setGeo(g); place(); };
    window.addEventListener('resize', onResize);
    return () => { window.removeEventListener('resize', onResize); cancelAnimationFrame(raf.current); };
  }, [place]);

  // When something is bought for an empty place, the dial turns to show it.
  const lastAcquired = Object.keys(acquired).at(-1);
  useEffect(() => {
    if (!lastAcquired) return;
    const index = WORKSHOP_TOOLS.findIndex((t) => t.id === lastAcquired);
    if (index >= 0) settle(index);
  }, [lastAcquired, settle]);

  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as Element).closest('button')) return;
    e.stopPropagation();
    cancelAnimationFrame(raf.current);
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, x: e.clientX, pos: pos.current, lastX: e.clientX, lastT: e.timeStamp, v: 0, moved: false };
  };
  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x;
    if (Math.abs(dx) > 6) d.moved = true;
    let next = d.pos - dx / geoRef.current.spacing;
    // Past either end it still moves, but stiffly.
    if (next < 0) next *= 0.35;
    if (next > N - 1) next = N - 1 + (next - (N - 1)) * 0.35;
    pos.current = next;
    const dt = e.timeStamp - d.lastT;
    if (dt > 0) d.v = 0.7 * ((e.clientX - d.lastX) / dt) + 0.3 * d.v;   // px per ms
    d.lastX = e.clientX;
    d.lastT = e.timeStamp;
    place();
  };
  const onUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    if (!d.moved) {
      // A tap: bring the tapped tool to the top.
      const hit = (document.elementFromPoint(e.clientX, e.clientY) as Element | null)?.closest('[data-index]');
      if (hit) settle(Number(hit.getAttribute('data-index')));
      else settle(pos.current);
      return;
    }
    // A flick carries on for a moment before it comes to rest.
    const stale = e.timeStamp - d.lastT > 80;
    const carry = stale ? 0 : (-d.v * 220) / geoRef.current.spacing;
    settle(pos.current + Math.max(-4, Math.min(4, carry)));
  };

  // Wheel and trackpad turn it too.
  const wheelAcc = useRef(0);
  const onWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    wheelAcc.current += Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    if (Math.abs(wheelAcc.current) < 40) return;
    const steps = Math.sign(wheelAcc.current);
    wheelAcc.current = 0;
    settle(target.current + steps);
  };

  const owned = WORKSHOP_TOOLS.filter((t) => t.owned).length + Object.keys(acquired).length;
  const missing = N - owned;
  const current = WORKSHOP_TOOLS[selected];
  const currentGot = !!acquired[current.id];
  const currentHave = current.owned || currentGot;
  const { radius, item } = geo;
  /** Where the dashed ring passes under the selected tool, from the top of the panel. */
  const rimTop = 70 + item * 1.3 + 30;
  const height = rimTop + 72;

  return (
    <motion.div
      className="hud-font fixed inset-x-0 bottom-0 z-[66] overflow-hidden"
      initial={{ y: '100%' }}
      animate={{ y: 0 }}
      exit={{ y: '100%' }}
      transition={{ type: 'spring', stiffness: 150, damping: 22 }}
      style={{ height, touchAction: 'none', cursor: 'grab', userSelect: 'none' }}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onWheel={onWheel}
    >
      {/* The dial itself: only its top edge is on screen */}
      <div
        className="pointer-events-none absolute"
        style={{
          left: '50%', top: 34, width: radius * 2 + 260, height: radius * 2 + 260, marginLeft: -(radius + 130),
          borderRadius: '50%',
          background: 'radial-gradient(circle, rgba(2,8,14,0.97) 0, rgba(2,8,14,0.97) calc(100% - 140px), rgba(3,14,22,0.9) 100%)',
          boxShadow: 'inset 0 0 0 1.5px rgba(var(--accent-rgb),0.55), 0 0 60px -6px rgba(var(--accent-rgb),0.55), inset 0 30px 70px -30px rgba(var(--accent-rgb),0.35)',
        }}
      />
      {/* A dashed ring that turns with it, so the spin can be seen */}
      <div
        ref={rimRef}
        className="pointer-events-none absolute"
        style={{
          left: '50%', top: rimTop, width: radius * 2, height: radius * 2, marginLeft: -radius,
          borderRadius: '50%', border: '2px dashed rgba(var(--accent-rgb),0.4)', transformOrigin: '50% 50%',
        }}
      />
      {/* Marker for the selected place */}
      <div className="pointer-events-none absolute" style={{ left: '50%', top: 34, transform: 'translate(-50%, -50%)', width: 0, height: 0, borderLeft: '9px solid transparent', borderRight: '9px solid transparent', borderTop: '13px solid var(--accent-hex)', filter: 'drop-shadow(0 0 8px var(--accent-hex))' }} />

      <div className="pointer-events-none absolute" style={{ left: '4vw', top: 62 }}>
        <div style={{ fontSize: 'clamp(9px, 0.8vw, 12px)', letterSpacing: '0.42em', color: 'var(--accent-hex)' }}>WORKSHOP</div>
        <div style={{ fontSize: 'clamp(16px, 1.7vw, 30px)', letterSpacing: '0.14em', color: 'var(--hud-ink)', lineHeight: 1.1 }}>TOOL REPOSITORY</div>
      </div>
      <div className="absolute flex items-center gap-4 hud-num" style={{ right: '4vw', top: 66, fontSize: 'clamp(10px, 0.9vw, 14px)', letterSpacing: '0.24em' }}>
        <span style={{ color: 'var(--hud-mint)' }}>{owned} ON HAND</span>
        <span style={{ color: missing ? 'var(--hud-amber)' : 'var(--hud-ink-dim)' }}>{missing} MISSING</span>
        <button className="jv-btn sm" onClick={() => { sfx('app_close'); onClose(); }}>Close</button>
      </div>

      {/* Tools on the rim. Each is positioned by place(), every frame it moves. */}
      {WORKSHOP_TOOLS.map((tool, i) => {
        const got = acquired[tool.id];
        const have = tool.owned || !!got;
        return (
          <div
            key={tool.id}
            ref={(el) => { itemRefs.current[i] = el; }}
            data-index={i}
            className="absolute"
            style={{ left: '50%', top: 70, width: item, transformOrigin: '50% 60%', willChange: 'transform, opacity', visibility: 'hidden' }}
          >
            <div className="relative" style={{ width: item, height: item }}>
              {tool.owned && <Picture tool={tool} />}
              {!tool.owned && got && (
                <motion.img
                  src={got}
                  alt={tool.name}
                  draggable={false}
                  initial={{ opacity: 0, scale: 0.4, rotate: -12 }}
                  animate={{ opacity: 1, scale: 1, rotate: 0 }}
                  transition={{ type: 'spring', stiffness: 260, damping: 16 }}
                  style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: 14, boxShadow: '0 0 30px -6px var(--hud-mint)' }}
                />
              )}
              {!have && (
                <div className="ws-empty absolute inset-0 flex items-center justify-center" style={{ borderRadius: 14, color: 'var(--hud-ink-faint)', fontSize: item * 0.34, fontWeight: 200 }}>
                  ?
                </div>
              )}
            </div>
            <div
              className="truncate text-center"
              style={{ marginTop: 8, fontSize: 'clamp(11px, 0.95vw, 15px)', color: have ? 'var(--hud-ink)' : 'var(--hud-amber)' }}
            >
              {tool.name}
            </div>
          </div>
        );
      })}

      {/* What the selected tool is */}
      <div className="pointer-events-none absolute inset-x-0 text-center" style={{ top: rimTop + 14 }}>
        <motion.div key={current.id + String(currentGot)} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2 }}>
          <div style={{ fontSize: 'clamp(11px, 0.95vw, 15px)', letterSpacing: '0.12em', color: 'var(--hud-ink-dim)' }}>{current.detail}</div>
          <div className="hud-num" style={{ marginTop: 4, fontSize: 'clamp(10px, 0.85vw, 13px)', letterSpacing: '0.3em', color: currentHave ? 'var(--hud-mint)' : 'var(--hud-amber)' }}>
            {current.owned ? 'ON HAND' : currentGot ? 'ON ORDER' : 'NOT IN WORKSHOP'}
          </div>
        </motion.div>
      </div>

      <style>{`
        .ws-empty {
          border: 1.5px dashed rgba(255, 181, 71, 0.5);
          background: repeating-linear-gradient(135deg, rgba(255,181,71,0.06) 0 10px, rgba(255,181,71,0) 10px 20px);
          animation: ws-pulse 2.4s ease-in-out infinite;
        }
        @keyframes ws-pulse { 0%, 100% { border-color: rgba(255,181,71,0.28); } 50% { border-color: rgba(255,181,71,0.75); } }
      `}</style>
    </motion.div>
  );
}
