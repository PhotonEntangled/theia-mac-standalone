'use client';

import { useState } from 'react';
import { plainError, type PlainErrorOptions } from '../lib/plainError';

/**
 * An error as a person can use it (A117): the plain message, one button for
 * the next step when the caller can do it, and the raw text behind "Details".
 * Liquid-glass surface; `compact` for widgets and one-line slots.
 */
export function ErrorNote({
  error, what, service, status, onRetry, onAction, compact = false, tone = 'bad', className = '',
}: PlainErrorOptions & {
  error: unknown;
  /** Runs for a "Try again" step. Without it, a retry step shows no button. */
  onRetry?: () => void;
  /** Runs for the other steps (sign in again, open Settings). Defaults are provided for those two. */
  onAction?: (kind: string) => void;
  compact?: boolean;
  tone?: 'bad' | 'warn';
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  if (error == null || error === '' || error === false) return null;
  const plain = plainError(error, { what, service, status });
  const colour = tone === 'warn' ? 'var(--jv-warn, #ffb547)' : 'var(--jv-bad, #ff5a6e)';

  const act = plain.action;
  let run: (() => void) | null = null;
  if (act) {
    if (act.kind === 'retry') run = onRetry ?? null;
    else if (onAction) run = () => onAction(act.kind);
    else if (act.kind === 'settings') run = () => window.dispatchEvent(new CustomEvent('jarvis:open-settings'));
    else if (act.kind === 'sign-in') run = () => window.location.reload();
  }

  return (
    <div
      role="alert"
      className={`select-text rounded-xl text-left ${compact ? 'px-2.5 py-2 text-[12px]' : 'px-3.5 py-3 text-[13px]'} leading-snug ${className}`}
      style={{
        color: 'rgba(255,255,255,0.86)',
        background: 'linear-gradient(180deg, rgba(255,255,255,0.07), rgba(255,255,255,0.025))',
        boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${colour} 38%, transparent), inset 0 1px 0 rgba(255,255,255,0.14)`,
        backdropFilter: 'blur(14px) saturate(140%)',
        WebkitBackdropFilter: 'blur(14px) saturate(140%)',
      }}
    >
      <div className="flex items-start gap-2">
        <span aria-hidden className="mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: colour, boxShadow: `0 0 8px ${colour}` }} />
        <span className="min-w-0 flex-1">{plain.message}</span>
      </div>
      {(run || plain.details) && (
        <div className="mt-2 flex flex-wrap items-center gap-3 pl-3.5">
          {run && act && (
            <button
              type="button"
              onClick={run}
              className="rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition-colors hover:bg-white/15"
              style={{ color: '#fff', background: 'rgba(255,255,255,0.09)', boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.22)' }}
            >
              {act.label}
            </button>
          )}
          {plain.details && (
            <button
              type="button"
              onClick={() => setOpen((v) => !v)}
              aria-expanded={open}
              className="text-[11px] underline underline-offset-4 opacity-55 hover:opacity-90"
            >
              {open ? 'Hide details' : 'Details'}
            </button>
          )}
        </div>
      )}
      {open && plain.details && (
        <pre className="mt-2 max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-lg px-2.5 py-2 pl-3.5 font-mono text-[10.5px] opacity-70" style={{ background: 'rgba(0,0,0,0.28)' }}>
          {plain.details}
        </pre>
      )}
    </div>
  );
}
