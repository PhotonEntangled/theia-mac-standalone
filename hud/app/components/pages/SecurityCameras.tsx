'use client';

import { useEffect, useRef, useState } from 'react';
import { sfx } from '../../lib/sfx';
import {
  attachPreview,
  flipCamera,
  resumeSharing,
  selectCamera,
  setMotionSensitivity,
  startSharing,
  stopSharing,
  useSecurityCameraShare,
  type VideoInput,
} from '../../lib/securityCameraShare';

const FRAME_MS = 500;

export type SecurityCameraInfo = {
  id: string;
  name: string;
  live: boolean;
  updatedAt: number;
  motionAt?: number;
  mine: boolean;
  sensitivity?: number;
};

async function fetchCameras(publisher: string): Promise<SecurityCameraInfo[]> {
  const res = await fetch(`/api/security/cameras?publisher=${encodeURIComponent(publisher)}`, { cache: 'no-store' });
  if (!res.ok) return [];
  const data = (await res.json()) as { cameras?: SecurityCameraInfo[] };
  return Array.isArray(data.cameras) ? data.cameras : [];
}

function publisherId(): string {
  const existing = localStorage.getItem('jarvis.security.publisher');
  if (existing && /^[0-9a-f-]{16,80}$/i.test(existing)) return existing;
  const id = crypto.randomUUID();
  localStorage.setItem('jarvis.security.publisher', id);
  return id;
}

export function SecurityCameras() {
  const share = useSecurityCameraShare();
  const [cameras, setCameras] = useState<SecurityCameraInfo[]>([]);
  const [name, setName] = useState(share.name);

  useEffect(() => {
    if (share.sharing) setName(share.name);
  }, [share.sharing, share.name]);

  useEffect(() => {
    let alive = true;
    const tick = () => {
      void fetchCameras(publisherId()).then((next) => {
        if (alive) setCameras(next);
      }).catch(() => {});
    };
    tick();
    const timer = window.setInterval(tick, 1500);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  const sharing = share.sharing;

  return (
    <div className="relative flex h-full min-h-0 flex-col"
      style={{
        clipPath: 'polygon(0 0, calc(100% - 16px) 0, 100% 16px, 100% 100%, 16px 100%, 0 calc(100% - 16px))',
        background: 'rgba(34,211,238,0.03)',
        border: '1px solid rgba(34,211,238,0.22)',
        boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.06), 0 0 24px rgba(34,211,238,0.04)',
      }}>
      <div className="absolute top-0 left-0 right-0 h-px" style={{ background: 'linear-gradient(90deg, transparent, rgba(34,211,238,0.6), transparent)' }} />
      <div className="flex items-center justify-between gap-3 border-b px-4 py-2.5" style={{ borderColor: 'rgba(34,211,238,0.1)' }}>
        <div className="flex items-center gap-2">
          <div className="h-4 w-1 rounded-sm" style={{ background: 'rgba(34,211,238,0.7)' }} />
          <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-white/90">Cameras</span>
        </div>
        <span className="font-mono text-[8px] uppercase tracking-widest text-white/35">
          {cameras.filter((cam) => cam.live).length} live
        </span>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
        <form className="flex shrink-0 flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (share.busy) return;
            sfx('select', 0.4);
            if (sharing) stopSharing();
            else if (share.saved) void resumeSharing();
            else void startSharing(name);
          }}>
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            disabled={sharing || share.busy}
            maxLength={40}
            placeholder="Name this camera"
            className="min-w-[12rem] flex-1 bg-transparent px-3 py-2 font-mono text-[11px] text-white/80 outline-none placeholder:text-white/25"
            style={{ border: '1px solid rgba(34,211,238,0.2)', background: 'rgba(0,0,0,0.25)' }}
          />
          <button
            type="submit"
            disabled={share.busy}
            className="shrink-0 px-3 py-2 font-mono text-[9px] uppercase tracking-wider transition-all disabled:opacity-40"
            style={{
              background: sharing ? 'rgba(248,113,113,0.12)' : 'rgba(34,211,238,0.12)',
              border: `1px solid ${sharing ? 'rgba(248,113,113,0.4)' : 'rgba(34,211,238,0.4)'}`,
              color: sharing ? '#f87171' : '#22d3ee',
            }}>
            {share.busy ? 'Starting' : sharing ? 'Remove camera' : share.saved ? 'Resume' : 'Add this camera'}
          </button>
          {share.saved && !sharing && (
            <button
              type="button"
              onClick={() => stopSharing()}
              disabled={share.busy}
              className="shrink-0 px-3 py-2 font-mono text-[9px] uppercase tracking-wider text-white/45"
              style={{ border: '1px solid rgba(255,255,255,0.12)' }}>
              Remove
            </button>
          )}
          {sharing && (
            <button
              type="button"
              onClick={() => { sfx('select', 0.35); flipCamera(); }}
              disabled={share.busy}
              className="shrink-0 px-3 py-2 font-mono text-[9px] uppercase tracking-wider transition-all disabled:opacity-40"
              style={{ background: 'rgba(34,211,238,0.08)', border: '1px solid rgba(34,211,238,0.35)', color: '#22d3ee' }}>
              Flip
            </button>
          )}
          {sharing && share.inputs.length > 1 && share.inputs.map((cam) => (
            <CameraChoice key={cam.deviceId} cam={cam} active={cam.deviceId === share.activeDeviceId} busy={share.busy} />
          ))}
        </form>
        {share.error && (
          <p className="font-mono text-[10px] leading-relaxed text-red-400/80">{share.error}</p>
        )}
        <p className="font-mono text-[9px] uppercase tracking-widest text-white/25">
          {sharing
            ? 'This camera stays on while Jarvis is open here, even after you leave this page.'
            : 'Adds this device as a camera. It keeps running on any Jarvis page until you remove it.'}
        </p>

        {cameras.length === 0 ? (
          <div className="flex flex-1 items-center justify-center">
            <div className="text-center">
              <div className="mb-2 text-3xl opacity-20">📷</div>
              <div className="font-mono text-[10px] uppercase tracking-widest text-white/40">No cameras yet</div>
              {/* The step that fixes it, where the eye already is (A118). Same action as the form above. */}
              <button
                type="button"
                disabled={share.busy}
                onClick={() => {
                  sfx('select', 0.4);
                  if (share.saved) void resumeSharing();
                  else void startSharing(name);
                }}
                className="mt-3 rounded-lg px-3 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-white/15 disabled:opacity-40"
                style={{
                  background: 'linear-gradient(180deg, rgba(255,255,255,0.12), rgba(255,255,255,0.05))',
                  boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.22), inset 0 1px 0 rgba(255,255,255,0.18)',
                  backdropFilter: 'blur(14px) saturate(140%)',
                  WebkitBackdropFilter: 'blur(14px) saturate(140%)',
                }}
              >
                {share.busy ? 'Starting' : share.saved ? 'Resume this camera' : 'Add this camera'}
              </button>
            </div>
          </div>
        ) : (
          <div className={`grid content-start gap-3 overflow-y-auto scrollbar-hide ${cameras.length === 1 ? 'grid-cols-1' : 'grid-cols-2'}`}>
            {cameras.map((cam) => (
              <CameraTile
                key={cam.id}
                camera={cam}
                attachVideo={cam.mine && sharing ? attachPreview : undefined}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function CameraChoice({ cam, active, busy }: { cam: VideoInput; active: boolean; busy: boolean }) {
  return (
    <button
      type="button"
      onClick={() => void selectCamera({ deviceId: cam.deviceId, facingMode: cam.facing ?? undefined })}
      disabled={busy || active}
      className="shrink-0 px-3 py-2 font-mono text-[9px] uppercase tracking-wider transition-all disabled:opacity-100"
      style={{
        background: active ? 'rgba(34,211,238,0.16)' : 'rgba(255,255,255,0.03)',
        border: `1px solid ${active ? 'rgba(34,211,238,0.55)' : 'rgba(255,255,255,0.12)'}`,
        color: active ? '#22d3ee' : 'rgba(255,255,255,0.55)',
      }}>
      {cam.label}
    </button>
  );
}

function CameraTile({
  camera,
  attachVideo,
}: {
  camera: SecurityCameraInfo;
  attachVideo?: (node: HTMLVideoElement | null) => void;
}) {
  const [src, setSrc] = useState('');
  const srcRef = useRef('');

  useEffect(() => {
    if (attachVideo) return;
    let alive = true;
    let timer = 0;
    const tick = async () => {
      try {
        const res = await fetch(`/api/security/cameras/frame?id=${encodeURIComponent(camera.id)}`, { cache: 'no-store' });
        if (res.ok && alive) {
          const blob = await res.blob();
          const url = URL.createObjectURL(blob);
          if (srcRef.current) URL.revokeObjectURL(srcRef.current);
          srcRef.current = url;
          setSrc(url);
        }
      } catch {
        /* keep the last frame */
      }
      if (alive) timer = window.setTimeout(() => void tick(), FRAME_MS);
    };
    void tick();
    return () => {
      alive = false;
      window.clearTimeout(timer);
      if (srcRef.current) URL.revokeObjectURL(srcRef.current);
      srcRef.current = '';
    };
  }, [camera.id, attachVideo]);

  const local = Boolean(attachVideo);
  const moving = (camera.motionAt ?? 0) > 0 && Date.now() - (camera.motionAt ?? 0) < 4000;

  return (
    <div>
      <div className="relative aspect-video overflow-hidden bg-black"
        style={{ border: `1px solid ${(camera.live || local) ? 'rgba(248,113,113,0.35)' : 'rgba(255,255,255,0.08)'}` }}>
        {attachVideo ? (
          <video ref={attachVideo} muted playsInline autoPlay className="absolute inset-0 h-full w-full object-contain" />
        ) : src ? (
          <img src={src} alt="" className="absolute inset-0 h-full w-full object-contain" />
        ) : (
          <div className="flex h-full items-center justify-center">
            <span className="font-mono text-[9px] uppercase tracking-widest text-white/25">
              {camera.live ? 'Waiting for picture' : 'No signal'}
            </span>
          </div>
        )}
        <div className="pointer-events-none absolute inset-0">
          <div className="absolute left-2 top-1.5 flex items-center gap-1.5">
            <span className={`h-1.5 w-1.5 rounded-full ${(camera.live || local) ? 'animate-pulse bg-red-500' : 'bg-white/30'}`}
              style={(camera.live || local) ? { boxShadow: '0 0 6px #ef4444' } : undefined} />
            <span className="font-mono text-[9px] font-bold tracking-widest" style={{ color: (camera.live || local) ? '#f87171' : 'rgba(255,255,255,0.35)' }}>
              {(camera.live || local) ? 'LIVE' : 'NO SIGNAL'}
            </span>
            {moving && (
              <span className="font-mono text-[9px] font-bold tracking-widest text-amber-300">MOTION</span>
            )}
          </div>
          <div className="absolute bottom-1.5 left-2 right-2 flex items-center justify-between gap-2">
            <span className="truncate font-mono text-[8px] uppercase tracking-widest text-white/70">{camera.name}</span>
            {camera.mine && (
              <span className="shrink-0 font-mono text-[8px] uppercase tracking-widest text-cyan-300/80">This device</span>
            )}
          </div>
        </div>
      </div>
      <MotionSlider camera={camera} />
    </div>
  );
}

function sensitivityLabel(value: number): string {
  if (value <= 33) return 'Low';
  if (value <= 66) return 'Medium';
  return 'High';
}

function MotionSlider({ camera }: { camera: SecurityCameraInfo }) {
  const [value, setValue] = useState(camera.sensitivity ?? 20);
  const touched = useRef(0);
  const timer = useRef(0);

  useEffect(() => {
    if (Date.now() - touched.current < 1500) return;
    setValue(camera.sensitivity ?? 20);
  }, [camera.sensitivity]);

  return (
    <label className="mt-2 flex items-center gap-3">
      <span className="shrink-0 font-mono text-[9px] uppercase tracking-widest text-white/35">Motion</span>
      <input
        type="range"
        min={0}
        max={100}
        value={value}
        onChange={(event) => {
          const next = Number(event.target.value);
          touched.current = Date.now();
          setValue(next);
          if (camera.mine) setMotionSensitivity(next);
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => {
            void fetch('/api/security/cameras/sensitivity', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ id: camera.id, sensitivity: next }),
            }).catch(() => {});
          }, 180);
        }}
        className="h-1 flex-1 accent-cyan-400"
        aria-label={`Motion sensitivity for ${camera.name}`}
      />
      <span className="w-16 shrink-0 text-right font-mono text-[9px] uppercase tracking-widest text-white/45">
        {sensitivityLabel(value)}
      </span>
    </label>
  );
}
