'use client';
import { motion } from 'framer-motion';
import { formatRemaining, matchPrinter, sendPrinterCommand, stateLabel, usePrinters } from '../../../lib/printers/client';
import { PrinterArt } from '../../printers/PrinterArt';
import { stateRgb } from '../../../lib/printers/client';
import type { PrinterView } from '../../../lib/printers/types';

function stateColor(state: PrinterView['state']): string {
  switch (state) {
    case 'printing': return 'rgb(var(--accent-rgb))';
    case 'paused':   return 'var(--hud-amber)';
    case 'failed':   return 'var(--hud-red)';
    case 'finished': return 'var(--hud-ink)';
    default:         return 'var(--hud-ink-faint)';
  }
}

export function PrinterWidget({ config }: { config?: Record<string, unknown> }) {
  const { printers, loaded, refresh } = usePrinters(4000);
  const targetName = config?.printer_name as string | undefined;

  const sendCmd = async (id: string, command: 'pause' | 'resume' | 'stop') => {
    await sendPrinterCommand(id, command);
    setTimeout(refresh, 500);
  };

  // One printer if a name was asked for, otherwise all of them.
  const target = targetName ? matchPrinter(printers, targetName) : null;
  const displayPrinters = targetName ? (target ? [target] : []) : printers;

  if (!displayPrinters.length) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-2">
        <p className="font-mono text-[10px] text-white/25">
          {!loaded ? 'Reading printers…' : printers.length === 0 ? 'No printers connected' : `Printer "${targetName}" not found`}
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col">
      {displayPrinters.map((printer, idx) => {
        const color = stateColor(printer.state);
        const isActive = printer.state === 'printing' || printer.state === 'paused';
        const paused = printer.state === 'paused';
        const pct = Math.round(printer.progress ?? 0);
        const left = formatRemaining(printer.remainingSecs);

        return (
          <div
            key={printer.id}
            className="py-1"
            style={idx > 0 ? { borderTop: '1px solid rgba(var(--accent-rgb),0.12)', marginTop: 10, paddingTop: 12 } : undefined}
          >
            {/* Header: machine, state, and the big number */}
            <div className="flex items-center gap-3">
              <PrinterArt printer={printer} rgb={stateRgb(printer.state)} size={40} />
              <div className="min-w-0 flex-1">
                <div className="hud-font truncate text-[13px] font-semibold" style={{ color: 'var(--hud-ink)' }}>{printer.name}</div>
                <div className="text-[11.5px]" style={{ color }}>{stateLabel(printer)}</div>
              </div>
              {(isActive || pct > 0) && (
                <div className="text-right">
                  <div className="hud-num text-[24px] leading-none" style={{ color: 'var(--hud-ink)' }}>{pct}<span className="text-[12px]" style={{ color: 'var(--hud-ink-dim)' }}>%</span></div>
                  {left && <div className="hud-num mt-0.5 text-[11px]" style={{ color: 'var(--hud-ink-dim)' }}>{left} left</div>}
                </div>
              )}
            </div>

            {printer.job && <p className="mt-2 truncate text-[12px]" style={{ color: 'var(--hud-ink-dim)' }} title={printer.job}>{printer.job}</p>}

            {(isActive || pct > 0) && (
              <div className="relative mt-2 h-[4px] overflow-hidden" style={{ background: 'rgba(255,255,255,0.08)' }}>
                <motion.div
                  className="absolute inset-y-0 left-0"
                  style={{ background: color, boxShadow: '0 0 10px rgba(var(--accent-rgb),0.5)' }}
                  initial={{ width: 0 }} animate={{ width: `${pct}%` }} transition={{ duration: 0.5 }}
                />
              </div>
            )}

            {/* Temps as plain readouts, no boxes */}
            <div className="mt-2.5 flex items-center gap-5 text-[12px]">
              {[{ label: 'Nozzle', val: printer.nozzle, target: printer.nozzleTarget }, { label: 'Bed', val: printer.bed, target: printer.bedTarget }].map(({ label, val, target: goal }) => (
                <span key={label} className="flex items-baseline gap-1.5">
                  <span style={{ color: 'var(--hud-ink-dim)' }}>{label}</span>
                  <span className="hud-num" style={{ color: 'var(--hud-ink)' }}>{val != null ? `${Math.round(val)}°` : '—'}</span>
                  {goal != null && <span className="hud-num text-[10.5px]" style={{ color: 'var(--hud-ink-faint)' }}>/{Math.round(goal)}°</span>}
                </span>
              ))}
              {isActive && printer.controllable && (
                <span className="ml-auto flex gap-1">
                  <button
                    type="button"
                    className="hud-iconbtn"
                    aria-label={paused ? 'Resume print' : 'Pause print'}
                    title={paused ? 'Resume' : 'Pause'}
                    onClick={() => sendCmd(printer.id, paused ? 'resume' : 'pause')}
                  >
                    {paused
                      ? <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4l13 8-13 8z" /></svg>
                      : <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M6 4h4v16H6zM14 4h4v16h-4z" /></svg>}
                  </button>
                  <button
                    type="button"
                    className="hud-iconbtn danger"
                    aria-label="Stop print"
                    title="Stop"
                    onClick={() => sendCmd(printer.id, 'stop')}
                  >
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M5 5h14v14H5z" /></svg>
                  </button>
                </span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
