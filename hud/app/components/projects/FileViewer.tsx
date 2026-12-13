'use client';

import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import * as THREE from 'three';
import { OrbitControls } from 'three-stdlib';
import { fileUrl, formatBytes, isTextual, type ProjectFile } from '../../lib/projects';
import { CsvGrid, MarkdownReader, useFileText, useProjectLinks } from './Readers';
import { CodeView } from './CodeView';
import { heightOf, hologramWindowOf, loadModel, projectorRing, refreshHoloColor, scanRing, solidWindowOf, tickHolo, type ModelStats } from './holo';
import { formatDims, KIND_TINT } from './ItemCard';

const MAX_EDIT_BYTES = 1024 * 1024;

const BUILD_MS = 1900;
const MORPH_MS = 1500;
const ease = (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);

function reducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** A number that counts up to its value when it first appears. */
function CountUp({ value, digits = 0, delay = 0 }: { value: number; digits?: number; delay?: number }) {
  const [shown, setShown] = useState(reducedMotion() ? value : 0);
  useEffect(() => {
    if (reducedMotion()) return;
    let raf = 0;
    const start = performance.now() + delay;
    const step = (now: number) => {
      const k = Math.min(1, Math.max(0, (now - start) / 900));
      setShown(value * (1 - Math.pow(1 - k, 3)));
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, delay]);
  return <>{shown.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits })}</>;
}

/** The model's measurements, read out beside it as it is drawn. */
function SpecReadout({ stats }: { stats: ModelStats }) {
  const digits = (n: number) => (n >= 100 ? 0 : 1);
  const up = stats.upAxis ?? 2;
  const height = stats.size[up];
  const depth = stats.size[up === 2 ? 1 : 2];
  const rows: Array<{ label: string; value: number; digits: number; unit: string }> = [
    { label: 'Width', value: stats.size[0], digits: digits(stats.size[0]), unit: 'mm' },
    { label: 'Depth', value: depth, digits: digits(depth), unit: 'mm' },
    { label: 'Height', value: height, digits: digits(height), unit: 'mm' },
    { label: 'Triangles', value: stats.triangles, digits: 0, unit: '' },
  ];
  if (stats.volume) rows.push({ label: 'Volume', value: stats.volume / 1000, digits: 1, unit: 'cm³' });
  return (
    <dl className="pj-spec">
      {rows.map((row, i) => (
        <div key={row.label} style={{ animationDelay: `${350 + i * 130}ms` }}>
          <dt>{row.label}</dt>
          <dd><CountUp value={row.value} digits={row.digits} delay={350 + i * 130} />{row.unit && <i>{row.unit}</i>}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * A model you can turn by hand, as a hologram or as a shaded solid. It is
 * drawn from the floor up when it opens, and switching between the two looks
 * prints one into the other.
 */
function ModelViewer({ url, ext, onStats }: { url: string; ext: string; onStats: (s: ModelStats) => void }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<'holo' | 'solid'>('holo');
  const [spin, setSpin] = useState(true);
  const [problem, setProblem] = useState<{ error: string; thumbnail: string | null } | null>(null);
  const [loading, setLoading] = useState(true);
  const [spec, setSpec] = useState<ModelStats | null>(null);
  const live = useRef<{ setMode: (m: 'holo' | 'solid') => void; setSpin: (s: boolean) => void } | null>(null);
  const statsRef = useRef(onStats);
  useEffect(() => { statsRef.current = onStats; }, [onStats]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let alive = true;
    let raf = 0;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    } catch {
      queueMicrotask(() => setProblem({ error: '3D is not available on this display.', thumbnail: null }));
      return;
    }
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setClearColor(0x000000, 0);
    renderer.localClippingEnabled = true;
    host.appendChild(renderer.domElement);
    renderer.domElement.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;touch-action:none;outline:none';

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(32, 1, 0.05, 100);
    camera.position.set(2.4, 1.6, 3.4);
    const restDistance = camera.position.length();
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.autoRotate = true;
    controls.autoRotateSpeed = 1.6;
    controls.minDistance = 1.4;
    controls.maxDistance = 12;
    scene.add(new THREE.HemisphereLight(0xdfefff, 0x0a1a2c, 1.1));
    const key = new THREE.DirectionalLight(0xffffff, 1.6);
    key.position.set(3, 5, 4);
    scene.add(key);
    const stage = new THREE.Group();
    scene.add(stage);

    const resize = () => {
      const w = host.clientWidth || 1;
      const h = host.clientHeight || 1;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    // What the frame loop animates once the model is in. `cut` is the height of
    // the moving edge; below it the solid shows, above it the hologram.
    const calm = reducedMotion();
    let ready: {
      floor: number;
      top: number;
      setHolo: (lo: number, hi: number) => void;
      setSolidTop: (y: number) => void;
      show: (holo: boolean, solid: boolean) => void;
      ring: ReturnType<typeof scanRing>;
    } | null = null;
    let build: { from: number } | null = null;
    let morph: { from: number; to: 'holo' | 'solid' } | null = null;
    let current: 'holo' | 'solid' = 'holo';
    // The camera pulls in while the model builds, unless the user takes hold of it first.
    let dolly = !calm;
    const releaseDolly = () => { dolly = false; };
    controls.addEventListener('start', releaseDolly);
    const disposers: Array<() => void> = [];

    void loadModel(url, ext).then((result) => {
      if (!alive) return;
      setLoading(false);
      if (!result.ok) {
        setProblem({ error: result.error, thumbnail: result.thumbnail });
        return;
      }
      const { model } = result;
      statsRef.current(model.stats);
      setSpec(model.stats);
      const { floor, top } = heightOf(model);
      const holo = hologramWindowOf(model);
      const solid = solidWindowOf(model);
      const ring = scanRing();
      solid.group.visible = false;
      stage.add(holo.group, solid.group, ring.line, projectorRing(floor));
      disposers.push(holo.dispose, solid.dispose, ring.dispose);
      ready = {
        floor: floor - 0.06,
        top: top + 0.06,
        setHolo: holo.set,
        setSolidTop: solid.setTop,
        show: (h, s) => { holo.group.visible = h; solid.group.visible = s; },
        ring,
      };
      if (calm) {
        holo.set(-1e3, 1e3);
      } else {
        holo.set(-1e3, ready.floor);
        build = { from: performance.now() };
      }
      live.current = {
        setMode: (m) => {
          if (!ready || m === current) return;
          current = m;
          build = null;
          if (calm) {
            ready.setHolo(-1e3, 1e3);
            ready.setSolidTop(1e3);
            ready.show(m === 'holo', m === 'solid');
            return;
          }
          morph = { from: performance.now(), to: m };
          ready.show(true, true);
        },
        setSpin: (s) => { controls.autoRotate = s; },
      };
    });

    refreshHoloColor();
    const frame = (ms: number) => {
      raf = requestAnimationFrame(frame);
      tickHolo(ms / 1000);
      const now = performance.now();

      if (ready && build) {
        const k = Math.min(1, (now - build.from) / BUILD_MS);
        const e = ease(k);
        const y = ready.floor + (ready.top - ready.floor) * e;
        ready.setHolo(-1e3, k >= 1 ? 1e3 : y);
        ready.ring.line.position.y = y;
        ready.ring.line.scale.setScalar(1.02 + 0.1 * Math.sin(k * Math.PI));
        ready.ring.material.opacity = k >= 1 ? 0 : Math.min(1, k * 8) * Math.min(1, (1 - k) * 5) * 0.95;
        controls.autoRotateSpeed = 1.6 + 7 * (1 - e);
        if (dolly) camera.position.setLength(restDistance * (1 + 0.75 * (1 - e)));
        if (k >= 1) { build = null; controls.autoRotateSpeed = 1.6; }
      }

      if (ready && morph) {
        const k = Math.min(1, (now - morph.from) / MORPH_MS);
        const e = ease(k);
        // Printing a solid runs the cut upward; dissolving back to light runs it down.
        const y = morph.to === 'solid'
          ? ready.floor + (ready.top - ready.floor) * e
          : ready.top - (ready.top - ready.floor) * e;
        ready.setSolidTop(y);
        ready.setHolo(y, 1e3);
        ready.ring.line.position.y = y;
        ready.ring.line.scale.setScalar(1.06);
        ready.ring.material.opacity = Math.min(1, k * 8) * Math.min(1, (1 - k) * 5) * 0.95;
        if (k >= 1) {
          ready.show(morph.to === 'holo', morph.to === 'solid');
          ready.setHolo(-1e3, 1e3);
          ready.setSolidTop(1e3);
          ready.ring.material.opacity = 0;
          morph = null;
        }
      }

      controls.update();
      renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(frame);

    return () => {
      alive = false;
      live.current = null;
      cancelAnimationFrame(raf);
      observer.disconnect();
      controls.removeEventListener('start', releaseDolly);
      controls.dispose();
      for (const dispose of disposers) dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
  }, [url, ext]);

  useEffect(() => { live.current?.setMode(mode); }, [mode, loading]);
  useEffect(() => { live.current?.setSpin(spin); }, [spin, loading]);

  return (
    <div className="relative h-full w-full">
      <div ref={hostRef} className="pj-model-stage absolute inset-0" />
      {spec && !problem && <SpecReadout stats={spec} />}
      {loading && <div className="absolute inset-0 grid place-items-center"><span className="pj-loader" /></div>}
      {problem && (
        <div className="absolute inset-0 grid place-items-center bg-[rgba(2,8,16,0.6)] p-8 text-center">
          <div>
            {problem.thumbnail && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={problem.thumbnail} alt="" className="mx-auto mb-4 max-h-[46vh] object-contain" />
            )}
            <p className="text-[13.5px] text-[var(--jv-mist)]">{problem.error}</p>
          </div>
        </div>
      )}
      {!problem && (
        <div className="absolute bottom-4 left-4 flex items-center gap-3">
          <div className="jv-seg" role="group" aria-label="Appearance">
            <button type="button" aria-pressed={mode === 'holo'} onClick={() => setMode('holo')}>Hologram</button>
            <button type="button" aria-pressed={mode === 'solid'} onClick={() => setMode('solid')}>Solid</button>
          </div>
          <button type="button" className="jv-btn sm quiet" onClick={() => setSpin((s) => !s)}>
            {spin ? 'Stop spin' : 'Spin'}
          </button>
          <span className="jv-readout hidden md:inline">Drag to turn · scroll to zoom</span>
        </div>
      )}
    </div>
  );
}

/** A text file, editable in place. Saves over the same file in the project folder. */
function TextEditor({
  projectId, file, onSave,
}: { projectId: string; file: ProjectFile; onSave: (content: string) => Promise<boolean> }) {
  const [text, setText] = useState<string | null>(null);
  const [saved, setSaved] = useState('');
  const [saving, setSaving] = useState(false);
  const tooBig = file.size > MAX_EDIT_BYTES;

  useEffect(() => {
    let alive = true;
    const url = `${fileUrl(projectId, file.path, file.mtime)}&as=text${tooBig ? '&head=65536' : ''}`;
    fetch(url)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then((t) => { if (alive) { setText(t); setSaved(t); } })
      .catch(() => { if (alive) setText(''); });
    return () => { alive = false; };
  }, [projectId, file.path, file.mtime, tooBig]);

  const dirty = text !== null && text !== saved;
  const save = async () => {
    if (text === null || !dirty || saving) return;
    setSaving(true);
    if (await onSave(text)) setSaved(text);
    setSaving(false);
  };

  return (
    <div className="flex h-full flex-col">
      <textarea
        className="pj-editor jv-scroll flex-1"
        spellCheck={false}
        value={text ?? ''}
        readOnly={tooBig || text === null}
        placeholder={text === null ? 'Loading…' : 'Empty file'}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); void save(); }
          e.stopPropagation();
        }}
      />
      <div className="flex shrink-0 items-center justify-between gap-3 px-4 py-3">
        <span className="jv-readout">
          {tooBig ? `Showing the first 64 KB of ${formatBytes(file.size)} · read only` : dirty ? 'Unsaved changes' : 'Saved'}
        </span>
        {!tooBig && (
          <button type="button" className="jv-btn sm primary" disabled={!dirty || saving} onClick={() => void save()}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        )}
      </div>
    </div>
  );
}

export interface FileViewerProps {
  projectId: string;
  file: ProjectFile;
  /** Whether any machine in the shop can take this file. */
  canSend: boolean;
  onClose: () => void;
  onRename: (to: string) => Promise<boolean>;
  onDelete: () => void;
  onReveal: () => void;
  onSend: () => void;
  onSaveText: (content: string) => Promise<boolean>;
  /** Every file in the project, so links inside documents can open them. */
  files: ProjectFile[];
  /** Opens another project file in this viewer. */
  onOpenPath: (path: string) => void;
  /** Set when this file was reached by following a link; goes back to the one before. */
  onBack?: () => void;
  backLabel?: string;
}

const MARKDOWN = new Set(['md', 'markdown']);
const TABLE = new Set(['csv', 'tsv']);

/** Markdown and CSV open as a document or a grid, with the plain-text editor one switch away. */
function TextReader({
  projectId, file, files, onOpenPath, onSave,
}: { projectId: string; file: ProjectFile; files: ProjectFile[]; onOpenPath: (path: string) => void; onSave: (content: string) => Promise<boolean> }) {
  const isMd = MARKDOWN.has(file.ext);
  const [mode, setMode] = useState<'read' | 'edit'>(() => {
    try { return (localStorage.getItem(`jarvis_reader_mode_${isMd ? 'md' : 'csv'}`) as 'read' | 'edit') || 'read'; } catch { return 'read'; }
  });
  const choose = (m: 'read' | 'edit') => {
    setMode(m);
    try { localStorage.setItem(`jarvis_reader_mode_${isMd ? 'md' : 'csv'}`, m); } catch { /* private mode */ }
  };
  const { text, truncated } = useFileText(projectId, file);
  const ctx = useProjectLinks(projectId, file, files, onOpenPath);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="pj-reader-switch">
        <div className="jv-seg" role="group" aria-label="View">
          <button type="button" aria-pressed={mode === 'read'} onClick={() => choose('read')}>{isMd ? 'Read' : 'Grid'}</button>
          <button type="button" aria-pressed={mode === 'edit'} onClick={() => choose('edit')}>{isMd ? 'Edit' : 'Text'}</button>
        </div>
      </div>
      <div className="min-h-0 flex-1">
        {mode === 'edit' ? (
          <TextEditor projectId={projectId} file={file} onSave={onSave} />
        ) : text === null ? (
          <div className="grid h-full place-items-center"><span className="pj-loader" /></div>
        ) : isMd ? (
          <MarkdownReader text={text} ctx={ctx} truncated={truncated} size={file.size} />
        ) : (
          <CsvGrid text={text} ext={file.ext} ctx={ctx} truncated={truncated} size={file.size} />
        )}
      </div>
    </div>
  );
}

/** Source code opens coloured and numbered, with the plain editor one switch away. */
function CodeReader({
  projectId, file, onSave,
}: { projectId: string; file: ProjectFile; onSave: (content: string) => Promise<boolean> }) {
  const [mode, setMode] = useState<'read' | 'edit'>(() => {
    try { return (localStorage.getItem('jarvis_reader_mode_code') as 'read' | 'edit') || 'read'; } catch { return 'read'; }
  });
  const choose = (m: 'read' | 'edit') => {
    setMode(m);
    try { localStorage.setItem('jarvis_reader_mode_code', m); } catch { /* private mode */ }
  };
  const { text, truncated } = useFileText(projectId, file);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="pj-reader-switch">
        <div className="jv-seg" role="group" aria-label="View">
          <button type="button" aria-pressed={mode === 'read'} onClick={() => choose('read')}>Code</button>
          <button type="button" aria-pressed={mode === 'edit'} onClick={() => choose('edit')}>Edit</button>
        </div>
      </div>
      <div className="min-h-0 flex-1">
        {mode === 'edit' ? (
          <TextEditor projectId={projectId} file={file} onSave={onSave} />
        ) : text === null ? (
          <div className="grid h-full place-items-center"><span className="pj-loader" /></div>
        ) : (
          <CodeView text={text} ext={file.ext} truncated={truncated} />
        )}
      </div>
    </div>
  );
}

/** The full view of one file: turn a model, read or edit text, page through a PDF. */
export function FileViewer({
  projectId, file, canSend, onClose, onRename, onDelete, onReveal, onSend, onSaveText, files, onOpenPath, onBack, backLabel,
}: FileViewerProps) {
  const url = fileUrl(projectId, file.path, file.mtime);
  const [name, setName] = useState(file.name);
  const [stats, setStats] = useState<ModelStats | null>(null);

  const commitName = async () => {
    const next = name.trim();
    if (!next || next === file.name) { setName(file.name); return; }
    if (!(await onRename(next))) setName(file.name);
  };

  return (
    <motion.div
      className="absolute inset-0 z-40 flex items-center justify-center p-6"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.2 }}
      onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
      style={{ background: 'rgba(1,5,11,0.72)', backdropFilter: 'blur(10px)', WebkitBackdropFilter: 'blur(10px)' }}
    >
      {/* Opens like a projection: a line of light that widens, then unfolds (pj-viewer-open in styles). */}
      <motion.div
        className="pj-viewer-panel relative h-full max-h-[860px] w-full max-w-[1180px]"
        exit={{ scale: 0.97, opacity: 0 }}
        transition={{ duration: 0.2, ease: [0.3, 0, 0.1, 1] }}
      >
        <span className="pj-vcorner tl" /><span className="pj-vcorner tr" /><span className="pj-vcorner bl" /><span className="pj-vcorner br" />
        <span className="pj-viewer-beam" />
        <div className="jv-glass-strong flex h-full w-full flex-col">
        <div className="flex shrink-0 items-center gap-3 px-5 py-3" style={{ borderBottom: '1px solid var(--jv-rim-soft)' }}>
          {onBack && (
            <button type="button" className="jv-btn sm" onClick={onBack} title={backLabel ? `Back to ${backLabel}` : 'Back'}>
              <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M10 3L5 8l5 5" /></svg>
              <span className="max-w-[160px] truncate">{backLabel ?? 'Back'}</span>
            </button>
          )}
          <span className="h-2 w-2 shrink-0" style={{ background: KIND_TINT[file.kind], boxShadow: `0 0 10px ${KIND_TINT[file.kind]}`, clipPath: 'polygon(50% 0,100% 50%,50% 100%,0 50%)' }} />
          <input
            className="pj-name-input min-w-0 flex-1"
            value={name}
            aria-label="File name"
            spellCheck={false}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => void commitName()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') e.currentTarget.blur();
              if (e.key === 'Escape') { setName(file.name); e.currentTarget.blur(); }
            }}
          />
          <span className="jv-readout hidden shrink-0 lg:inline">
            {formatBytes(file.size)}
            {stats && ` · ${formatDims(stats.size)} · ${stats.triangles.toLocaleString()} triangles`}
            {stats?.volume ? ` · ${(stats.volume / 1000).toFixed(1)} cm³` : ''}
          </span>
          {canSend && (
            <button type="button" className="jv-btn sm primary" onClick={onSend}>Send to a machine</button>
          )}
          <button type="button" className="jv-btn sm" onClick={onReveal}>Show in folder</button>
          <a className="jv-btn sm quiet" href={`${url}&download=1`} download={file.name}>Download</a>
          <button type="button" className="jv-btn sm danger" onClick={onDelete}>Trash</button>
          <button type="button" className="jv-icon-btn" aria-label="Close" onClick={onClose}>
            <svg viewBox="0 0 12 12" width="11" height="11" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M2 2l8 8M10 2l-8 8" /></svg>
          </button>
        </div>

        <div className="relative min-h-0 flex-1">
          {file.kind === 'model' && <ModelViewer url={url} ext={file.ext} onStats={setStats} />}
          {file.kind === 'image' && (
            // Pinned to the pane's edges so the picture has a real height to fit inside: whatever its shape,
            // all of it is on screen. (A centred grid sizes itself to the picture, and tall ones ran off the bottom.)
            <div className="absolute inset-0 flex items-center justify-center p-6">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={url} alt={file.name} className="block max-h-full min-h-0 max-w-full min-w-0 object-contain" style={{ filter: 'drop-shadow(0 0 30px rgba(var(--accent-rgb),0.25))' }} />
            </div>
          )}
          {file.kind === 'video' && (
            <div className="absolute inset-0 flex items-center justify-center p-6">
              <video src={url} controls autoPlay className="block max-h-full min-h-0 max-w-full min-w-0" />
            </div>
          )}
          {file.kind === 'audio' && (
            <div className="grid h-full place-items-center p-6">
              <audio src={url} controls autoPlay className="w-full max-w-[520px]" />
            </div>
          )}
          {file.kind === 'pdf' && <iframe src={url} title={file.name} className="h-full w-full border-0 bg-white" />}
          {file.kind !== 'model' && file.kind !== 'image' && file.kind !== 'video' && file.kind !== 'audio' && file.kind !== 'pdf' && (
            MARKDOWN.has(file.ext) || TABLE.has(file.ext) ? (
              <TextReader projectId={projectId} file={file} files={files} onOpenPath={onOpenPath} onSave={onSaveText} />
            ) : isTextual(file) ? (
              <CodeReader projectId={projectId} file={file} onSave={onSaveText} />
            ) : (
              <div className="grid h-full place-items-center p-8 text-center">
                <div>
                  <p className="jv-title text-[18px] text-[var(--jv-ink)]">Jarvis can&apos;t preview .{file.ext || 'this'} files yet</p>
                  <p className="mt-2 text-[13.5px] text-[var(--jv-faint)]">The file is safe in the project folder. Open it from there in the app that made it.</p>
                  <button type="button" className="jv-btn mt-5" onClick={onReveal}>Show in folder</button>
                </div>
              </div>
            )
          )}
        </div>
        </div>
      </motion.div>
    </motion.div>
  );
}
