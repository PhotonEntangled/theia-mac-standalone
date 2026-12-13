'use client';

import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import type { WidgetBlock, WidgetSpec } from '../../../lib/widgets';
import { askJarvis, runWidgetAction } from '../../../lib/widgetActions';
import { sfx } from '../../../lib/sfx';
import {
  BarChart, Countdown, Donut, Gauge, HudButton, LineChart, ListView, Progress, Slider, Stat, TableView, Toggle, seriesColor,
} from '../kit';

interface Ctx { moduleId: string; title?: string }

/** Renders a show_widget spec with the HUD kit. */
export function DynamicWidget({ spec, moduleId, showLabel = false }: { spec?: WidgetSpec; moduleId: string; showLabel?: boolean }) {
  if (!spec?.blocks?.length) {
    return <p className="text-[13px]" style={{ color: 'var(--hud-ink-dim)' }}>Nothing to show yet.</p>;
  }
  const ctx: Ctx = { moduleId, title: spec.title };
  return (
    <div className="space-y-3.5">
      {showLabel && spec.title && spec.blocks[0]?.type !== 'heading' && (
        <div className="hud-font text-[10px] font-semibold uppercase tracking-[0.18em]" style={{ color: 'rgba(var(--accent-rgb),0.8)' }}>
          {spec.title}
        </div>
      )}
      {spec.blocks.map((b, i) => (
        <motion.div
          key={`${b.type}-${i}`}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.28, delay: 0.1 + Math.min(i, 8) * 0.05 }}
        >
          <Block block={b} ctx={ctx} />
        </motion.div>
      ))}
    </div>
  );
}

function Block({ block: b, ctx }: { block: WidgetBlock; ctx: Ctx }) {
  switch (b.type) {
    case 'heading':
      return (
        <div>
          <h3 className="hud-font text-[17px] font-semibold leading-tight" style={{ color: 'var(--hud-ink)' }}>{b.text}</h3>
          {b.subtitle && <p className="mt-0.5 text-[12px]" style={{ color: 'var(--hud-ink-dim)' }}>{b.subtitle}</p>}
        </div>
      );
    case 'text': {
      const color = b.tone === 'dim' ? 'var(--hud-ink-dim)' : b.tone === 'accent' ? 'rgb(var(--accent-rgb))' : b.tone === 'warn' ? 'var(--hud-amber)' : 'var(--hud-ink)';
      return <p className="whitespace-pre-wrap text-[13px] leading-relaxed" style={{ color }}>{b.text}</p>;
    }
    case 'stat':
      return <Stat {...b} />;
    case 'stats':
      return (
        <div className="grid gap-x-4 gap-y-3" style={{ gridTemplateColumns: `repeat(${Math.min(4, Math.max(1, b.items?.length ?? 1))}, minmax(0,1fr))` }}>
          {(b.items ?? []).map((s, i) => <Stat key={i} {...s} size="sm" />)}
        </div>
      );
    case 'chart':
      return <ChartBlock block={b} />;
    case 'gauge':
      return <div className="flex justify-center"><Gauge {...b} /></div>;
    case 'gauges':
      return (
        <div className="flex flex-wrap justify-around gap-2">
          {(b.items ?? []).map((g, i) => <Gauge key={i} {...g} size={104} />)}
        </div>
      );
    case 'progress':
      return <Progress label={b.label} value={Number(b.value) || 0} max={b.max ?? 100} />;
    case 'list':
      return (
        <ListView
          items={b.items ?? []}
          onSelect={(b.items ?? []).some((it) => it.action) ? (it, i) => {
            const act = b.items[i]?.action;
            if (act) { sfx('click', 0.4); void runWidgetAction(act, ctx).catch(() => {}); }
          } : undefined}
        />
      );
    case 'table':
      return <TableView columns={b.columns ?? []} rows={b.rows ?? []} />;
    case 'buttons':
      return <ButtonsBlock items={b.items ?? []} ctx={ctx} />;
    case 'choices':
      return <ChoicesBlock block={b} ctx={ctx} />;
    case 'toggle':
      return <ToggleBlock block={b} ctx={ctx} />;
    case 'slider':
      return (
        <Slider
          label={b.label} value={b.value ?? b.min ?? 0} min={b.min ?? 0} max={b.max ?? 100} step={b.step ?? 1} unit={b.unit}
          onCommit={(v) => { if (b.action) void runWidgetAction(b.action, { ...ctx, value: v }).catch(() => {}); }}
        />
      );
    case 'countdown':
      return <Countdown to={b.to} label={b.label} />;
    case 'image':
      // eslint-disable-next-line @next/next/no-img-element
      return <img src={b.src} alt={b.alt ?? ''} className="max-h-[260px] w-full object-contain" />;
    case 'gallery':
      return <GalleryBlock images={b.images ?? []} />;
    case 'video':
      return <VideoBlock videos={b.videos ?? []} />;
    case 'row':
      return (
        <div className="grid gap-4" style={{ gridTemplateColumns: `repeat(${Math.max(1, b.blocks?.length ?? 1)}, minmax(0,1fr))` }}>
          {(b.blocks ?? []).map((child, i) => <Block key={i} block={child} ctx={ctx} />)}
        </div>
      );
    case 'divider':
      return <div className="h-px" style={{ background: 'linear-gradient(90deg, rgba(var(--accent-rgb),0.4), transparent)' }} />;
    default:
      return null;
  }
}

type GalleryImage = { src: string; caption?: string; link?: string };

/** A set of pictures to flip through: one large, the rest as a strip underneath. */
function GalleryBlock({ images }: { images: GalleryImage[] }) {
  const usable = images.filter((img) => /^https?:\/\//i.test(img?.src ?? ''));
  const [index, setIndex] = useState(0);
  const [broken, setBroken] = useState<Record<string, boolean>>({});
  // The picture grows with the panel, so a deck tile shows a thumbnail-sized
  // view and the same panel opened large shows it properly.
  const frameRef = useRef<HTMLDivElement>(null);
  const [frameH, setFrameH] = useState(220);
  useEffect(() => {
    const el = frameRef.current;
    if (!el) return;
    const fit = () => setFrameH(Math.round(Math.max(150, Math.min(el.clientWidth * 0.62, window.innerHeight * 0.44))));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const shown = usable.filter((img) => !broken[img.src]);
  if (!shown.length) return <div ref={frameRef}><p className="text-[13px]" style={{ color: 'var(--hud-ink-dim)' }}>No pictures were found.</p></div>;
  const at = Math.min(index, shown.length - 1);
  const current = shown[at];
  const step = (by: number) => { sfx('click', 0.3); setIndex((at + by + shown.length) % shown.length); };
  const arrow = 'absolute top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full text-[18px] leading-none opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100';
  const arrowStyle = { background: 'rgba(2,10,18,0.6)', border: '1px solid rgba(var(--accent-rgb),0.4)', color: 'var(--hud-ink)', backdropFilter: 'blur(6px)' } as const;
  return (
    <div
      className="space-y-2 outline-none"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight') { e.stopPropagation(); step(1); }
        if (e.key === 'ArrowLeft') { e.stopPropagation(); step(-1); }
      }}
    >
      <div
        ref={frameRef}
        className="group relative overflow-hidden rounded-lg"
        style={{ height: frameH, background: 'rgba(0,0,0,0.28)', border: '1px solid rgba(var(--accent-rgb),0.16)' }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          key={current.src}
          src={current.src}
          alt={current.caption ?? ''}
          className="h-full w-full object-contain"
          referrerPolicy="no-referrer"
          onError={() => setBroken((prev) => ({ ...prev, [current.src]: true }))}
        />
        {shown.length > 1 && (
          <>
            <button type="button" aria-label="Previous picture" className={`${arrow} left-2`} style={arrowStyle} onClick={() => step(-1)}>‹</button>
            <button type="button" aria-label="Next picture" className={`${arrow} right-2`} style={arrowStyle} onClick={() => step(1)}>›</button>
            <span className="hud-font absolute right-2 top-2 rounded px-1.5 py-0.5 text-[10px] tabular-nums" style={{ background: 'rgba(2,10,18,0.6)', color: 'var(--hud-ink-dim)' }}>
              {at + 1} / {shown.length}
            </span>
          </>
        )}
      </div>
      {(current.caption || current.link) && (
        <p className="text-[12px] leading-snug" style={{ color: 'var(--hud-ink-dim)' }}>
          {current.caption}
          {current.link && /^https?:\/\//i.test(current.link) && (
            <>
              {current.caption ? ' · ' : ''}
              <a href={current.link} target="_blank" rel="noopener noreferrer" style={{ color: 'rgb(var(--accent-rgb))' }}>source</a>
            </>
          )}
        </p>
      )}
      {shown.length > 1 && (
        <div className="flex gap-1.5 overflow-x-auto pb-1">
          {shown.map((img, i) => (
            <button
              key={img.src}
              type="button"
              aria-label={`Picture ${i + 1}`}
              aria-current={i === at}
              onClick={() => { sfx('click', 0.3); setIndex(i); }}
              className="h-12 w-16 shrink-0 overflow-hidden rounded"
              style={{ border: `1px solid ${i === at ? 'rgb(var(--accent-rgb))' : 'rgba(255,255,255,0.1)'}`, opacity: i === at ? 1 : 0.6 }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={img.src} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-full w-full object-cover" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

type VideoItem = { id: string; title: string; channel?: string; duration?: string };

/** Videos to pick from; the chosen one plays in place. Nothing loads from YouTube until one is picked. */
function VideoBlock({ videos }: { videos: VideoItem[] }) {
  const usable = videos.filter((v) => /^[\w-]{6,20}$/.test(v?.id ?? ''));
  const [playing, setPlaying] = useState<string | null>(null);
  if (!usable.length) return <p className="text-[13px]" style={{ color: 'var(--hud-ink-dim)' }}>No videos were found.</p>;
  return (
    <div className="space-y-2.5">
      {playing && (
        <div className="relative w-full overflow-hidden rounded-lg" style={{ aspectRatio: '16 / 9', border: '1px solid rgba(var(--accent-rgb),0.2)' }}>
          <iframe
            key={playing}
            src={`https://www.youtube-nocookie.com/embed/${playing}?autoplay=1&rel=0`}
            title="Video player"
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen
            className="absolute inset-0 h-full w-full"
            style={{ border: 0 }}
          />
        </div>
      )}
      <ul className="space-y-1.5">
        {usable.map((v) => (
          <li key={v.id}>
            <button
              type="button"
              onClick={() => { sfx('click', 0.4); setPlaying(v.id); }}
              className="flex w-full items-center gap-3 rounded-lg p-1.5 text-left transition-colors hover:bg-white/5"
              style={{ border: `1px solid ${playing === v.id ? 'rgba(var(--accent-rgb),0.6)' : 'transparent'}` }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`} alt="" loading="lazy" className="h-14 w-24 shrink-0 rounded object-cover" />
              <span className="min-w-0">
                <span className="line-clamp-2 text-[13px] leading-snug" style={{ color: 'var(--hud-ink)' }}>{v.title}</span>
                <span className="mt-0.5 block truncate text-[11px]" style={{ color: 'var(--hud-ink-dim)' }}>
                  {[v.channel, v.duration].filter(Boolean).join(' · ')}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ChartBlock({ block: b }: { block: Extract<WidgetBlock, { type: 'chart' }> }) {
  const series = b.series?.length ? b.series : b.values ? [{ values: b.values }] : [];
  const numeric = series.map((s) => ({ ...s, values: (s.values ?? []).map(Number).filter((v) => Number.isFinite(v)) }));
  const legend = numeric.length > 1 && numeric.some((s) => s.name);
  const chart = (() => {
    switch (b.kind) {
      case 'bar': return <BarChart series={numeric} labels={b.labels} unit={b.unit} height={b.height ?? 150} />;
      case 'hbar': return <BarChart series={numeric} labels={b.labels} unit={b.unit} horizontal />;
      case 'donut': return <Donut values={numeric[0]?.values ?? []} labels={b.labels} unit={b.unit} />;
      case 'area': return <LineChart series={numeric} labels={b.labels} unit={b.unit} area height={b.height ?? 150} />;
      default: return <LineChart series={numeric} labels={b.labels} unit={b.unit} height={b.height ?? 150} />;
    }
  })();
  return (
    <div>
      {legend && b.kind !== 'donut' && (
        <div className="mb-2 flex flex-wrap gap-3">
          {numeric.map((s, i) => (
            <span key={i} className="flex items-center gap-1.5 text-[11.5px]" style={{ color: 'var(--hud-ink-dim)' }}>
              <span className="h-[2px] w-3" style={{ background: seriesColor(i, s.color) }} />
              {s.name}
            </span>
          ))}
        </div>
      )}
      {chart}
    </div>
  );
}

function ButtonsBlock({ items, ctx }: { items: Extract<WidgetBlock, { type: 'buttons' }>['items']; ctx: Ctx }) {
  const [busy, setBusy] = useState<number | null>(null);
  const [done, setDone] = useState<number | null>(null);
  return (
    <div className="flex flex-wrap gap-2">
      {items.map((it, i) => (
        <HudButton
          key={i}
          variant={it.style ?? 'default'}
          busy={busy === i}
          onClick={async () => {
            sfx('click', 0.4);
            setBusy(i);
            try {
              await runWidgetAction(it.action, ctx);
              setDone(i);
              setTimeout(() => setDone((d) => (d === i ? null : d)), 1200);
            } catch { /* surfaced by notify */ } finally {
              setBusy(null);
            }
          }}
        >
          {done === i ? '✓ ' : ''}{it.label}
        </HudButton>
      ))}
    </div>
  );
}

function ChoicesBlock({ block: b, ctx }: { block: Extract<WidgetBlock, { type: 'choices' }>; ctx: Ctx }) {
  const [picked, setPicked] = useState<string[]>([]);
  const [sent, setSent] = useState(false);
  const send = (choice: string[]) => {
    const answer = choice.join(', ');
    const template = b.ask ?? `On the "${ctx.title ?? 'widget'}" panel${b.prompt ? ` ("${b.prompt}")` : ''}, I chose: {value}`;
    askJarvis(template.replace(/\{value\}/g, answer));
    setSent(true);
  };
  return (
    <div>
      {b.prompt && <p className="mb-2 text-[13px]" style={{ color: 'var(--hud-ink)' }}>{b.prompt}</p>}
      <div className="flex flex-wrap gap-2">
        {(b.options ?? []).map((opt) => {
          const on = picked.includes(opt);
          return (
            <button
              key={opt}
              type="button"
              disabled={sent && !b.multi}
              className={`hud-chip ${on ? 'is-picked' : ''}`}
              onClick={() => {
                sfx('select', 0.4);
                if (b.multi) {
                  setPicked((p) => (p.includes(opt) ? p.filter((x) => x !== opt) : [...p, opt]));
                  setSent(false);
                } else {
                  setPicked([opt]);
                  send([opt]);
                }
              }}
            >
              {opt}
            </button>
          );
        })}
      </div>
      {b.multi && (
        <div className="mt-2.5">
          <HudButton variant="primary" disabled={!picked.length || sent} onClick={() => send(picked)}>
            {sent ? 'Sent' : 'Send to Jarvis'}
          </HudButton>
        </div>
      )}
    </div>
  );
}

function ToggleBlock({ block: b, ctx }: { block: Extract<WidgetBlock, { type: 'toggle' }>; ctx: Ctx }) {
  const [on, setOn] = useState(!!b.value);
  return (
    <Toggle
      label={b.label}
      checked={on}
      onChange={async (next) => {
        sfx('click', 0.4);
        setOn(next);
        try {
          await runWidgetAction(next ? b.on : b.off, { ...ctx, value: next });
        } catch {
          setOn(!next);
        }
      }}
    />
  );
}
