'use client';

/**
 * HUD widget kit — the building blocks generated widgets are made of, and
 * that hand-written widgets can use to match. Everything is SVG/CSS, follows
 * the theme accent, and animates once on arrival or when its value changes.
 */

import { motion, useReducedMotion } from 'framer-motion';
import { useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { FxAssemble, HudRevealContext, TracedPath } from '../fx/reveal';

/** Accent first, amber as the one secondary, then dimmer accent tints — no stray hues. */
export const SERIES_COLORS = [
  'rgb(var(--accent-rgb))',
  'var(--hud-amber)',
  'rgba(var(--accent-rgb),0.5)',
  'rgba(255,181,71,0.5)',
  'rgba(var(--accent-rgb),0.28)',
];

export function seriesColor(i: number, override?: string): string {
  return override || SERIES_COLORS[i % SERIES_COLORS.length];
}

export function formatNumber(v: number | string | undefined | null, digits = 1): string {
  if (v === undefined || v === null || v === '') return '—';
  if (typeof v === 'string') return v;
  if (!Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  if (a >= 1e9) return `${(v / 1e9).toFixed(digits)}B`;
  if (a >= 1e6) return `${(v / 1e6).toFixed(digits)}M`;
  if (a >= 1e4) return `${(v / 1e3).toFixed(digits)}K`;
  if (Number.isInteger(v)) return v.toLocaleString();
  return v.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

/** Short axis tick: 3 significant figures, compact suffixes. */
export function formatAxis(v: number): string {
  if (!Number.isFinite(v)) return '';
  const a = Math.abs(v);
  if (a >= 1e9) return `${+(v / 1e9).toPrecision(3)}B`;
  if (a >= 1e6) return `${+(v / 1e6).toPrecision(3)}M`;
  if (a >= 1e3) return `${+(v / 1e3).toPrecision(3)}K`;
  if (a === 0) return '0';
  return String(+v.toPrecision(3));
}

// ── Readouts ───────────────────────────────────────────────────────────────

export function Stat({
  label, value, unit, delta, trend, caption, size = 'md',
}: {
  label?: string;
  value: number | string;
  unit?: string;
  delta?: string;
  trend?: 'up' | 'down' | 'flat';
  caption?: string;
  size?: 'sm' | 'md' | 'lg';
}) {
  const t = trend ?? (delta?.trim().startsWith('-') ? 'down' : delta ? 'up' : undefined);
  const deltaColor = t === 'down' ? 'var(--hud-red)' : t === 'up' ? 'var(--hud-mint)' : 'var(--hud-ink-dim)';
  const valueSize = size === 'lg' ? 'text-[40px]' : size === 'sm' ? 'text-[20px]' : 'text-[28px]';
  return (
    <div className="min-w-0">
      {label && <div className="hud-label truncate">{label}</div>}
      <div className="flex items-baseline gap-1.5">
        <motion.span
          key={String(value)}
          initial={{ opacity: 0.2, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3 }}
          className={`hud-num ${valueSize} font-medium leading-none`}
          style={{ color: 'var(--hud-ink)', textShadow: '0 0 18px rgba(var(--accent-rgb),0.35)' }}
        >
          {typeof value === 'number' ? formatNumber(value) : value}
        </motion.span>
        {unit && <span className="hud-num text-[12px]" style={{ color: 'var(--hud-ink-dim)' }}>{unit}</span>}
      </div>
      {(delta || caption) && (
        <div className="mt-1 flex items-center gap-2 text-[11.5px]">
          {delta && (
            <span className="hud-num inline-flex items-center gap-0.5" style={{ color: deltaColor }}>
              {t === 'up' && '▲'}{t === 'down' && '▼'} {delta.replace(/^[+-]/, (m) => (t ? '' : m))}
            </span>
          )}
          {caption && <span style={{ color: 'var(--hud-ink-faint)' }}>{caption}</span>}
        </div>
      )}
    </div>
  );
}

/** Radial gauge with tick ring. */
export function Gauge({
  value, max = 100, min = 0, label, unit, color, size = 120,
}: { value: number; max?: number; min?: number; label?: string; unit?: string; color?: string; size?: number }) {
  const reduce = useReducedMotion();
  const revealed = useContext(HudRevealContext);
  const pct = Math.max(0, Math.min(1, (value - min) / (max - min || 1)));
  const r = size / 2 - 10;
  const c = size / 2;
  const sweep = 270;
  const arc = (2 * Math.PI * r * sweep) / 360;
  const start = 135;
  const ticks = Array.from({ length: 28 }, (_, i) => start + (sweep * i) / 27);
  return (
    <div className="flex flex-col items-center">
      <FxAssemble className="relative" style={{ width: size, height: size }}>
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
          {ticks.map((deg, i) => {
            const rad = (deg * Math.PI) / 180;
            const on = i / 27 <= pct;
            return (
              <line
                key={i}
                x1={c + Math.cos(rad) * (r + 6)} y1={c + Math.sin(rad) * (r + 6)}
                x2={c + Math.cos(rad) * (r + (i % 9 === 0 ? 10 : 8))} y2={c + Math.sin(rad) * (r + (i % 9 === 0 ? 10 : 8))}
                stroke={on ? (color ?? 'rgb(var(--accent-rgb))') : 'rgba(255,255,255,0.14)'}
                strokeWidth={1}
              />
            );
          })}
          <circle
            cx={c} cy={c} r={r} fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth={4}
            strokeDasharray={`${arc} 9999`} transform={`rotate(${start} ${c} ${c})`}
          />
          <motion.circle
            cx={c} cy={c} r={r} fill="none" stroke={color ?? 'rgb(var(--accent-rgb))'} strokeWidth={4}
            strokeLinecap="butt" transform={`rotate(${start} ${c} ${c})`}
            initial={{ strokeDasharray: `0 9999` }}
            animate={{ strokeDasharray: revealed ? `${arc * pct} 9999` : '0 9999' }}
            transition={{ duration: reduce ? 0 : 0.8, delay: reduce ? 0 : 0.4, ease: [0.2, 0.8, 0.2, 1] }}
            style={{ filter: 'drop-shadow(0 0 6px rgba(var(--accent-rgb),0.6))' }}
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="hud-num text-[22px] font-medium leading-none" style={{ color: 'var(--hud-ink)' }}>{formatNumber(value)}</span>
          {unit && <span className="hud-num mt-0.5 text-[10.5px]" style={{ color: 'var(--hud-ink-dim)' }}>{unit}</span>}
        </div>
      </FxAssemble>
      {label && <div className="hud-label -mt-1 text-center">{label}</div>}
    </div>
  );
}

export function Progress({ value, max = 100, label, color, showValue = true }: {
  value: number; max?: number; label?: string; color?: string; showValue?: boolean;
}) {
  const pct = Math.max(0, Math.min(100, (value / (max || 1)) * 100));
  return (
    <div>
      {(label || showValue) && (
        <div className="mb-1 flex items-baseline justify-between gap-2">
          {label && <span className="hud-label truncate">{label}</span>}
          {showValue && <span className="hud-num text-[12px]" style={{ color: 'var(--hud-ink)' }}>{Math.round(pct)}%</span>}
        </div>
      )}
      <div className="relative h-[5px] overflow-hidden" style={{ background: 'rgba(255,255,255,0.08)' }}>
        <motion.div
          className="absolute inset-y-0 left-0"
          style={{ background: color ?? 'rgb(var(--accent-rgb))', boxShadow: '0 0 10px rgba(var(--accent-rgb),0.6)' }}
          initial={{ width: 0 }}
          animate={{ width: `${pct}%` }}
          transition={{ duration: 0.7, ease: [0.2, 0.8, 0.2, 1] }}
        />
        {/* segment gaps */}
        <div className="absolute inset-0" style={{ background: 'repeating-linear-gradient(90deg, transparent 0 9px, rgba(0,0,0,0.55) 9px 10px)' }} />
      </div>
    </div>
  );
}

// ── Charts ─────────────────────────────────────────────────────────────────

export interface Series { name?: string; values: number[]; color?: string }

function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return { ref, ...size };
}

function niceRange(values: number[], zeroBase: boolean) {
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  if (zeroBase) lo = Math.min(0, lo);
  if (lo === hi) { lo -= 1; hi += 1; }
  const pad = (hi - lo) * 0.08;
  return { lo: zeroBase && lo >= 0 ? lo : lo - pad, hi: hi + pad };
}

/** Line or area chart, multi-series, with hover readout. */
export function LineChart({
  series, labels, height = 150, area = false, unit, zeroBase = false,
}: { series: Series[]; labels?: string[]; height?: number; area?: boolean; unit?: string; zeroBase?: boolean }) {
  const reduce = useReducedMotion();
  // Area fills wait for their line: the core draws the line first.
  const [drawn, setDrawn] = useState(0);
  const gid = useId().replace(/:/g, '');
  const { ref, w } = useSize<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const clean = series.filter((s) => Array.isArray(s.values) && s.values.length > 0);
  const n = Math.max(0, ...clean.map((s) => s.values.length));
  const all = clean.flatMap((s) => s.values.filter((v) => Number.isFinite(v)));
  const padL = 34, padR = 8, padT = 10, padB = labels?.length ? 20 : 8;
  const innerW = Math.max(10, w - padL - padR);
  const innerH = height - padT - padB;
  const { lo, hi } = all.length ? niceRange(all, zeroBase) : { lo: 0, hi: 1 };
  const px = (i: number) => padL + (n <= 1 ? innerW / 2 : (i / (n - 1)) * innerW);
  const py = (v: number) => padT + innerH - ((v - lo) / (hi - lo)) * innerH;
  const grid = [0, 0.5, 1].map((t) => lo + (hi - lo) * t);

  const path = (vals: number[]) =>
    vals.map((v, i) => `${i ? 'L' : 'M'}${px(i).toFixed(1)},${py(v).toFixed(1)}`).join(' ');

  return (
    <div ref={ref} className="relative w-full" style={{ height }}>
      {w > 0 && (
        <svg
          width={w} height={height} className="block overflow-visible"
          onPointerMove={(e) => {
            const rect = (e.currentTarget as SVGElement).getBoundingClientRect();
            const rel = (e.clientX - rect.left - padL) / innerW;
            setHover(n > 0 ? Math.max(0, Math.min(n - 1, Math.round(rel * (n - 1)))) : null);
          }}
          onPointerLeave={() => setHover(null)}
        >
          <defs>
            {clean.map((s, si) => (
              <linearGradient key={si} id={`${gid}-a${si}`} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor={seriesColor(si, s.color)} stopOpacity={0.32} />
                <stop offset="100%" stopColor={seriesColor(si, s.color)} stopOpacity={0} />
              </linearGradient>
            ))}
          </defs>
          {grid.map((g, i) => (
            <g key={i}>
              <line x1={padL} x2={w - padR} y1={py(g)} y2={py(g)} stroke="rgba(255,255,255,0.07)" strokeDasharray="2 4" />
              <text x={padL - 6} y={py(g) + 3} textAnchor="end" className="hud-num" fontSize={9.5} fill="var(--hud-ink-faint)">
                {formatAxis(g)}
              </text>
            </g>
          ))}
          {labels && labels.length > 0 && [0, Math.floor((labels.length - 1) / 2), labels.length - 1]
            .filter((v, i, a) => a.indexOf(v) === i)
            .map((i) => (
              <text key={i} x={px(i)} y={height - 5} textAnchor={i === 0 ? 'start' : i === labels.length - 1 ? 'end' : 'middle'} fontSize={9.5} className="hud-num" fill="var(--hud-ink-faint)">
                {labels[i]}
              </text>
            ))}
          {clean.map((s, si) => (
            <g key={si}>
              {area && (
                <motion.path
                  d={`${path(s.values)} L${px(s.values.length - 1)},${padT + innerH} L${px(0)},${padT + innerH} Z`}
                  fill={`url(#${gid}-a${si})`}
                  initial={{ opacity: 0 }} animate={{ opacity: drawn > si ? 1 : 0 }} transition={{ duration: reduce ? 0 : 0.5 }}
                />
              )}
              {/* Particles from the core land along the line and the stroke appears behind them. */}
              <TracedPath
                d={path(s.values)} fill="none" stroke={seriesColor(si, s.color)} strokeWidth={1.75} strokeLinejoin="round"
                order={si}
                onDrawn={() => setDrawn((n) => Math.max(n, si + 1))}
                style={{ filter: `drop-shadow(0 0 4px ${seriesColor(si, s.color)})` }}
              />
            </g>
          ))}
          {hover !== null && (
            <g>
              <line x1={px(hover)} x2={px(hover)} y1={padT} y2={padT + innerH} stroke="rgba(var(--accent-rgb),0.45)" />
              {clean.map((s, si) => Number.isFinite(s.values[hover]) && (
                <rect
                  key={si} x={px(hover) - 3.5} y={py(s.values[hover]) - 3.5} width={7} height={7}
                  transform={`rotate(45 ${px(hover)} ${py(s.values[hover])})`}
                  fill="#001018" stroke={seriesColor(si, s.color)} strokeWidth={1.5}
                />
              ))}
            </g>
          )}
        </svg>
      )}
      {hover !== null && (
        <div
          className="pointer-events-none absolute top-0 z-10 px-2 py-1 text-[11px]"
          style={{
            left: Math.min(Math.max(px(hover) + 8, 0), Math.max(0, w - 130)),
            background: 'rgba(0,12,18,0.92)', border: '1px solid rgba(var(--accent-rgb),0.35)',
          }}
        >
          {labels?.[hover] && <div className="hud-num" style={{ color: 'var(--hud-ink-dim)' }}>{labels[hover]}</div>}
          {clean.map((s, si) => (
            <div key={si} className="hud-num flex items-center gap-1.5 whitespace-nowrap" style={{ color: 'var(--hud-ink)' }}>
              <span className="inline-block h-1.5 w-1.5" style={{ background: seriesColor(si, s.color) }} />
              {s.name ? `${s.name} ` : ''}{formatNumber(s.values[hover])}{unit ? ` ${unit}` : ''}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function Sparkline({ values, color, height = 32 }: { values: number[]; color?: string; height?: number }) {
  return <LineChart series={[{ values, color }]} height={height} area />;
}

/** Vertical bars; multiple series render grouped. */
export function BarChart({
  series, labels, height = 150, unit, horizontal = false,
}: { series: Series[]; labels?: string[]; height?: number; unit?: string; horizontal?: boolean }) {
  const reduce = useReducedMotion();
  // Bars grow once the panel is open, as the particles that build them land.
  const revealed = useContext(HudRevealContext);
  const grow = reduce ? 0 : 0.4;
  const clean = series.filter((s) => Array.isArray(s.values) && s.values.length > 0);
  const n = Math.max(0, ...clean.map((s) => s.values.length));
  const max = Math.max(1e-9, ...clean.flatMap((s) => s.values.map((v) => Math.abs(v))));

  if (horizontal) {
    return (
      <FxAssemble className="space-y-2">
        {Array.from({ length: n }, (_, i) => (
          <div key={i}>
            <div className="mb-0.5 flex justify-between text-[11.5px]">
              <span className="truncate" style={{ color: 'var(--hud-ink-dim)' }}>{labels?.[i] ?? `#${i + 1}`}</span>
              <span className="hud-num" style={{ color: 'var(--hud-ink)' }}>{formatNumber(clean[0]?.values[i])}{unit ? ` ${unit}` : ''}</span>
            </div>
            {clean.map((s, si) => (
              <div key={si} className="h-[6px]" style={{ background: 'rgba(255,255,255,0.06)', marginTop: si ? 2 : 0 }}>
                <motion.div
                  className="h-full"
                  style={{ background: seriesColor(si, s.color) }}
                  initial={{ width: 0 }} animate={{ width: revealed ? `${(Math.abs(s.values[i] ?? 0) / max) * 100}%` : 0 }}
                  transition={{ duration: reduce ? 0 : 0.5, delay: grow + (reduce ? 0 : i * 0.04) }}
                />
              </div>
            ))}
          </div>
        ))}
      </FxAssemble>
    );
  }

  return (
    <FxAssemble className="flex w-full flex-col" style={{ height }}>
      <div className="flex min-h-0 flex-1 items-end gap-[6%]">
        {Array.from({ length: n }, (_, i) => (
          <div key={i} className="group relative flex h-full flex-1 items-end gap-[3px]">
            {clean.map((s, si) => {
              const v = s.values[i] ?? 0;
              return (
                <motion.div
                  key={si}
                  className="relative flex-1"
                  style={{
                    background: `linear-gradient(180deg, ${seriesColor(si, s.color)}, transparent 140%)`,
                    boxShadow: `0 0 10px -2px ${seriesColor(si, s.color)}`,
                  }}
                  initial={{ height: 0 }} animate={{ height: revealed ? `${(Math.abs(v) / max) * 100}%` : 0 }}
                  transition={{ duration: reduce ? 0 : 0.5, ease: [0.2, 0.8, 0.2, 1], delay: grow + (reduce ? 0 : i * 0.04) }}
                  title={`${labels?.[i] ?? ''} ${s.name ?? ''} ${formatNumber(v)}${unit ? ` ${unit}` : ''}`.trim()}
                />
              );
            })}
            <span className="hud-num pointer-events-none absolute -top-4 left-1/2 -translate-x-1/2 whitespace-nowrap text-[10px] opacity-0 transition-opacity group-hover:opacity-100" style={{ color: 'var(--hud-ink)' }}>
              {formatNumber(clean[0]?.values[i])}
            </span>
          </div>
        ))}
      </div>
      {labels && (
        <div className="mt-1.5 flex gap-[6%]">
          {Array.from({ length: n }, (_, i) => (
            <span key={i} className="hud-num flex-1 truncate text-center text-[9.5px]" style={{ color: 'var(--hud-ink-faint)' }}>
              {labels[i]}
            </span>
          ))}
        </div>
      )}
    </FxAssemble>
  );
}

/** Donut with segmented arcs and a legend. */
export function Donut({
  values, labels, size = 120, unit, centerLabel,
}: { values: number[]; labels?: string[]; size?: number; unit?: string; centerLabel?: string }) {
  const reduce = useReducedMotion();
  const revealed = useContext(HudRevealContext);
  const total = values.reduce((a, b) => a + Math.max(0, b), 0) || 1;
  const r = size / 2 - 8;
  const circ = 2 * Math.PI * r;
  const gap = values.length > 1 ? 3 : 0;
  const arcs = values.map((v, i) => {
    const start = values.slice(0, i).reduce((sum, x) => sum + (Math.max(0, x) / total) * circ, 0);
    const len = (Math.max(0, v) / total) * circ;
    return { i, len: Math.max(0, len - gap), offset: start };
  });
  return (
    <div className="flex items-center gap-4">
      <FxAssemble className="relative shrink-0" style={{ width: size, height: size }}>
        <svg width={size} height={size} style={{ transform: 'rotate(-90deg)' }}>
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth={10} />
          {arcs.map((a) => (
            <motion.circle
              key={a.i} cx={size / 2} cy={size / 2} r={r} fill="none" stroke={seriesColor(a.i)} strokeWidth={10}
              strokeDashoffset={-a.offset}
              initial={{ strokeDasharray: `0 ${circ}` }}
              animate={{ strokeDasharray: revealed ? `${a.len} ${circ}` : `0 ${circ}` }}
              transition={{ duration: reduce ? 0 : 0.7, delay: reduce ? 0 : 0.4 + a.i * 0.08, ease: [0.2, 0.8, 0.2, 1] }}
            />
          ))}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="hud-num text-[18px] leading-none" style={{ color: 'var(--hud-ink)' }}>{formatNumber(total)}</span>
          {(centerLabel || unit) && <span className="hud-label mt-1">{centerLabel ?? unit}</span>}
        </div>
      </FxAssemble>
      {labels && (
        <ul className="min-w-0 space-y-1.5">
          {values.map((v, i) => (
            <li key={i} className="flex items-center gap-2 text-[12px]">
              <span className="h-2 w-2 shrink-0" style={{ background: seriesColor(i), transform: 'rotate(45deg)' }} />
              <span className="truncate" style={{ color: 'var(--hud-ink-dim)' }}>{labels[i]}</span>
              <span className="hud-num ml-auto pl-2" style={{ color: 'var(--hud-ink)' }}>{Math.round((v / total) * 100)}%</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ── Controls ───────────────────────────────────────────────────────────────

export function HudButton({
  children, onClick, variant = 'default', disabled, busy,
}: {
  children: React.ReactNode;
  onClick?: () => void;
  variant?: 'default' | 'primary' | 'danger';
  disabled?: boolean;
  busy?: boolean;
}) {
  return (
    <button type="button" className={`hud-btn ${variant === 'default' ? '' : variant}`} onClick={onClick} disabled={disabled || busy}>
      {busy && <span className="h-3 w-3 animate-spin rounded-full border border-current border-t-transparent" />}
      {children}
    </button>
  );
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="flex w-full items-center justify-between gap-3 py-1 text-left"
    >
      {label && <span className="text-[13px]" style={{ color: 'var(--hud-ink)' }}>{label}</span>}
      <span
        className="relative h-[18px] w-[38px] shrink-0 transition-colors"
        style={{
          background: checked ? 'rgba(var(--accent-rgb),0.25)' : 'rgba(255,255,255,0.06)',
          border: `1px solid ${checked ? 'rgb(var(--accent-rgb))' : 'rgba(255,255,255,0.18)'}`,
          clipPath: 'polygon(0 0, calc(100% - 5px) 0, 100% 5px, 100% 100%, 5px 100%, 0 calc(100% - 5px))',
        }}
      >
        <motion.span
          className="absolute top-[2px] h-[12px] w-[14px]"
          animate={{ left: checked ? 20 : 2 }}
          transition={{ type: 'spring', stiffness: 500, damping: 32 }}
          style={{
            background: checked ? 'rgb(var(--accent-rgb))' : 'rgba(255,255,255,0.45)',
            boxShadow: checked ? '0 0 10px rgba(var(--accent-rgb),0.8)' : 'none',
          }}
        />
      </span>
    </button>
  );
}

export function Slider({
  value, min = 0, max = 100, step = 1, label, unit, onChange, onCommit,
}: {
  value: number; min?: number; max?: number; step?: number; label?: string; unit?: string;
  onChange?: (v: number) => void; onCommit?: (v: number) => void;
}) {
  const [v, setV] = useState(value);
  const [synced, setSynced] = useState(value);
  if (value !== synced) {
    setSynced(value);
    setV(value);
  }
  const fill = ((v - min) / (max - min || 1)) * 100;
  return (
    <label className="block">
      <div className="mb-0.5 flex items-baseline justify-between">
        {label && <span className="text-[13px]" style={{ color: 'var(--hud-ink)' }}>{label}</span>}
        <span className="hud-num text-[12px]" style={{ color: 'rgb(var(--accent-rgb))' }}>{formatNumber(v)}{unit ? ` ${unit}` : ''}</span>
      </div>
      <input
        type="range" className="hud-range" min={min} max={max} step={step} value={v}
        style={{ ['--fill' as string]: `${fill}%` }}
        onChange={(e) => { const n = Number(e.target.value); setV(n); onChange?.(n); }}
        onPointerUp={() => onCommit?.(v)}
        onKeyUp={() => onCommit?.(v)}
      />
    </label>
  );
}

// ── Collections ────────────────────────────────────────────────────────────

export interface ListItem { title: string; subtitle?: string; meta?: string; accent?: boolean }

export function ListView({ items, onSelect }: { items: ListItem[]; onSelect?: (item: ListItem, i: number) => void }) {
  return (
    <ul className="-mx-1">
      {items.map((it, i) => {
        const Tag = onSelect ? 'button' : 'div';
        return (
          <motion.li
            key={`${it.title}-${i}`}
            initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.25, delay: Math.min(i, 8) * 0.03 }}
          >
            <Tag
              {...(onSelect ? { type: 'button' as const, onClick: () => onSelect(it, i) } : {})}
              className={`flex w-full items-center gap-3 px-1 py-2 text-left ${onSelect ? 'transition-colors hover:bg-[rgba(var(--accent-rgb),0.08)]' : ''}`}
              style={{ borderBottom: i < items.length - 1 ? '1px solid rgba(255,255,255,0.05)' : undefined }}
            >
              <span className="h-[14px] w-[2px] shrink-0" style={{ background: it.accent ? 'var(--hud-amber)' : 'rgba(var(--accent-rgb),0.6)' }} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px]" style={{ color: 'var(--hud-ink)' }}>{it.title}</span>
                {it.subtitle && <span className="block truncate text-[11.5px]" style={{ color: 'var(--hud-ink-dim)' }}>{it.subtitle}</span>}
              </span>
              {it.meta && <span className="hud-num shrink-0 text-[11.5px]" style={{ color: 'var(--hud-ink-dim)' }}>{it.meta}</span>}
            </Tag>
          </motion.li>
        );
      })}
    </ul>
  );
}

export function TableView({ columns, rows }: { columns: string[]; rows: Array<Array<string | number>> }) {
  return (
    <div className="hud-scroll overflow-x-auto">
      <table className="w-full border-collapse text-[12px]">
        <thead>
          <tr>
            {columns.map((c, i) => (
              <th key={i} className="hud-label whitespace-nowrap px-2 py-1.5 font-normal" style={{ textAlign: i === 0 ? 'left' : 'right', borderBottom: '1px solid rgba(var(--accent-rgb),0.25)' }}>
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, ri) => (
            <tr key={ri} className="transition-colors hover:bg-[rgba(var(--accent-rgb),0.06)]">
              {r.map((cell, ci) => (
                <td
                  key={ci}
                  className={`px-2 py-1.5 ${ci === 0 ? '' : 'hud-num'}`}
                  style={{ textAlign: ci === 0 ? 'left' : 'right', color: ci === 0 ? 'var(--hud-ink)' : 'var(--hud-ink-dim)', borderBottom: '1px solid rgba(255,255,255,0.04)' }}
                >
                  {typeof cell === 'number' ? formatNumber(cell) : cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Countdown({ to, label }: { to: string | number; label?: string }) {
  const target = useMemo(() => (typeof to === 'number' ? to : Date.parse(to)), [to]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  if (!Number.isFinite(target)) return <div className="hud-label">Invalid time</div>;
  const left = Math.max(0, target - now);
  const d = Math.floor(left / 86_400_000);
  const h = Math.floor((left % 86_400_000) / 3_600_000);
  const m = Math.floor((left % 3_600_000) / 60_000);
  const s = Math.floor((left % 60_000) / 1000);
  const parts = d > 0 ? [[d, 'd'], [h, 'h'], [m, 'm']] : [[h, 'h'], [m, 'm'], [s, 's']];
  return (
    <div>
      {label && <div className="hud-label mb-1">{label}</div>}
      <div className="flex items-baseline gap-3">
        {parts.map(([v, u]) => (
          <span key={u as string} className="flex items-baseline gap-0.5">
            <span className="hud-num text-[30px] leading-none" style={{ color: left === 0 ? 'var(--hud-amber)' : 'var(--hud-ink)' }}>
              {String(v).padStart(2, '0')}
            </span>
            <span className="hud-num text-[11px]" style={{ color: 'var(--hud-ink-dim)' }}>{u}</span>
          </span>
        ))}
      </div>
    </div>
  );
}
