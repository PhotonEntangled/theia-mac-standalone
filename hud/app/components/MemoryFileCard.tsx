'use client';

/**
 * A file from Jarvis's memory, shown on the home screen.
 *
 * The card is only a view: the file is in memory either way. Closing the card,
 * or dragging it onto the core, takes it off the dashboard and leaves it in
 * memory. While it is held over the core, the core shows it is about to take it.
 */

import { useEffect, useRef, useState } from 'react';
import { motion, useMotionValue } from 'framer-motion';
import {
  fileUrl, formatBytes, KIND_LABEL, overCore, readMemoryFile, signalMemoryHover, type MemoryFile, type MemoryFileKind,
} from '../lib/memoryFiles';

const GLYPH: Record<MemoryFileKind, React.ReactNode> = {
  image: <><rect x="3.5" y="5" width="17" height="14" rx="1.5" /><circle cx="9" cy="10" r="1.6" /><path d="m4 17 5-4.500 4 3.500 3-2.500 4.500 3.500" /></>,
  text: <><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4M9 12h6M9 15.500h6M9 8.500h2" /></>,
  pdf: <><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4M8.500 17v-4h1.300a1.200 1.200 0 0 1 0 2.400H8.500M13 13v4h.800a2 2 0 0 0 0-4z" /></>,
  document: <><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4M9 11h6v6H9zM9 14h6M12 11v6" /></>,
  audio: <><path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4" /></>,
  video: <><rect x="3" y="5.500" width="18" height="13" rx="2" /><path d="M10 9.500v5l4.500-2.500z" /></>,
  model: <><path d="M12 3 4 7.500v9L12 21l8-4.500v-9z" /><path d="M4 7.500 12 12l8-4.500M12 12v9" /></>,
  archive: <><path d="M4 7h16v13H4z" /><path d="M4 7l2-3h12l2 3M12 7v3M12 12v2M12 16v1" /></>,
  other: <><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4" /></>,
};

/**
 * A picture from memory. If this computer cannot draw it (a kind of photo it has
 * nothing to convert), the file's symbol is shown in its place, never a broken image.
 */
export function MemoryPicture({ file, className, glyph = 40, lazy }: { file: MemoryFile; className?: string; glyph?: number; lazy?: boolean }) {
  const [failed, setFailed] = useState<string | null>(null);
  const key = `${file.id}:${file.updatedAt}`;
  if (failed === key) {
    return (
      <div className="grid h-full min-h-[92px] w-full place-items-center" style={{ color: 'rgb(var(--accent-rgb))' }} title="This picture cannot be shown on this computer">
        <KindGlyph kind="image" size={glyph} />
      </div>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={fileUrl(file.id)} alt={file.name} draggable={false} loading={lazy ? 'lazy' : undefined} className={className} onError={() => setFailed(key)} />
  );
}

export function KindGlyph({ kind, size = 26 }: { kind: MemoryFileKind; size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {GLYPH[kind]}
    </svg>
  );
}

interface Props {
  file: MemoryFile;
  index: number;
  /** Take it off the dashboard; it stays in memory. `absorbed` when it was dropped on the core. */
  onStow: (file: MemoryFile, at: { x: number; y: number }, absorbed: boolean) => void;
  onMoved: (file: MemoryFile, pos: { x: number; y: number }) => void;
  onOpen: (file: MemoryFile) => void;
}

const W = 232;

export function MemoryFileCard({ file, index, onStow, onMoved, onOpen }: Props) {
  const start = file.pos ?? { x: 40 + index * 30, y: Math.max(80, (typeof window === 'undefined' ? 700 : window.innerHeight) - 300 - index * 26) };
  const x = useMotionValue(start.x);
  const y = useMotionValue(start.y);
  const [armed, setArmed] = useState(false);
  const armedRef = useRef(false);
  const [preview, setPreview] = useState<string | null>(null);

  useEffect(() => {
    // Anything with words in it shows its first lines: a document, a sheet, code.
    if (file.kind === 'image' || file.kind === 'audio' || file.kind === 'video') return;
    let alive = true;
    readMemoryFile(file.id, { max: 1000, lines: 12 }).then((r) => { if (alive && r.text.trim()) setPreview(r.text); }).catch(() => {});
    return () => { alive = false; };
  }, [file.id, file.kind, file.updatedAt]);

  const arm = (on: boolean) => {
    if (armedRef.current === on) return;
    armedRef.current = on;
    setArmed(on);
    signalMemoryHover(on);
  };

  return (
    <motion.div
      drag
      dragMomentum={false}
      dragElastic={0}
      style={{ x, y, width: W, left: 0, top: 0 }}
      initial={{ opacity: 0, scale: 0.6, filter: 'blur(8px)' }}
      animate={{ opacity: armed ? 0.75 : 1, scale: armed ? 0.72 : 1, filter: 'blur(0px)' }}
      exit={{ opacity: 0, scale: 0.2, transition: { duration: 0.22 } }}
      transition={{ type: 'spring', stiffness: 380, damping: 30 }}
      onDrag={(_, info) => arm(overCore(info.point.x, info.point.y))}
      onDragEnd={(_, info) => {
        const absorbed = armedRef.current;
        arm(false);
        if (absorbed) {
          onStow(file, { x: info.point.x, y: info.point.y }, true);
          return;
        }
        // Kept on screen, so a card can always be reached again.
        const nx = Math.round(Math.max(8, Math.min(x.get(), window.innerWidth - W - 8)));
        const ny = Math.round(Math.max(8, Math.min(y.get(), window.innerHeight - 80)));
        x.set(nx);
        y.set(ny);
        onMoved(file, { x: nx, y: ny });
      }}
      className="jv-no-drag fixed z-[45] cursor-grab select-none active:cursor-grabbing pointer-events-auto"
      data-memory-card={file.id}
    >
      <div
        className="relative overflow-hidden"
        style={{
          background: 'linear-gradient(180deg, rgba(6,14,26,0.92), rgba(4,10,20,0.86))',
          boxShadow: `inset 0 0 0 1px rgba(var(--accent-rgb), ${armed ? 0.95 : 0.4}), 0 0 ${armed ? 34 : 22}px rgba(var(--accent-rgb), ${armed ? 0.55 : 0.16})`,
          clipPath: 'polygon(12px 0, 100% 0, 100% calc(100% - 12px), calc(100% - 12px) 100%, 0 100%, 0 12px)',
          backdropFilter: 'blur(14px)', WebkitBackdropFilter: 'blur(14px)',
        }}
      >
        <div className="flex h-7 items-center gap-2 pl-3 pr-1.5" style={{ background: 'rgba(var(--accent-rgb),0.12)', borderBottom: '1px solid rgba(var(--accent-rgb),0.28)' }}>
          <span className="min-w-0 flex-1 truncate font-semibold uppercase" style={{ fontSize: 10.5, letterSpacing: '0.14em', color: 'var(--jv-ink)' }} title={file.name}>
            {file.name}
          </span>
          <button
            type="button"
            title="Take off the dashboard (stays in memory)"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              const b = e.currentTarget.getBoundingClientRect();
              onStow(file, { x: b.left, y: b.top }, false);
            }}
            className="grid h-5 w-5 cursor-pointer place-items-center opacity-60 hover:opacity-100"
            style={{ color: 'var(--jv-ink)' }}
          >
            <svg viewBox="0 0 12 12" width="9" height="9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M2 2l8 8M10 2l-8 8" /></svg>
          </button>
        </div>

        <button
          type="button"
          onClick={() => onOpen(file)}
          onPointerDown={(e) => { (e.currentTarget as HTMLElement).dataset.down = `${e.clientX},${e.clientY}`; }}
          onClickCapture={(e) => {
            // A drag that ends on the card is not a click.
            const [dx, dy] = ((e.currentTarget as HTMLElement).dataset.down ?? '0,0').split(',').map(Number);
            if (Math.hypot(e.clientX - dx, e.clientY - dy) > 5) { e.stopPropagation(); e.preventDefault(); }
          }}
          className="block w-full cursor-[inherit] text-left"
          title="Open in Memory"
        >
          {file.kind === 'image' ? (
            <MemoryPicture file={file} className="block h-[150px] w-full bg-black/50 object-contain" />
          ) : preview !== null ? (
            <pre className="m-0 h-[112px] overflow-hidden whitespace-pre-wrap break-words px-3 py-2 font-mono" style={{ fontSize: 10.5, lineHeight: 1.45, color: 'var(--jv-mist)' }}>
              {preview || '(empty)'}
            </pre>
          ) : (
            <div className="grid h-[92px] place-items-center" style={{ color: 'rgb(var(--accent-rgb))' }}>
              <KindGlyph kind={file.kind} size={40} />
            </div>
          )}
        </button>

        <div className="flex items-center justify-between gap-2 py-1.5 pl-3 pr-5" style={{ borderTop: '1px solid rgba(var(--accent-rgb),0.16)' }}>
          <span className="font-mono uppercase" style={{ fontSize: 9.5, letterSpacing: '0.12em', color: 'var(--jv-faint)' }}>
            {KIND_LABEL[file.kind]} · {formatBytes(file.size)}
          </span>
          <span className="flex items-center gap-1 font-mono uppercase" style={{ fontSize: 9.5, letterSpacing: '0.12em', color: 'rgb(var(--accent-rgb))' }}>
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: 'rgb(var(--accent-rgb))', boxShadow: '0 0 6px rgb(var(--accent-rgb))' }} />
            In memory
          </span>
        </div>
      </div>
    </motion.div>
  );
}
