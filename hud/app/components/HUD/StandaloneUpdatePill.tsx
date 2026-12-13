'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

interface UpdateStatus {
  state?: 'idle' | 'updating' | 'done' | 'error';
  message?: string;
}

interface SelfUpdatePayload {
  ok: boolean;
  enabled: boolean;
  localVersion?: string;
  remoteVersion?: string | null;
  updateAvailable?: boolean;
  remoteNotes?: string;
  repoUnpublished?: boolean;
  status?: UpdateStatus;
}

export function StandaloneUpdatePill() {
  const [info, setInfo] = useState<SelfUpdatePayload | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const wasUpdatingRef = useRef(false);
  const startVersionRef = useRef<string | null>(null);

  const check = useCallback(async (manual = false) => {
    try {
      const res = await fetch('/api/aletheia/self-update', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as SelfUpdatePayload;
      setInfo(data);

      if (data.status?.state === 'updating') {
        wasUpdatingRef.current = true;
      } else if (
        wasUpdatingRef.current &&
        (data.status?.state === 'done' ||
          (startVersionRef.current && data.localVersion && data.localVersion !== startVersionRef.current))
      ) {
        wasUpdatingRef.current = false;
        window.location.reload();
        return;
      }

      if (manual && !data.updateAvailable && data.status?.state !== 'updating') {
        const msg = data.repoUnpublished
          ? 'CHANNEL PENDING'
          : data.status?.state === 'error'
            ? 'ERROR'
            : 'UP TO DATE';
        setFlash(msg);
        window.setTimeout(() => setFlash(null), 2600);
      }
    } catch {
      /* server may be restarting mid-update */
    }
  }, []);

  useEffect(() => {
    void check(false);
    const id = window.setInterval(() => void check(false), 30 * 60_000);
    return () => window.clearInterval(id);
  }, [check]);

  const updating = starting || info?.status?.state === 'updating';

  useEffect(() => {
    if (!updating) return;
    wasUpdatingRef.current = true;
    const poll = window.setInterval(() => void check(false), 3000);
    return () => window.clearInterval(poll);
  }, [updating, check]);

  if (!info?.enabled) return null;

  const handleClick = async () => {
    if (updating) return;
    if (info.updateAvailable) {
      setStarting(true);
      startVersionRef.current = info.localVersion ?? null;
      wasUpdatingRef.current = true;
      try {
        await fetch('/api/aletheia/self-update', { method: 'POST' });
        await check(false);
      } catch {
        setStarting(false);
      }
      return;
    }
    await check(true);
  };

  let label = `v${info.localVersion ?? '1.0.0'} · UPDATE`;
  let title = 'Check for THEIA updates';
  let bg = 'rgba(148,163,184,0.10)';
  let border = 'rgba(148,163,184,0.32)';
  let color = '#cbd5e1';

  if (updating) {
    label = 'UPDATING...';
    title = info.status?.message || 'Downloading update and rebuilding THEIA...';
    bg = 'rgba(34,211,238,0.14)';
    border = 'rgba(34,211,238,0.45)';
    color = '#67e8f9';
  } else if (info.updateAvailable && info.remoteVersion) {
    label = `UPDATE v${info.remoteVersion}`;
    title = `Click to install v${info.remoteVersion}${info.remoteNotes ? ` (${info.remoteNotes})` : ''} — your API keys and Vault notes stay untouched`;
    bg = 'rgba(245,158,11,0.16)';
    border = 'rgba(251,191,36,0.55)';
    color = '#fde68a';
  } else if (flash) {
    label = flash;
    if (flash === 'ERROR') {
      title = info.status?.message || 'Update failed — check logs/update.log';
      bg = 'rgba(239,68,68,0.14)';
      border = 'rgba(248,113,113,0.45)';
      color = '#fca5a5';
    }
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={updating}
      className={`jv-no-drag rounded px-2 py-0.5 font-mono text-[9.5px] tracking-[0.12em] transition hover:brightness-125 ${updating ? 'animate-pulse' : ''}`}
      style={{ background: bg, border: `1px solid ${border}`, color }}
      title={title}
    >
      {label}
    </button>
  );
}
