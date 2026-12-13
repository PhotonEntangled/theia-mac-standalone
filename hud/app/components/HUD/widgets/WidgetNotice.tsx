'use client';

/**
 * What a widget or panel shows when it has nothing to draw (A118): one line
 * saying what is the case, an optional second line, and one button to the
 * place that fixes it. Glass button, same as ErrorNote.
 */
export function WidgetNotice({
  title, detail, actionLabel, onAction, tone = 'quiet', className = '',
}: {
  title: string;
  detail?: string;
  actionLabel?: string;
  onAction?: () => void;
  /** `warn` for "could not get it", `quiet` for "nothing here" and "not set up". */
  tone?: 'quiet' | 'warn';
  className?: string;
}) {
  return (
    <div className={`flex h-full flex-1 flex-col items-center justify-center gap-1.5 text-center ${className}`} role={tone === 'warn' ? 'alert' : 'status'}>
      <p
        className="font-mono text-[11px] uppercase tracking-widest"
        style={{ color: tone === 'warn' ? 'var(--jv-warn, #ffb547)' : 'rgba(255,255,255,0.55)' }}
      >
        {title}
      </p>
      {detail && <p className="font-mono text-[9px] uppercase tracking-widest text-white/30">{detail}</p>}
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          className="mt-1.5 rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition-colors hover:bg-white/15"
          style={{
            color: '#fff',
            background: 'linear-gradient(180deg, rgba(255,255,255,0.12), rgba(255,255,255,0.05))',
            boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.22), inset 0 1px 0 rgba(255,255,255,0.18)',
            backdropFilter: 'blur(14px) saturate(140%)',
            WebkitBackdropFilter: 'blur(14px) saturate(140%)',
          }}
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}
