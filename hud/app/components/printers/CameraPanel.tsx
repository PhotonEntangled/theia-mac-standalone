'use client';

import { useState } from 'react';
import { PrinterCamera } from './PrinterCamera';
import type { PrinterView } from '../../lib/printers/types';

/**
 * The camera inside a printer's card on the 3D Printers page: the live view,
 * a button to put it on the home screen, and, for a Bambu printer whose
 * address Jarvis could not read, a place to type it.
 */
export function CameraPanel({ printer, onChanged }: { printer: PrinterView; onChanged?: () => void }) {
  const [host, setHost] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  // Bumped when the address changes, so the camera starts over with it.
  const [version, setVersion] = useState(0);

  const saveHost = async () => {
    if (!host.trim() || saving) return;
    setSaving(true);
    setError('');
    try {
      const res = await fetch('/api/printers', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: printer.id, host: host.trim() }),
      });
      if (!res.ok) {
        setError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'That address could not be saved.');
        return;
      }
      setVersion((v) => v + 1);
      onChanged?.();
    } finally {
      setSaving(false);
    }
  };

  const toHome = () => {
    window.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { page: 'home' } }));
    window.dispatchEvent(new CustomEvent('jarvis:hud', {
      detail: { command: 'open', widget: 'printer-camera', title: printer.name, widget_config: { printer_id: printer.id, printer_name: printer.name } },
    }));
  };

  return (
    <div className="mt-4">
      <div className="relative overflow-hidden rounded-lg" style={{ aspectRatio: '16 / 9', border: '1px solid rgba(255,255,255,0.08)' }}>
        <PrinterCamera key={`${printer.id}|${version}|${printer.needsHost ? 'ask' : 'ok'}`} printerId={printer.id} />
        {printer.camera !== 'none' && (
          <button
            type="button"
            onClick={toHome}
            title="Show on the home screen"
            className="absolute right-2 top-2 rounded-md px-2 py-1 font-mono text-[10px] uppercase tracking-wider text-white/75 transition-colors hover:text-white"
            style={{ background: 'rgba(0,0,0,0.55)', border: '1px solid rgba(255,255,255,0.18)' }}
          >
            Pin to home
          </button>
        )}
      </div>

      {printer.needsHost && (
        <div className="mt-2 flex items-center gap-2">
          <input
            value={host}
            onChange={(e) => setHost(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && saveHost()}
            placeholder="Printer address, e.g. 192.168.1.50"
            inputMode="decimal"
            className="min-w-0 flex-1 rounded-md bg-black/30 px-3 py-2 font-mono text-xs text-white placeholder-white/25 focus:outline-none"
            style={{ border: '1px solid rgba(34,211,238,0.3)' }}
          />
          <button
            type="button"
            onClick={saveHost}
            disabled={saving || !host.trim()}
            className="rounded-md px-3 py-2 font-mono text-xs font-semibold uppercase tracking-wider text-cyan-300 transition-all disabled:opacity-40"
            style={{ background: 'rgba(34,211,238,0.12)', border: '1px solid rgba(34,211,238,0.4)' }}
          >
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      )}
      {error && <p className="mt-1.5 font-mono text-[11px] text-red-400">{error}</p>}
    </div>
  );
}

/** The button on a card that opens and closes its camera. */
export function CameraToggle({ open, onClick }: { open: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={open}
      className="flex flex-1 items-center justify-center gap-2 rounded-lg py-2 font-mono text-xs font-semibold uppercase tracking-wider transition-all hover:brightness-125"
      style={{
        background: open ? 'rgba(34,211,238,0.18)' : 'rgba(34,211,238,0.07)',
        border: `1px solid rgba(34,211,238,${open ? 0.55 : 0.25})`,
        color: '#22d3ee',
      }}
    >
      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
        <path d="M3 8a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8zM16 10.5l5-3v9l-5-3" />
      </svg>
      {open ? 'Hide camera' : 'Camera'}
    </button>
  );
}
