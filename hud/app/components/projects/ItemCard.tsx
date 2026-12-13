'use client';

import { memo, useEffect, useRef, useState } from 'react';
import { fileUrl, formatBytes, isTextual, type ItemBox, type ProjectFile, type ProjectFolder } from '../../lib/projects';
import { holoStages, loadModel, type ModelStats } from './holo';

/** The colour each kind of file wears on its tab. */
export const KIND_TINT: Record<ProjectFile['kind'], string> = {
  model: 'rgb(var(--accent-rgb))',
  image: '#7cf5c4',
  video: '#b79cff',
  audio: '#b79cff',
  pdf: '#ff8a9a',
  text: '#cfe6ff',
  toolpath: '#ffc95c',
  cad: '#7cc4ff',
  other: 'rgba(200,228,255,0.6)',
};

export function formatDims(size: [number, number, number]): string {
  const f = (n: number) => (n >= 100 ? n.toFixed(0) : n.toFixed(1));
  return `${f(size[0])} × ${f(size[1])} × ${f(size[2])} mm`;
}

/** A spinning hologram of a 3D file, drawn by the shared renderer. */
export function HoloCanvas({
  url,
  ext,
  onStats,
  className,
}: {
  url: string;
  ext: string;
  onStats?: (stats: ModelStats) => void;
  className?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<{ status: 'loading' | 'ready' } | { status: 'failed'; thumbnail: string | null; error: string }>({ status: 'loading' });
  const statsRef = useRef(onStats);
  useEffect(() => { statsRef.current = onStats; }, [onStats]);

  useEffect(() => {
    let alive = true;
    let remove: (() => void) | null = null;
    void loadModel(url, ext).then((result) => {
      if (!alive) return;
      if (!result.ok) {
        setState({ status: 'failed', thumbnail: result.thumbnail, error: result.error });
        return;
      }
      const canvas = canvasRef.current;
      if (canvas) remove = holoStages().add(canvas, result.model);
      statsRef.current?.(result.model.stats);
      setState({ status: 'ready' });
    });
    return () => {
      alive = false;
      remove?.();
    };
  }, [url, ext]);

  return (
    <div
      className={`relative h-full w-full ${className ?? ''}`}
      onPointerEnter={() => canvasRef.current && holoStages().setSpeed(canvasRef.current, 1.8)}
      onPointerLeave={() => canvasRef.current && holoStages().setSpeed(canvasRef.current, 0.5)}
    >
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" style={{ opacity: state.status === 'ready' ? 1 : 0, transition: 'opacity .5s' }} />
      {state.status === 'loading' && (
        <div className="absolute inset-0 grid place-items-center">
          <span className="pj-loader" />
        </div>
      )}
      {state.status === 'failed' && (
        state.thumbnail ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={state.thumbnail} alt="" draggable={false} className="absolute inset-0 h-full w-full object-contain p-3" />
        ) : (
          <div className="absolute inset-0 grid place-items-center px-4 text-center text-[11px] leading-snug text-[var(--jv-faint)]">
            {state.error}
          </div>
        )
      )}
    </div>
  );
}

/** First lines of a text file, shown small on its sheet. */
function TextPreview({ url }: { url: string }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    fetch(`${url}&head=1400&as=text`)
      .then((r) => (r.ok ? r.text() : ''))
      .then((t) => { if (alive) setText(t); })
      .catch(() => { if (alive) setText(''); });
    return () => { alive = false; };
  }, [url]);
  return (
    <pre className="pj-sheet-text">
      {text ?? ''}
    </pre>
  );
}

const GLYPH: Partial<Record<ProjectFile['kind'], React.ReactNode>> = {
  pdf: (
    <svg viewBox="0 0 48 48" width="46" height="46" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 5h17l9 9v29H12z" /><path d="M29 5v9h9" /><path d="M18 24h12M18 30h12M18 36h7" />
    </svg>
  ),
  audio: (
    <svg viewBox="0 0 48 48" width="46" height="46" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
      <path d="M8 20v8M16 13v22M24 6v36M32 13v22M40 20v8" />
    </svg>
  ),
  cad: (
    <svg viewBox="0 0 48 48" width="46" height="46" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
      <path d="M24 5 7 14.500v19L24 43l17-9.500v-19z" /><path d="M7 14.500 24 24l17-9.500M24 24v19" />
    </svg>
  ),
  toolpath: (
    <svg viewBox="0 0 48 48" width="46" height="46" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6 38h10V26h10V14h10V8h6" /><circle cx="6" cy="38" r="2" fill="currentColor" /><circle cx="42" cy="8" r="2" fill="currentColor" />
    </svg>
  ),
  other: (
    <svg viewBox="0 0 48 48" width="46" height="46" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
      <path d="M12 5h17l9 9v29H12z" /><path d="M29 5v9h9" />
    </svg>
  ),
};

/** A file shown as a sheet of paper: tab, folded corner, a peek at its contents. */
function Sheet({ projectId, file }: { projectId: string; file: ProjectFile }) {
  const tint = KIND_TINT[file.kind];
  const textual = isTextual(file);
  return (
    <div className="pj-sheet" style={{ ['--tint' as string]: tint }}>
      <span className="pj-sheet-fold" />
      <span className="pj-sheet-ext">{file.ext || 'file'}</span>
      <div className="pj-sheet-body">
        {textual ? (
          <TextPreview url={fileUrl(projectId, file.path, file.mtime)} />
        ) : (
          <div className="grid h-full place-items-center" style={{ color: tint, filter: `drop-shadow(0 0 10px ${tint})` }}>
            {GLYPH[file.kind] ?? GLYPH.other}
          </div>
        )}
      </div>
    </div>
  );
}

/** Anything that can be picked up on the blueprint: a file, or a folder (file is null). */
export interface BoardItem { path: string; name: string; file: ProjectFile | null }

export interface ItemCardProps {
  projectId: string;
  file: ProjectFile;
  box: ItemBox;
  /** Order on screen, for the staggered entrance. */
  index: number;
  dragging: boolean;
  /** Over a machine that will take it: shrinks toward the drop. */
  overMachine: boolean;
  onPointerDown: (e: React.PointerEvent, item: BoardItem, mode: 'move' | 'resize') => void;
  onDelete: (file: ProjectFile) => void;
  onStats: (path: string, stats: ModelStats) => void;
  /** Called once an image knows its real proportions, so its card can match. */
  onImageSize: (path: string, width: number, height: number) => void;
}

export const ItemCard = memo(function ItemCard({
  projectId, file, box, index, dragging, overMachine, onPointerDown, onDelete, onStats, onImageSize,
}: ItemCardProps) {
  const url = fileUrl(projectId, file.path, file.mtime);
  const item: BoardItem = { path: file.path, name: file.name, file };
  const [dims, setDims] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const framed = file.kind === 'model' || file.kind === 'image' || file.kind === 'video';

  return (
    <div
      data-item={file.path}
      className={`pj-item group ${dragging ? 'is-dragging' : ''} ${overMachine ? 'is-over-machine' : ''}`}
      style={{
        left: box.x, top: box.y, width: box.w, height: box.h,
        animationDelay: `calc(var(--pj-intro, 0ms) + ${Math.min(index, 24) * 45}ms)`,
      }}
      onPointerDown={(e) => onPointerDown(e, item, 'move')}
      onPointerEnter={() => { void videoRef.current?.play().catch(() => {}); }}
      onPointerLeave={() => { videoRef.current?.pause(); }}
    >
      {framed ? (
        <div className={`pj-frame ${file.kind === 'model' ? 'is-model' : ''}`}>
          {file.kind === 'model' && (
            <HoloCanvas
              url={url}
              ext={file.ext}
              onStats={(stats) => {
                setDims(formatDims(stats.size));
                onStats(file.path, stats);
              }}
            />
          )}
          {file.kind === 'image' && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={url}
              alt={file.name}
              draggable={false}
              className="h-full w-full object-contain"
              onLoad={(e) => onImageSize(file.path, e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)}
            />
          )}
          {file.kind === 'video' && (
            <>
              <video ref={videoRef} src={url} muted loop playsInline preload="metadata" className="h-full w-full object-cover" />
              <span className="pj-play group-hover:opacity-0">
                <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor"><path d="M4 2.500v11l9-5.500z" /></svg>
              </span>
            </>
          )}
          <span className="pj-corner tl" /><span className="pj-corner tr" /><span className="pj-corner bl" /><span className="pj-corner br" />
          {file.kind === 'model' && dims && <span className="pj-dims">{dims}</span>}
        </div>
      ) : (
        <Sheet projectId={projectId} file={file} />
      )}

      <div className="pj-caption">
        <span className="pj-caption-dot" style={{ background: KIND_TINT[file.kind], boxShadow: `0 0 8px ${KIND_TINT[file.kind]}` }} />
        <span className="min-w-0 flex-1 truncate">{file.name}</span>
        <span className="shrink-0 text-[var(--jv-ghost)]">{formatBytes(file.size)}</span>
      </div>

      <button
        type="button"
        className="pj-item-x"
        aria-label={`Remove ${file.name}`}
        title="Move to trash"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => { e.stopPropagation(); onDelete(file); }}
      >
        <svg viewBox="0 0 12 12" width="10" height="10" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M2 2l8 8M10 2l-8 8" /></svg>
      </button>
      <span
        className="pj-item-resize"
        aria-hidden
        onPointerDown={(e) => { e.stopPropagation(); onPointerDown(e, item, 'resize'); }}
      />
    </div>
  );
});

export interface FolderCardProps {
  projectId: string;
  folder: ProjectFolder;
  box: ItemBox;
  index: number;
  dragging: boolean;
  /** Something is being held over this folder and will go in if dropped. */
  dropTarget: boolean;
  onPointerDown: (e: React.PointerEvent, item: BoardItem, mode: 'move' | 'resize') => void;
  onDelete: (folder: ProjectFolder) => void;
}

/** A subfolder on the blueprint: click to step inside, drop files on it to move them in. */
export const FolderCard = memo(function FolderCard({
  projectId, folder, box, index, dragging, dropTarget, onPointerDown, onDelete,
}: FolderCardProps) {
  const item: BoardItem = { path: folder.path, name: folder.name, file: null };
  return (
    <div
      data-item={folder.path}
      data-folder-path={folder.path}
      className={`pj-item pj-fcard group ${dragging ? 'is-dragging' : ''} ${dropTarget ? 'is-drop' : ''}`}
      style={{ left: box.x, top: box.y, width: box.w, height: box.h, animationDelay: `calc(var(--pj-intro, 0ms) + ${Math.min(index, 24) * 45}ms)` }}
      onPointerDown={(e) => onPointerDown(e, item, 'move')}
    >
      <div className="pj-fcard-body">
        <span className="pj-fcard-back" />
        <span className="pj-fcard-papers">
          {folder.covers.slice(0, 3).map((cover) => (
            <span key={cover} className="pj-fcard-paper">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={fileUrl(projectId, cover)} alt="" loading="lazy" draggable={false} />
            </span>
          ))}
        </span>
        <span className="pj-fcard-front">
          <span className="jv-title block truncate text-[15px] font-semibold text-[var(--jv-ink)]">{folder.name}</span>
          <span className="jv-readout">{folder.count === 0 ? 'Empty' : `${folder.count} file${folder.count === 1 ? '' : 's'}`}</span>
        </span>
      </div>
      <button
        type="button"
        className="pj-item-x"
        aria-label={`Remove folder ${folder.name}`}
        title="Move folder to trash"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => { e.stopPropagation(); onDelete(folder); }}
      >
        <svg viewBox="0 0 12 12" width="10" height="10" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M2 2l8 8M10 2l-8 8" /></svg>
      </button>
    </div>
  );
});
