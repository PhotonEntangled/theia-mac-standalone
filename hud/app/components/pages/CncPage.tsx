'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import { AnimatePresence, animate, motion } from 'framer-motion';
import * as THREE from 'three';
import { PageHeader } from '../PageHeader';
import { sfx } from '../../lib/sfx';
import { notify } from '../../lib/notify';
import { CNC_MACHINES, type Machine } from '../../lib/machines';
import { decodeFloats, parseNc, type NcPreview } from '../../lib/cnc/preview';
import { useCncLinks } from '../../lib/cncLinks';
import { CncConsole } from './CncConsole';

const ACCENT = '#22d3ee';
const ACCENT_DIM = 'rgba(34,211,238,';

/**
 * The toolpath on a running machine. x/y are the bed, as a percent of the
 * photo. size is the canvas, also a percent of the photo, and it stays put
 * when the window changes because both are relative to the machine frame.
 */
const BED: Record<string, { x: number; y: number; size: number }> = {
  carvera: { x: 50, y: 50, size: 28 },
  'carvera-desktop': { x: 50, y: 50, size: 28 },
  z1: { x: 50, y: 50, size: 28 },
  tooldance: { x: 50, y: 50, size: 28 },
  nomad: { x: 50, y: 50, size: 28 },
};
const DEFAULT_BED = { x: 50, y: 50, size: 28 };
const WHEEL_SPACING = 170;
/** How much larger the camera frame is than the toolpath. The grab circle is half the file. */
const FRAME_PADDING = 1.42;
const GRAB_SCALE = 0.5;
const CHAMFER = 'polygon(14px 0, 100% 0, 100% calc(100% - 14px), calc(100% - 14px) 100%, 0 100%, 0 14px)';

const ACCESSORIES = [
  { id: 'lights', label: 'Lights', on: 'M821', off: 'M822' },
  { id: 'air', label: 'Air', on: 'M8', off: 'M9' },
  { id: 'vacuum', label: 'Vacuum', on: 'M801 S100', off: 'M802' },
  { id: 'external', label: 'External', on: 'M851 S100', off: 'M852' },
] as const;

interface LoadedPath {
  name: string;
  seconds: number | null;
  cuts: Float32Array;
  rapids: Float32Array;
  min: [number, number, number];
  max: [number, number, number];
}

interface Job {
  machine: Machine;
  startedAt: number;
  endsAt: number;
}

function spokenDuration(ms: number): string {
  const totalMin = Math.max(1, Math.round(ms / 60_000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  const hPart = h > 0 ? `${h} hour${h === 1 ? '' : 's'}` : '';
  const mPart = m > 0 ? `${m} minute${m === 1 ? '' : 's'}` : '';
  return [hPart, mPart].filter(Boolean).join(' ');
}

function formatRemaining(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

function fromPreview(preview: NcPreview): LoadedPath {
  return {
    name: preview.name,
    seconds: preview.seconds,
    cuts: Float32Array.from(preview.cuts),
    rapids: Float32Array.from(preview.rapids),
    min: preview.min,
    max: preview.max,
  };
}

function Segments({ data, color, opacity = 1 }: { data: Float32Array; color: string; opacity?: number }) {
  const geometry = useMemo(() => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(data, 3));
    return geo;
  }, [data]);

  useEffect(() => () => geometry.dispose(), [geometry]);
  if (data.length < 6) return null;

  return (
    <lineSegments geometry={geometry}>
      <lineBasicMaterial color={color} transparent={opacity < 1} opacity={opacity} />
    </lineSegments>
  );
}

function FrameCamera({ center, span }: { center: [number, number, number]; span: number }) {
  const { camera, size } = useThree();
  useLayoutEffect(() => {
    if (size.width < 2 || size.height < 2) return;
    const aspect = size.width / size.height;
    const padding = FRAME_PADDING;
    const halfFov = ((camera as THREE.PerspectiveCamera).fov * Math.PI) / 360;
    const distanceForHeight = (span * padding) / 2 / Math.tan(halfFov);
    const distanceForWidth = distanceForHeight / Math.max(aspect, 0.2);
    const distance = Math.max(distanceForHeight, distanceForWidth);
    camera.position.set(center[0], center[1] + distance, center[2] + distance * 0.06);
    camera.near = Math.max(span / 200, distance / 200);
    camera.far = distance * 20;
    camera.lookAt(center[0], center[1], center[2]);
    camera.updateProjectionMatrix();
  }, [camera, size.width, size.height, center, span]);
  return null;
}

/** Spins the part without touching the camera, so a window resize cannot shove it. */
function YSpin({
  speed,
  center,
  children,
}: {
  speed: number;
  center: [number, number, number];
  children: React.ReactNode;
}) {
  const ref = useRef<THREE.Group>(null);
  useFrame((_, delta) => {
    if (ref.current) ref.current.rotation.y += delta * speed;
  });
  return (
    <group position={center}>
      <group ref={ref}>
        <group position={[-center[0], -center[1], -center[2]]}>{children}</group>
      </group>
    </group>
  );
}

function ToolpathView({
  path,
  interactive,
  showGrid = false,
  showPath = true,
  locked = false,
}: {
  path: LoadedPath;
  interactive: boolean;
  showGrid?: boolean;
  showPath?: boolean;
  /** Bed preview: the camera stays framed and the part spins on its own. */
  locked?: boolean;
}) {
  const center = useMemo((): [number, number, number] => [
    (path.min[0] + path.max[0]) / 2,
    (path.min[1] + path.max[1]) / 2,
    (path.min[2] + path.max[2]) / 2,
  ], [path]);
  const span = Math.max(
    path.max[0] - path.min[0],
    path.max[1] - path.min[1],
    path.max[2] - path.min[2],
    1,
  );

  return (
    <Canvas
      dpr={[1, 1.5]}
      camera={{
        position: [center[0], center[1] + span * 2.15, center[2] + span * 0.08],
        fov: 36,
        near: span / 200,
        far: span * 40,
      }}
      gl={{ alpha: true, antialias: true }}
      style={{ width: '100%', height: '100%', display: 'block', background: 'transparent' }}
      resize={locked ? { scroll: false, debounce: 0, offsetSize: true } : undefined}
    >
      <FrameCamera center={center} span={span} />
      {showGrid && <color attach="background" args={['#020814']} />}
      <ambientLight intensity={0.6} />
      {showGrid && (
        <gridHelper
          args={[span * 2.6, 16, '#155e75', '#0c4a6e']}
          position={[center[0], path.min[1] - span * 0.004, center[2]]}
        />
      )}
      {showPath && locked && (
        <YSpin speed={0.55} center={center}>
          <Segments data={path.cuts} color="#67e8f9" />
          <Segments data={path.rapids} color="#38bdf8" opacity={0.28} />
        </YSpin>
      )}
      {showPath && !locked && <Segments data={path.cuts} color="#67e8f9" />}
      {showPath && !locked && <Segments data={path.rapids} color="#38bdf8" opacity={0.28} />}
      {showPath && !locked && (
        <OrbitControls
          target={center}
          enablePan={false}
          enableRotate={interactive}
          enableZoom={interactive}
          autoRotate
          autoRotateSpeed={interactive ? 0.7 : 2.4}
        />
      )}
    </Canvas>
  );
}

function AccessoryToggle({
  label,
  on,
  busy,
  pending,
  onClick,
}: {
  label: string;
  on: boolean;
  busy: boolean;
  pending: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      className="relative min-w-[124px] text-left disabled:cursor-wait"
      style={{
        clipPath: CHAMFER,
        padding: '1px',
        background: on
          ? `linear-gradient(160deg, ${ACCENT}, rgba(34,211,238,0.25) 55%, ${ACCENT})`
          : 'rgba(34,211,238,0.28)',
        boxShadow: on ? `0 0 22px ${ACCENT_DIM}0.45)` : 'none',
      }}
    >
      <span
        className="relative flex flex-col gap-1 px-4 py-2.5"
        style={{
          background: on
            ? 'linear-gradient(180deg, rgba(8,40,52,0.96) 0%, rgba(2,12,22,0.96) 100%)'
            : 'linear-gradient(180deg, rgba(6,16,28,0.96) 0%, rgba(2,8,20,0.96) 100%)',
        }}
      >
        <span
          className="absolute top-0 h-px w-8"
          style={{ left: 16, background: on ? ACCENT : 'rgba(34,211,238,0.35)', boxShadow: on ? `0 0 8px ${ACCENT}` : 'none' }}
        />
        <span className="flex items-center justify-between gap-3">
          <span
            className="font-mono text-[10px] uppercase tracking-[0.28em]"
            style={{ color: on ? '#fff' : 'rgba(255,255,255,0.72)' }}
          >
            {label}
          </span>
          <span
            className={`h-1.5 w-1.5 rotate-45 ${pending ? 'animate-pulse' : ''}`}
            style={{
              background: on ? ACCENT : 'rgba(255,255,255,0.2)',
              boxShadow: on ? `0 0 8px ${ACCENT}` : 'none',
            }}
          />
        </span>
        <span
          className="font-mono text-[8px] uppercase tracking-[0.32em]"
          style={{ color: on ? ACCENT : 'rgba(255,255,255,0.32)' }}
        >
          {pending ? 'Linking' : on ? 'Engaged' : 'Standby'}
        </span>
      </span>
    </button>
  );
}

interface Props {
  onNavigateHome: () => void;
  /** Words Jarvis heard, e.g. "ArcReactor NC". The page finds the file. */
  initialQuery?: string | null;
}

export function CncPage({ onNavigateHome, initialQuery }: Props) {
  const [path, setPath] = useState<LoadedPath | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [starting, setStarting] = useState(false);
  const [complete, setComplete] = useState(false);
  const [engaged, setEngaged] = useState<Record<string, boolean>>({});
  const [accessoryPending, setAccessoryPending] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  /** The path has been clicked off the grid and can be dragged. */
  const [lifted, setLifted] = useState(false);
  const dragRef = useRef(false);
  const ignoreMachineClick = useRef(false);
  const viewerRef = useRef<HTMLDivElement>(null);
  const startTimer = useRef<number | null>(null);
  const [wheelOffset, setWheelOffset] = useState(0);
  const wheelOffsetRef = useRef(0);
  const wheelAnim = useRef<{ stop: () => void } | null>(null);
  const wheelDrag = useRef<{ startY: number; startOffset: number } | null>(null);
  const wheelIdle = useRef<number | null>(null);
  const railScrolled = useRef(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const loadedQuery = useRef<string | null>(null);
  const { links, assign, forget } = useCncLinks();

  const applyText = useCallback((text: string, name: string) => {
    const preview = parseNc(text, name);
    if (preview.cuts.length === 0 && preview.rapids.length === 0) {
      setError('That file has no tool moves.');
      setPath(null);
      setLifted(false);
      return;
    }
    setError(null);
    setLifted(false);
    setPath(fromPreview(preview));
  }, []);

  useEffect(() => {
    const query = initialQuery?.trim();
    if (!query || loadedQuery.current === query) return;
    loadedQuery.current = query;
    const controller = new AbortController();
    setStatus(`Finding ${query}`);
    setError(null);
    void (async () => {
      try {
        const res = await fetch(`/api/cnc?q=${encodeURIComponent(query)}`, { signal: controller.signal });
        const data = await res.json() as {
          error?: string;
          name?: string;
          seconds?: number | null;
          min?: [number, number, number];
          max?: [number, number, number];
          cuts?: string;
          rapids?: string;
        };
        if (!res.ok || !data.cuts || !data.min || !data.max) {
          setError(data.error ?? 'That NC file could not be opened.');
          setPath(null);
          setLifted(false);
          return;
        }
        setLifted(false);
        setPath({
          name: data.name ?? query,
          seconds: data.seconds ?? null,
          cuts: decodeFloats(data.cuts),
          rapids: decodeFloats(data.rapids ?? ''),
          min: data.min,
          max: data.max,
        });
      } catch (err) {
        if ((err as { name?: string }).name === 'AbortError') return;
        setError('That NC file could not be opened.');
      } finally {
        setStatus(null);
      }
    })();
    return () => controller.abort();
  }, [initialQuery]);

  const onPickFile = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') applyText(reader.result, file.name);
    };
    reader.readAsText(file);
  };

  const startJob = useCallback((machine: Machine) => {
    if (!path) return;
    sfx('select_confirm', 0.7);
    setComplete(false);
    setStarting(true);
    setJob({ machine, startedAt: 0, endsAt: 0 });
    const link = links[machine.id];
    setEngaged(link ? { lights: true } : {});
    setAccessoryPending(null);
    if (link) {
      void fetch('/api/makera/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ip: link.ip, port: link.port, command: 'M821' }),
      }).then(async (res) => {
        if (res.ok) return;
        setEngaged((prev) => ({ ...prev, lights: false }));
        const data = await res.json().catch(() => ({})) as { error?: string };
        notify(machine.name, data.error ?? 'The lights did not turn on.', 'warn');
      }).catch(() => {
        setEngaged((prev) => ({ ...prev, lights: false }));
        notify(machine.name, 'The lights did not turn on.', 'warn');
      });
    }
    const durationMs = (path.seconds && path.seconds > 0 ? path.seconds : 20 * 60) * 1000;
    const spoken = spokenDuration(durationMs);
    startTimer.current = window.setTimeout(() => {
      startTimer.current = null;
      const startedAt = Date.now();
      setJob({ machine, startedAt, endsAt: startedAt + durationMs });
      setNow(startedAt);
      setStarting(false);
      window.dispatchEvent(new CustomEvent('jarvis:announce', {
        detail: {
          text:
            `Machining of "${path.name}" just started on the ${machine.name} (${machine.type}). Estimated time: ${spoken}. ` +
            `Announce this briefly in character, mentioning the machine by name and the time estimate.`,
        },
      }));
    }, 2800);
  }, [path, links]);

  const showMachine = (slot?: number) => {
    if (typeof slot === 'number') snapWheel(slot);
    setLifted(false);
    setDrag(null);
    setPath(null);
    setError(null);
    setStatus(null);
    sfx('click', 0.4);
  };

  const abortJob = useCallback(() => {
    sfx('app_close', 0.5);
    if (startTimer.current !== null) {
      window.clearTimeout(startTimer.current);
      startTimer.current = null;
    }
    setJob(null);
    setStarting(false);
    setComplete(false);
    setEngaged({});
    setAccessoryPending(null);
  }, []);

  const toggleAccessory = useCallback((id: string, onCommand: string, offCommand: string) => {
    if (!job || accessoryPending) return;
    const link = links[job.machine.id];
    if (!link) {
      notify(job.machine.name, 'This machine has no network address yet.', 'warn');
      return;
    }
    const turningOn = !engaged[id];
    const command = turningOn ? onCommand : offCommand;
    sfx('click', 0.45);
    setAccessoryPending(id);
    setEngaged((prev) => ({ ...prev, [id]: turningOn }));
    void fetch('/api/makera/command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ip: link.ip, port: link.port, command }),
    }).then(async (res) => {
      if (res.ok) return;
      setEngaged((prev) => ({ ...prev, [id]: !turningOn }));
      const data = await res.json().catch(() => ({})) as { error?: string };
      notify(job.machine.name, data.error ?? 'The machine did not answer.', 'warn');
    }).catch(() => {
      setEngaged((prev) => ({ ...prev, [id]: !turningOn }));
      notify(job.machine.name, 'The machine did not answer.', 'warn');
    }).finally(() => {
      setAccessoryPending(null);
    });
  }, [job, links, engaged, accessoryPending]);

  useEffect(() => () => {
    if (startTimer.current !== null) window.clearTimeout(startTimer.current);
  }, []);

  useEffect(() => {
    if (!job || starting || complete || job.endsAt === 0) return;
    const timer = window.setInterval(() => {
      const n = Date.now();
      setNow(n);
      if (n < job.endsAt) return;
      setComplete(true);
      sfx('notification', 0.7);
      notify('Machining complete', `${path?.name ?? 'The part'} finished on the ${job.machine.name}.`, 'success', 0);
      window.dispatchEvent(new CustomEvent('jarvis:announce', {
        detail: { text: `Machining of "${path?.name ?? 'the part'}" on the ${job.machine.name} just completed. Inform the user briefly.` },
      }));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [job, starting, complete, path?.name]);

  const machineAtPoint = (x: number, y: number): string | null => {
    for (const el of document.elementsFromPoint(x, y)) {
      const id = (el as HTMLElement).dataset?.machineId;
      if (id) return id;
    }
    return null;
  };

  const beginDrag = (event: React.PointerEvent) => {
    if (!path || job || !lifted) return;
    event.preventDefault();
    event.stopPropagation();
    dragRef.current = true;
    setDrag({ x: event.clientX, y: event.clientY });
    const move = (ev: PointerEvent) => {
      if (!dragRef.current) return;
      setDrag({ x: ev.clientX, y: ev.clientY });
      setHoverId(machineAtPoint(ev.clientX, ev.clientY));
    };
    const up = (ev: PointerEvent) => {
      dragRef.current = false;
      ignoreMachineClick.current = true;
      window.setTimeout(() => { ignoreMachineClick.current = false; }, 80);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      const id = machineAtPoint(ev.clientX, ev.clientY);
      setDrag(null);
      setHoverId(null);
      const machine = CNC_MACHINES.find((item) => item.id === id);
      if (machine) {
        setLifted(false);
        startJob(machine);
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  /** A circle half the on-screen size of the toolpath, centered on the file. */
  const inGrabZone = (clientX: number, clientY: number) => {
    const box = viewerRef.current?.getBoundingClientRect();
    if (!box) return false;
    const fileSize = Math.min(box.width, box.height) / FRAME_PADDING;
    const radius = fileSize * GRAB_SCALE * 0.5;
    const dx = clientX - (box.left + box.width / 2);
    const dy = clientY - (box.top + box.height / 2);
    return dx * dx + dy * dy <= radius * radius;
  };

  const onPathPointerDown = (event: React.PointerEvent) => {
    if (lifted) {
      beginDrag(event);
      return;
    }
    if (job || !path || !inGrabZone(event.clientX, event.clientY)) return;
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    let moved = false;
    const move = (ev: PointerEvent) => {
      if (!moved) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 4) return;
        moved = true;
        dragRef.current = true;
        setLifted(true);
        sfx('click', 0.35);
      }
      setDrag({ x: ev.clientX, y: ev.clientY });
      setHoverId(machineAtPoint(ev.clientX, ev.clientY));
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (!moved) {
        sfx('click', 0.45);
        setLifted(true);
        return;
      }
      dragRef.current = false;
      ignoreMachineClick.current = true;
      window.setTimeout(() => { ignoreMachineClick.current = false; }, 80);
      const id = machineAtPoint(ev.clientX, ev.clientY);
      setDrag(null);
      setHoverId(null);
      const machine = CNC_MACHINES.find((item) => item.id === id);
      if (machine) {
        setLifted(false);
        startJob(machine);
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  const wrapIdx = (index: number) => ((index % CNC_MACHINES.length) + CNC_MACHINES.length) % CNC_MACHINES.length;
  const selectedIndex = Math.round(wheelOffset);
  const selectedMachine = CNC_MACHINES[wrapIdx(selectedIndex)];

  const setWheel = useCallback((value: number) => {
    wheelOffsetRef.current = value;
    setWheelOffset(value);
  }, []);

  const snapWheel = useCallback((target?: number) => {
    const next = target ?? Math.round(wheelOffsetRef.current);
    wheelAnim.current?.stop();
    wheelAnim.current = animate(wheelOffsetRef.current, next, {
      type: 'spring',
      stiffness: 240,
      damping: 28,
      onUpdate: setWheel,
    });
  }, [setWheel]);

  const prevSel = useRef(0);
  useEffect(() => {
    if (prevSel.current !== selectedIndex) {
      prevSel.current = selectedIndex;
      sfx('click', 0.25);
    }
  }, [selectedIndex]);

  const onRailPointerDown = (event: React.PointerEvent) => {
    wheelAnim.current?.stop();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    wheelDrag.current = { startY: event.clientY, startOffset: wheelOffsetRef.current };
    railScrolled.current = false;
  };

  const onRailPointerMove = (event: React.PointerEvent) => {
    const dragState = wheelDrag.current;
    if (!dragState) return;
    const dy = event.clientY - dragState.startY;
    if (Math.abs(dy) > 6) railScrolled.current = true;
    setWheel(dragState.startOffset - dy / WHEEL_SPACING);
  };

  const onRailPointerUp = () => {
    if (!wheelDrag.current) return;
    wheelDrag.current = null;
    snapWheel();
  };

  const onRailWheel = (event: React.WheelEvent) => {
    wheelAnim.current?.stop();
    setWheel(wheelOffsetRef.current + event.deltaY / 240);
    if (wheelIdle.current !== null) window.clearTimeout(wheelIdle.current);
    wheelIdle.current = window.setTimeout(() => {
      wheelIdle.current = null;
      snapWheel();
    }, 140);
  };

  useEffect(() => () => {
    wheelAnim.current?.stop();
    if (wheelIdle.current !== null) window.clearTimeout(wheelIdle.current);
  }, []);

  const bed = job ? (BED[job.machine.id] ?? DEFAULT_BED) : DEFAULT_BED;
  const remaining = job && job.endsAt > 0 ? Math.max(0, job.endsAt - now) : 0;
  const progress = job && job.endsAt > job.startedAt ? 1 - remaining / (job.endsAt - job.startedAt) : 0;
  const minutes = path?.seconds ? spokenDuration(path.seconds * 1000) : null;
  const R = 46;
  const CIRC = 2 * Math.PI * R;

  return (
    <motion.div
      className="fixed inset-0 z-[50] overflow-hidden flex flex-col"
      style={{ background: '#020814' }}
      initial={{ x: '100%', filter: 'blur(24px)', opacity: 0 }}
      animate={{ x: 0, filter: 'blur(0px)', opacity: 1 }}
      exit={{ x: '-100%', filter: 'blur(24px)', opacity: 0 }}
      transition={{ duration: 0.36, ease: [0.3, 0, 0.1, 1] }}
    >
      <div
        className="absolute inset-0 pointer-events-none"
        style={{
          background:
            'radial-gradient(ellipse 90% 60% at 50% 95%, rgba(14,80,160,0.30) 0%, transparent 60%), radial-gradient(ellipse 60% 40% at 50% 0%, rgba(20,60,120,0.22) 0%, transparent 70%)',
        }}
      />
      <div
        className="absolute inset-0 pointer-events-none"
        style={{ backgroundImage: `radial-gradient(circle, ${ACCENT_DIM}0.13) 1px, transparent 1px)`, backgroundSize: '30px 30px' }}
      />

      <PageHeader title="CNC" onNavigateHome={onNavigateHome} accent="cyan" />

      <AnimatePresence>
        {job && path && (
          <motion.div
            key="run"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-6"
            style={{ background: 'rgba(2,8,20,0.92)', backdropFilter: 'blur(10px)' }}
          >
            <div className={`font-mono text-[11px] uppercase tracking-[0.45em] ${starting ? 'animate-pulse' : ''}`} style={{ color: ACCENT }}>
              {complete ? 'Machining Complete' : starting ? 'Machine Starting' : 'Machining in Progress'}
            </div>
            <div className="font-mono text-[10px] uppercase tracking-[0.3em] text-white/40 -mt-4">
              {path.name} · {job.machine.name}
            </div>
            <motion.div
              initial={{ scale: 0.25, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={{ type: 'spring', stiffness: 160, damping: 22 }}
              className="relative"
              style={{ width: 'min(52vh, 44vw)', height: 'min(52vh, 44vw)' }}
            >
              <svg viewBox="0 0 100 100" className="absolute -inset-6 w-[calc(100%+48px)] h-[calc(100%+48px)]">
                <circle cx="50" cy="50" r={R} fill="none" stroke={`${ACCENT_DIM}0.12)`} strokeWidth="1.4" />
                <circle
                  cx="50" cy="50" r={R} fill="none"
                  stroke={complete ? '#34d399' : ACCENT}
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeDasharray={CIRC}
                  strokeDashoffset={CIRC * progress}
                  transform="rotate(-90 50 50)"
                  style={{ filter: `drop-shadow(0 0 6px ${complete ? '#34d399' : ACCENT})`, transition: 'stroke-dashoffset 1s linear' }}
                />
              </svg>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={job.machine.img}
                alt={job.machine.name}
                className="absolute inset-0 w-full h-full object-contain"
                style={starting
                  ? { animation: 'cnc-pulse 1.1s ease-in-out infinite' }
                  : { filter: `drop-shadow(0 0 40px ${ACCENT_DIM}0.25))` }}
                draggable={false}
              />
              <style>{`.cnc-bed-path canvas{position:absolute!important;inset:0!important;width:100%!important;height:100%!important}`}</style>
              <div
                className="cnc-bed-path pointer-events-none"
                style={{
                  position: 'absolute',
                  left: `${bed.x}%`,
                  top: `${bed.y}%`,
                  width: `${bed.size}%`,
                  height: `${bed.size}%`,
                  transform: 'translate(-50%, -50%)',
                }}
              >
                <ToolpathView path={path} interactive={false} showPath locked />
              </div>
            </motion.div>
            <div className="relative z-10 flex flex-wrap items-center justify-center gap-3 max-w-3xl px-6">
              {ACCESSORIES.map((item) => (
                <AccessoryToggle
                  key={item.id}
                  label={item.label}
                  on={!!engaged[item.id]}
                  busy={accessoryPending !== null}
                  pending={accessoryPending === item.id}
                  onClick={() => toggleAccessory(item.id, item.on, item.off)}
                />
              ))}
            </div>
            <div className="flex flex-col items-center gap-1">
              <div
                className={`font-mono text-4xl font-bold tracking-[0.2em] tabular-nums ${starting ? 'animate-pulse' : ''}`}
                style={{ color: complete ? '#34d399' : starting ? ACCENT : '#fff', textShadow: `0 0 24px ${complete ? '#34d399' : ACCENT}66` }}
              >
                {complete ? '00:00:00' : starting ? 'STARTING' : formatRemaining(remaining)}
              </div>
              <div className="font-mono text-[9px] uppercase tracking-[0.4em] text-white/35">
                {complete ? 'Ready for retrieval' : starting ? 'Initializing machine' : 'Remaining'}
              </div>
            </div>
            <button
              onClick={abortJob}
              className="font-mono text-[10px] uppercase tracking-[0.3em] px-6 py-2"
              style={{
                color: complete ? '#34d399' : 'rgba(255,255,255,0.45)',
                border: `1px solid ${complete ? '#34d39966' : 'rgba(255,255,255,0.15)'}`,
              }}
            >
              {complete ? 'Clear' : 'Abort'}
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="flex-1 flex min-h-0 relative z-10">
        <div className="flex-1 flex flex-col min-w-0 p-6">
          <div className="flex items-center justify-between mb-3 gap-4">
            <div>
              <h2 className="text-xl font-bold uppercase tracking-[0.3em] text-white" style={{ textShadow: `0 0 20px ${ACCENT_DIM}0.6)` }}>
                {path?.name ?? selectedMachine.name}
              </h2>
              <p className="font-mono text-[10px] uppercase tracking-[0.25em] mt-1" style={{ color: `${ACCENT_DIM}0.6)` }}>
                {status ?? (lifted
                  ? 'Drag it onto a machine'
                  : path
                    ? `${minutes ? `Estimated ${minutes} · ` : ''}Drag the toolpath onto a machine`
                    : links[selectedMachine.id]
                      ? `${links[selectedMachine.id].ip} · open an NC file to preview a toolpath`
                      : 'Find this machine on the network')}
              </p>
              {error && !path && (
                <p className="font-mono text-[10px] text-white/45 mt-1">{error}</p>
              )}
            </div>
            <div className="flex items-center gap-2">
              {path && (
                <button
                  onClick={() => showMachine()}
                  className="font-mono text-[9px] uppercase tracking-widest px-3 py-1.5"
                  style={{ color: ACCENT, border: `1px solid ${ACCENT_DIM}0.4)` }}
                >
                  Close
                </button>
              )}
              <button
                onClick={() => fileRef.current?.click()}
                className="font-mono text-[9px] uppercase tracking-widest text-white/50 hover:text-white border border-white/10 px-3 py-1.5"
              >
                {path ? 'Change file' : 'Open NC file'}
              </button>
            </div>
            <input
              ref={fileRef}
              type="file"
              accept=".nc,.gcode,.tap,.ngc"
              className="hidden"
              onChange={(event) => {
                onPickFile(event.target.files?.[0]);
                event.target.value = '';
              }}
            />
          </div>

          <div ref={viewerRef} className="flex-1 relative min-h-0 border border-cyan-400/10">
            {path ? (
              lifted || drag ? (
                <>
                  <div
                    className="absolute inset-0"
                    onPointerDown={() => {
                      if (!dragRef.current) setLifted(false);
                    }}
                  >
                    <ToolpathView path={path} interactive={false} showGrid showPath={false} />
                  </div>
                  <motion.div
                    className="absolute z-10"
                    initial={false}
                    animate={
                      drag
                        ? { left: drag.x, top: drag.y, width: 230, height: 230, x: '-50%', y: '-58%' }
                        : { left: '50%', top: '42%', width: 250, height: 250, x: '-50%', y: '-50%' }
                    }
                    transition={drag ? { duration: 0 } : { type: 'spring', stiffness: 280, damping: 28 }}
                    style={{
                      position: drag ? 'fixed' : 'absolute',
                      pointerEvents: drag ? 'none' : 'auto',
                      zIndex: drag ? 80 : 10,
                      cursor: 'grab',
                      filter: `drop-shadow(0 22px 28px rgba(0,0,0,0.6)) drop-shadow(0 0 16px ${ACCENT_DIM}0.45))`,
                      touchAction: 'none',
                    }}
                    onPointerDownCapture={onPathPointerDown}
                  >
                    <ToolpathView path={path} interactive={false} showPath />
                  </motion.div>
                </>
              ) : (
                <div
                  className="absolute inset-0"
                  style={{ touchAction: 'none' }}
                  onPointerMove={(event) => {
                    event.currentTarget.style.cursor = inGrabZone(event.clientX, event.clientY) ? 'grab' : 'default';
                  }}
                  onPointerDownCapture={onPathPointerDown}
                >
                  <ToolpathView path={path} interactive showGrid showPath />
                </div>
              )
            ) : (
              <CncConsole
                machine={selectedMachine}
                links={links}
                onAssign={assign}
                onForget={forget}
              />
            )}
          </div>
        </div>

        <div className="w-96 shrink-0 flex flex-col border-l" style={{ borderColor: `${ACCENT_DIM}0.12)` }}>
          <div className="px-4 py-3 border-b shrink-0" style={{ borderColor: `${ACCENT_DIM}0.12)` }}>
            <span className="font-mono text-[10px] uppercase tracking-[0.35em]" style={{ color: ACCENT }}>
              Machines Available
            </span>
            <span className="block font-mono text-[8px] uppercase tracking-[0.25em] text-white/25 mt-0.5">
              {CNC_MACHINES.length} units online · drag to cycle
            </span>
          </div>
          <div
            className="flex-1 relative overflow-hidden select-none"
            style={{ touchAction: 'none' }}
            onPointerDown={onRailPointerDown}
            onPointerMove={onRailPointerMove}
            onPointerUp={onRailPointerUp}
            onPointerCancel={onRailPointerUp}
            onWheel={onRailWheel}
          >
            <div
              className="absolute inset-0 pointer-events-none z-[5]"
              style={{ background: 'linear-gradient(180deg, #020814 0%, transparent 22%, transparent 78%, #020814 100%)' }}
            />
            <div
              data-machine-id={selectedMachine.id}
              onClick={() => {
                if (ignoreMachineClick.current || railScrolled.current || job || !path) return;
                showMachine();
              }}
              className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full"
              style={{
                width: WHEEL_SPACING + 60,
                height: WHEEL_SPACING + 60,
                border: `1.5px solid ${hoverId === selectedMachine.id ? ACCENT : `${ACCENT_DIM}0.4)`}`,
                boxShadow: hoverId === selectedMachine.id
                  ? `0 0 40px ${ACCENT_DIM}0.5), inset 0 0 40px ${ACCENT_DIM}0.15)`
                  : `0 0 24px ${ACCENT_DIM}0.15), inset 0 0 24px ${ACCENT_DIM}0.06)`,
                transition: 'border-color 0.2s, box-shadow 0.2s',
              }}
            >
              <svg viewBox="0 0 100 100" className="absolute -inset-2 w-[calc(100%+16px)] h-[calc(100%+16px)] animate-[spin_30s_linear_infinite]">
                {Array.from({ length: 8 }, (_, i) => (
                  <rect key={i} x="49.6" y="0.5" width="0.8" height="4" fill={ACCENT} opacity="0.5" transform={`rotate(${i * 45} 50 50)`} />
                ))}
              </svg>
              {hoverId === selectedMachine.id && (
                <span
                  className="absolute -top-6 left-1/2 -translate-x-1/2 font-mono text-[9px] uppercase tracking-[0.3em] animate-pulse whitespace-nowrap"
                  style={{ color: ACCENT }}
                >
                  ⌁ Drop Here
                </span>
              )}
            </div>
            {Array.from({ length: 7 }, (_, n) => Math.floor(wheelOffset) - 3 + n).map((slot) => {
              const machine = CNC_MACHINES[wrapIdx(slot)];
              const y = (slot - wheelOffset) * WHEEL_SPACING;
              const distance = Math.abs(slot - wheelOffset);
              const isCenter = slot === selectedIndex;
              const scale = distance < 1 ? 1.18 - 0.4 * distance : Math.max(0.66, 0.78 - 0.08 * (distance - 1));
              const opacity = Math.max(0, 1 - distance * 0.34);
              const hot = hoverId === machine.id;
              return (
                <div
                  key={slot}
                  data-machine-id={machine.id}
                  onClick={() => {
                    if (ignoreMachineClick.current || railScrolled.current || job) return;
                    if (path) showMachine(isCenter ? undefined : slot);
                    else if (!isCenter) { sfx('click', 0.3); snapWheel(slot); }
                  }}
                  className="absolute left-1/2 top-1/2 flex flex-col items-center"
                  style={{
                    transform: `translate(-50%, calc(-50% + ${y}px)) scale(${scale})`,
                    opacity,
                    cursor: path && !job ? 'pointer' : 'grab',
                    zIndex: isCenter ? 4 : 3,
                  }}
                >
                  <div className="relative">
                    {links[machine.id] && (
                      <span
                        className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full"
                        style={{ background: ACCENT, boxShadow: `0 0 8px ${ACCENT}` }}
                      />
                    )}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={machine.img}
                      alt={machine.name}
                      data-machine-id={machine.id}
                      className="h-36 object-contain pointer-events-none"
                      style={{
                        filter: isCenter || hot
                          ? `drop-shadow(0 0 26px ${ACCENT_DIM}0.5))`
                          : 'drop-shadow(0 4px 12px rgba(0,0,0,0.6)) saturate(0.6)',
                        transition: 'filter 0.25s',
                      }}
                      draggable={false}
                    />
                  </div>
                  <div
                    className="font-mono text-[11px] uppercase tracking-[0.2em] mt-2 transition-colors"
                    style={{ color: isCenter || hot ? ACCENT : 'rgba(255,255,255,0.55)' }}
                  >
                    {machine.name}
                  </div>
                  <div className="font-mono text-[8px] uppercase tracking-[0.2em] text-white/30">{machine.type}</div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <style>{`
        @keyframes cnc-pulse {
          0%, 100% { transform: scale(1); }
          50% { transform: scale(1.04); }
        }
      `}</style>
    </motion.div>
  );
}
