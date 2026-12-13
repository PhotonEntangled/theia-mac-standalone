'use client';

import { useState } from 'react';
import { PrinterCamera } from '../../printers/PrinterCamera';
import { formatRemaining, matchPrinter, stateLabel, stateRgb, usePrinters } from '../../../lib/printers/client';

/**
 * A printer's camera, live, on the home screen. The picture is the widget:
 * it runs edge to edge, with the printer's name and what it is doing laid
 * over the bottom corner.
 */
export function PrinterCameraWidget({ config }: { config?: Record<string, unknown> }) {
  const { printers, loaded } = usePrinters(5000);
  const [live, setLive] = useState(false);

  const wantedId = typeof config?.printer_id === 'string' ? config.printer_id : '';
  const wantedName = typeof config?.printer_name === 'string' ? config.printer_name : '';
  const printer = printers.find((p) => p.id === wantedId) ?? matchPrinter(printers, wantedName);

  if (!printer) {
    return (
      <div className="flex h-full items-center justify-center bg-black px-5 text-center">
        <p className="text-[12px] leading-snug text-white/55">
          {!loaded ? 'Finding the printer…' : wantedName ? `No printer called “${wantedName}” is connected.` : 'No printer is connected yet. Add one on the 3D Printers page.'}
        </p>
      </div>
    );
  }

  const rgb = stateRgb(printer.state);
  const remaining = formatRemaining(printer.remainingSecs);
  const working = printer.state === 'printing' || printer.state === 'paused';

  return (
    <div className="relative h-full w-full overflow-hidden bg-black">
      <PrinterCamera printerId={printer.id} fit="cover" onLive={setLive} />

      <div className="pointer-events-none absolute inset-x-0 bottom-0 px-3 pb-2.5 pt-8" style={{ background: 'linear-gradient(to top, rgba(0,0,0,0.78), transparent)' }}>
        <div className="flex items-end gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              {live && <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-red-500" style={{ boxShadow: '0 0 6px #ef4444' }} />}
              <span className="hud-font truncate text-[13px] font-semibold text-white">{printer.name}</span>
            </div>
            <div className="mt-0.5 truncate text-[11.5px]" style={{ color: `rgb(${rgb})` }}>
              {stateLabel(printer)}
              {working && printer.job ? <span className="text-white/55"> · {printer.job}</span> : null}
            </div>
          </div>
          {working && printer.progress !== undefined && (
            <div className="shrink-0 text-right">
              <div className="hud-num text-[20px] leading-none text-white">{Math.round(printer.progress)}<span className="text-[11px] text-white/60">%</span></div>
              {remaining && <div className="hud-num mt-0.5 text-[10.5px] text-white/60">{remaining} left</div>}
            </div>
          )}
        </div>
        {working && printer.progress !== undefined && (
          <div className="mt-1.5 h-[3px] overflow-hidden rounded-full bg-white/15">
            <div className="h-full rounded-full transition-[width] duration-500" style={{ width: `${Math.min(100, Math.max(0, printer.progress))}%`, background: `rgb(${rgb})` }} />
          </div>
        )}
      </div>
    </div>
  );
}
