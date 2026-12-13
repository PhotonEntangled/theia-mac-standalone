import { createPortal } from 'react-dom';
import { Minus, Plus } from 'lucide-react';
import type { ReactNode } from 'react';

const buttonClass = 'grid min-h-9 min-w-7 place-items-center rounded text-[#cbd5e1] hover:bg-[#1e222d] disabled:opacity-40';

interface ReaderZoomProps {
  slot?: HTMLElement | null;
  percent: number;
  onDecrease: () => void;
  onIncrease: () => void;
  onReset: () => void;
  labels?: [decrease: string, increase: string, reset: string];
  children?: ReactNode;
}

export function ReaderZoom({
  slot, percent, onDecrease, onIncrease, onReset, children,
  labels = ['Zoom out', 'Zoom in', 'Fit width'],
}: ReaderZoomProps) {
  const controls = (
    <div role="group" aria-label="Reader zoom" data-testid="reader-zoom"
      className="flex shrink-0 items-center rounded-md border border-[#cbd5e1]/15 bg-[#12141a]">
      <button type="button" className={buttonClass} aria-label={labels[0]} onClick={onDecrease}><Minus aria-hidden="true" className="size-3.5" /></button>
      <button type="button" className={`${buttonClass} min-w-9 px-0.5 font-mono text-[0.68rem] tabular-nums`}
        aria-label={`${labels[2]} (${percent}%)`} title={labels[2]} onClick={onReset}>{percent}%</button>
      <button type="button" className={buttonClass} aria-label={labels[1]} onClick={onIncrease}><Plus aria-hidden="true" className="size-3.5" /></button>
      {children}
    </div>
  );
  if (slot === null) return null;
  return slot ? createPortal(controls, slot) : <div className="flex shrink-0 justify-end p-1">{controls}</div>;
}
