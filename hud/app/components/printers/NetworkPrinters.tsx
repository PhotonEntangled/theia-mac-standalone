'use client';

import { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { CameraPanel, CameraToggle } from './CameraPanel';
import { PrinterArt } from './PrinterArt';
import { BRAND_NAMES, formatRemaining, sendPrinterCommand, stateLabel, stateRgb } from '../../lib/printers/client';
import type { FoundPrinter, PrinterView } from '../../lib/printers/types';

/**
 * "On your network": printers that are not Bambu Lab's. Creality, Elegoo and
 * Klipper printers are found by scanning the local network or by typing an
 * address, and then sit beside the Bambu printers with the same controls.
 */

const FIELD = 'min-w-0 rounded-md bg-black/30 px-3 py-2 font-mono text-xs text-white placeholder-white/25 focus:outline-none';
const FIELD_STYLE = { border: '1px solid rgba(34,211,238,0.3)' } as const;
const BUTTON = 'rounded-md px-3.5 py-2 font-mono text-xs font-semibold uppercase tracking-wider transition-all hover:brightness-125 disabled:opacity-40';
const BUTTON_STYLE = { background: 'rgba(34,211,238,0.12)', border: '1px solid rgba(34,211,238,0.4)', color: '#22d3ee' } as const;

async function addPrinter(body: Record<string, unknown>): Promise<{ ok: true; note?: string } | { ok: false; error: string; needsAccessCode?: boolean; found?: FoundPrinter }> {
  const res = await fetch('/api/printers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as { error?: string; note?: string; needsAccessCode?: boolean; found?: FoundPrinter };
  if (res.ok) return { ok: true, note: data.note };
  return { ok: false, error: data.error ?? 'The printer could not be added.', needsAccessCode: data.needsAccessCode, found: data.found };
}

function LanCard({ printer, onChanged }: { printer: PrinterView; onChanged: () => void }) {
  const [camera, setCamera] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [error, setError] = useState('');
  const rgb = stateRgb(printer.state);
  const color = `rgb(${rgb})`;
  const active = printer.state === 'printing' || printer.state === 'paused';
  const paused = printer.state === 'paused';
  const pct = Math.round(printer.progress ?? 0);
  const remaining = formatRemaining(printer.remainingSecs);

  const command = async (cmd: 'pause' | 'resume' | 'stop') => {
    setError('');
    const problem = await sendPrinterCommand(printer.id, cmd);
    if (problem) setError(problem);
    setTimeout(onChanged, 600);
  };

  const remove = async () => {
    await fetch(`/api/printers?id=${encodeURIComponent(printer.id)}`, { method: 'DELETE' });
    onChanged();
  };

  return (
    <motion.div
      layout
      className="relative flex flex-col"
      style={{ background: `rgba(${rgb},0.05)`, border: `1px solid rgba(${rgb},0.3)`, borderRadius: 12, overflow: 'hidden', boxShadow: `0 0 24px rgba(${rgb},0.12)` }}
    >
      <div className="absolute left-0 right-0 top-0 h-px" style={{ background: `rgba(${rgb},0.6)` }} />
      <div className="p-5">
        <div className="flex items-start gap-4">
          <PrinterArt printer={printer} rgb={rgb} size={112} />
          <div className="min-w-0 flex-1">
            <div className="mb-1 flex items-center gap-2">
              <h3 className="truncate text-lg font-bold text-white">{printer.name}</h3>
              <div className="flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5" style={{ background: `rgba(${rgb},0.12)`, border: `1px solid rgba(${rgb},0.3)` }}>
                <div className={`h-1.5 w-1.5 rounded-full ${printer.state === 'printing' ? 'animate-pulse' : ''}`} style={{ background: color, boxShadow: `0 0 4px ${color}` }} />
                <span className="font-mono text-[10px] font-semibold" style={{ color }}>{stateLabel(printer)}</span>
              </div>
            </div>
            <p className="mb-2 truncate font-mono text-[11px] text-white/35">
              {[BRAND_NAMES[printer.brand], printer.model && printer.model !== printer.name ? printer.model : null, printer.host].filter(Boolean).join(' · ')}
            </p>
            {printer.job && <p className="mb-2 truncate text-sm text-white/70">{printer.job}</p>}
            {(active || pct > 0) && (
              <div className="mb-1">
                <div className="mb-1 flex items-center justify-between">
                  <span className="font-mono text-[10px] text-white/40">Progress</span>
                  <span className="font-mono text-sm font-bold" style={{ color }}>{pct}%</span>
                </div>
                <div className="h-2 overflow-hidden rounded-full" style={{ background: 'rgba(255,255,255,0.06)' }}>
                  <motion.div className="h-full rounded-full" style={{ background: `linear-gradient(90deg, rgba(${rgb},0.6), ${color})` }} initial={{ width: 0 }} animate={{ width: `${pct}%` }} transition={{ duration: 0.5 }} />
                </div>
                {remaining && <p className="mt-1 font-mono text-[10px] text-white/30">~{remaining} remaining</p>}
              </div>
            )}
            {printer.state === 'offline' && (
              <p className="text-[12px] leading-snug text-white/45">Not answering. Check it is on and on this network.</p>
            )}
          </div>
        </div>

        {printer.brand !== 'camera' && (
          <div className="mt-4 grid grid-cols-3 gap-2">
            {[
              { label: 'Nozzle', actual: printer.nozzle, target: printer.nozzleTarget },
              { label: 'Bed', actual: printer.bed, target: printer.bedTarget },
              { label: 'Chamber', actual: printer.chamber, target: undefined },
            ].map(({ label, actual, target }) => (
              <div key={label} className="flex flex-col items-center rounded-lg py-2" style={{ background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.07)' }}>
                <span className="mb-0.5 font-mono text-[9px] uppercase tracking-wider text-white/35">{label}</span>
                <span className="font-mono text-base font-bold text-white">{actual != null ? `${Math.round(actual)}°` : '—'}</span>
                {target != null && <span className="font-mono text-[9px] text-white/25">/{Math.round(target)}°</span>}
              </div>
            ))}
          </div>
        )}

        <div className="mt-4 flex gap-2">
          <CameraToggle open={camera} onClick={() => setCamera((v) => !v)} />
          {active && printer.controllable && (
            <>
              <button type="button" onClick={() => command(paused ? 'resume' : 'pause')} className="flex flex-1 items-center justify-center gap-2 rounded-lg py-2 font-mono text-xs font-semibold uppercase tracking-wider transition-all hover:brightness-125" style={{ background: 'rgba(250,204,21,0.1)', border: '1px solid rgba(250,204,21,0.3)', color: '#facc15' }}>
                {paused ? 'Resume' : 'Pause'}
              </button>
              <button type="button" onClick={() => command('stop')} className="flex flex-1 items-center justify-center gap-2 rounded-lg py-2 font-mono text-xs font-semibold uppercase tracking-wider transition-all hover:brightness-125" style={{ background: 'rgba(248,113,113,0.1)', border: '1px solid rgba(248,113,113,0.3)', color: '#f87171' }}>
                Stop
              </button>
            </>
          )}
        </div>
        {error && <p className="mt-2 font-mono text-[11px] text-red-400">{error}</p>}

        {camera && <CameraPanel printer={printer} onChanged={onChanged} />}

        <div className="mt-3 flex justify-end">
          {confirmRemove ? (
            <span className="flex items-center gap-3 font-mono text-[10px] uppercase tracking-widest">
              <span className="text-white/40">Remove this printer?</span>
              <button type="button" onClick={remove} className="text-red-400 hover:text-red-300">Remove</button>
              <button type="button" onClick={() => setConfirmRemove(false)} className="text-white/40 hover:text-white/70">Keep</button>
            </span>
          ) : (
            <button type="button" onClick={() => setConfirmRemove(true)} className="font-mono text-[9px] uppercase tracking-widest text-white/25 transition-colors hover:text-red-400/70">Remove</button>
          )}
        </div>
      </div>
    </motion.div>
  );
}

function FoundRow({ found, onAdded }: { found: FoundPrinter; onAdded: () => void }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [added, setAdded] = useState(!!found.alreadyAdded);

  const add = async () => {
    setBusy(true);
    setError('');
    const result = await addPrinter({ ...found, accessCode: code.trim() || undefined });
    setBusy(false);
    if (!result.ok) { setError(result.error); return; }
    setAdded(true);
    onAdded();
  };

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg px-4 py-3" style={{ background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.08)' }}>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-semibold text-white">{found.name}</div>
        <div className="truncate font-mono text-[11px] text-white/40">{[BRAND_NAMES[found.brand], found.model && found.model !== found.name ? found.model : null, found.host].filter(Boolean).join(' · ')}</div>
        {found.note && <div className="mt-1 text-[11.5px] leading-snug text-amber-300/90">{found.note}</div>}
        {error && <div className="mt-1 font-mono text-[11px] text-red-400">{error}</div>}
      </div>
      {found.needsAccessCode && !added && (
        <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="Access code" className={`${FIELD} w-36`} style={FIELD_STYLE} />
      )}
      {added ? (
        <span className="font-mono text-[11px] uppercase tracking-wider text-emerald-400">Added</span>
      ) : (
        <button type="button" onClick={add} disabled={busy || (found.needsAccessCode && !code.trim())} className={BUTTON} style={BUTTON_STYLE}>
          {busy ? 'Adding…' : 'Add'}
        </button>
      )}
    </div>
  );
}

export function NetworkPrinters({ printers, onChanged }: { printers: PrinterView[]; onChanged: () => void }) {
  const [scanning, setScanning] = useState(false);
  const [found, setFound] = useState<FoundPrinter[] | null>(null);
  const [scanNote, setScanNote] = useState('');
  const [adding, setAdding] = useState(false);
  const [host, setHost] = useState('');
  const [cameraUrl, setCameraUrl] = useState('');
  const [accessCode, setAccessCode] = useState('');
  const [needsCode, setNeedsCode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const scan = async () => {
    if (scanning) return;
    setScanning(true);
    setScanNote('');
    setFound(null);
    try {
      const res = await fetch('/api/printers/scan', { method: 'POST' });
      const data = (await res.json()) as { found?: FoundPrinter[]; networks?: string[]; error?: string };
      if (!res.ok) { setScanNote(data.error ?? 'The scan could not run.'); return; }
      setFound(data.found ?? []);
      if (!data.networks?.length) setScanNote('This computer is not on a local network Jarvis can search.');
      else if (!data.found?.length) setScanNote(`Nothing answered on ${data.networks.join(', ')}. A printer on another network, or one that has to be set to LAN mode first, can still be added by its address.`);
    } catch {
      setScanNote('The scan could not run.');
    } finally {
      setScanning(false);
    }
  };

  const addByAddress = async () => {
    if (!host.trim() || busy) return;
    setBusy(true);
    setError('');
    const result = await addPrinter({ host: host.trim(), cameraUrl: cameraUrl.trim() || undefined, accessCode: accessCode.trim() || undefined });
    setBusy(false);
    if (!result.ok) {
      setNeedsCode(!!result.needsAccessCode);
      setError(result.error);
      return;
    }
    setHost(''); setCameraUrl(''); setAccessCode(''); setNeedsCode(false); setAdding(false);
    onChanged();
  };

  return (
    <section>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h2 className="font-mono text-xs font-semibold uppercase tracking-[0.2em] text-white/60">On your network</h2>
        <span className="font-mono text-[10px] text-white/25">Creality · Elegoo · Klipper</span>
        <div className="ml-auto flex gap-2">
          <button type="button" onClick={scan} disabled={scanning} className={BUTTON} style={BUTTON_STYLE}>
            {scanning ? 'Scanning…' : 'Scan network'}
          </button>
          <button type="button" onClick={() => { setAdding((v) => !v); setError(''); }} className={BUTTON} style={{ ...BUTTON_STYLE, background: adding ? 'rgba(34,211,238,0.22)' : 'transparent' }}>
            Add by address
          </button>
        </div>
      </div>

      <AnimatePresence initial={false}>
        {adding && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
            <div className="mb-4 rounded-lg p-4" style={{ background: 'rgba(34,211,238,0.04)', border: '1px solid rgba(34,211,238,0.2)' }}>
              <div className="flex flex-wrap items-end gap-3">
                <label className="flex min-w-[180px] flex-1 flex-col gap-1.5">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-white/45">Printer address</span>
                  <input value={host} onChange={(e) => setHost(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addByAddress()} placeholder="10.0.0.125" inputMode="decimal" className={FIELD} style={FIELD_STYLE} autoFocus />
                </label>
                <label className="flex min-w-[200px] flex-1 flex-col gap-1.5">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-white/45">Camera address (only if Jarvis cannot find it)</span>
                  <input value={cameraUrl} onChange={(e) => setCameraUrl(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addByAddress()} placeholder="10.0.0.125:8080/?action=stream" className={FIELD} style={FIELD_STYLE} />
                </label>
                {needsCode && (
                  <label className="flex w-40 flex-col gap-1.5">
                    <span className="font-mono text-[10px] uppercase tracking-wider text-white/45">Access code</span>
                    <input value={accessCode} onChange={(e) => setAccessCode(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addByAddress()} className={FIELD} style={FIELD_STYLE} />
                  </label>
                )}
                <button type="button" onClick={addByAddress} disabled={busy || !host.trim()} className={BUTTON} style={BUTTON_STYLE}>
                  {busy ? 'Looking…' : 'Add printer'}
                </button>
              </div>
              {error && <p className="mt-2 font-mono text-[11px] text-red-400">{error}</p>}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {(scanning || found || scanNote) && (
        <div className="mb-5 space-y-2">
          {scanning && (
            <div className="flex items-center gap-3 rounded-lg px-4 py-3" style={{ background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.08)' }}>
              <div className="h-4 w-4 animate-spin rounded-full border border-cyan-400/30 border-t-cyan-400" />
              <span className="font-mono text-xs text-white/55">Looking for printers on your network. This takes a few seconds.</span>
            </div>
          )}
          {found?.map((f) => <FoundRow key={`${f.brand}|${f.host}`} found={f} onAdded={onChanged} />)}
          {scanNote && <p className="px-1 text-[12px] leading-snug text-white/45">{scanNote}</p>}
        </div>
      )}

      {printers.length > 0 ? (
        <div className="grid gap-5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(360px, 1fr))' }}>
          {printers.map((p) => <LanCard key={p.id} printer={p} onChanged={onChanged} />)}
        </div>
      ) : (
        !scanning && !found && (
          <p className="rounded-lg px-4 py-5 text-[13px] leading-relaxed text-white/45" style={{ border: '1px dashed rgba(255,255,255,0.12)' }}>
            No printers added yet. Scan to find Creality, Elegoo and Klipper printers on this network, or add one by its address.
          </p>
        )
      )}
    </section>
  );
}
