interface TheiaOrbCallButtonProps {
  active: boolean;
  onClick: () => void;
  variant?: 'inline' | 'compact' | 'hero';
  testId?: string;
}

/**
 * Circular Holographic Core Orb Call Button.
 * Matches Desktop's circular THEIA Core aesthetic with rotating concentric arcs
 * and reactive center waveform bars driven dynamically by --accent-rgb.
 */
export function TheiaOrbCallButton({
  active,
  onClick,
  variant = 'inline',
  testId,
}: TheiaOrbCallButtonProps) {
  const isHero = variant === 'hero';
  const isCompact = variant === 'compact';
  const orbSize = isHero ? 104 : isCompact ? 26 : 22;

  const orbSvg = (
    <span
      className="relative inline-flex shrink-0 items-center justify-center rounded-full"
      style={{
        width: orbSize,
        height: orbSize,
        background: active
          ? 'radial-gradient(circle, rgba(220,38,38,0.28) 0%, rgba(8,10,16,0.92) 74%)'
          : 'radial-gradient(circle, rgba(var(--accent-rgb, 34, 211, 238), 0.22) 0%, rgba(8,12,22,0.92) 74%)',
        boxShadow: active
          ? '0 0 22px rgba(220,38,38,0.45), inset 0 0 12px rgba(220,38,38,0.25)'
          : '0 0 16px rgba(var(--accent-rgb, 34, 211, 238), 0.28), inset 0 0 10px rgba(var(--accent-rgb, 34, 211, 238), 0.14)',
      }}
    >
      <svg
        viewBox="0 0 64 64"
        width={orbSize}
        height={orbSize}
        className="overflow-visible"
        aria-hidden="true"
      >
        <g className="theia-orb-spin-slow" style={{ transformOrigin: '32px 32px' }}>
          <circle
            cx="32"
            cy="32"
            r="29"
            fill="none"
            stroke={active ? '#ef4444' : 'rgb(var(--accent-rgb, 34, 211, 238))'}
            strokeOpacity="0.6"
            strokeWidth="1.4"
            strokeDasharray="10 5 2 5"
            strokeLinecap="round"
          />
        </g>
        <g className="theia-orb-spin-rev" style={{ transformOrigin: '32px 32px' }}>
          <circle
            cx="32"
            cy="32"
            r="22"
            fill="none"
            stroke={active ? '#fca5a5' : 'rgb(var(--accent2-rgb, 125, 211, 252))'}
            strokeOpacity="0.7"
            strokeWidth="1.5"
            strokeDasharray="18 22"
            strokeLinecap="round"
          />
        </g>
        <circle
          cx="32"
          cy="32"
          r="15"
          fill="none"
          stroke="rgba(226, 232, 240, 0.22)"
          strokeWidth="1"
        />
        {/* Equator harmonic waveform bars */}
        {[20, 26, 32, 38, 44].map((x, idx) => {
          const halfH = active ? [5, 9, 12, 8, 5][idx]! : [2.5, 4.5, 6.5, 4.5, 2.5][idx]!;
          return (
            <line
              key={x}
              x1={x}
              x2={x}
              y1={32 - halfH}
              y2={32 + halfH}
              stroke={active ? '#fca5a5' : 'rgb(var(--accent-rgb, 34, 211, 238))'}
              strokeWidth={isHero ? '2.4' : '3'}
              strokeLinecap="round"
              className={active ? 'animate-pulse' : ''}
            />
          );
        })}
      </svg>
    </span>
  );

  if (isHero) {
    return (
      <button
        type="button"
        data-testid={testId}
        onClick={onClick}
        aria-label={active ? 'End Voice Call with THEIA' : 'Wake THEIA Orb for Live Call'}
        className="group relative flex cursor-pointer flex-col items-center gap-2.5 rounded-full p-2 transition-transform duration-200 hover:scale-[1.03] active:scale-[0.98]"
      >
        {orbSvg}
        <span
          className="rounded-full border px-3 py-1 font-mono text-[0.7rem] tracking-[0.16em] uppercase transition-colors"
          style={{
            borderColor: active ? 'rgba(239,68,68,0.65)' : 'rgba(var(--accent-rgb, 34, 211, 238), 0.42)',
            background: active ? 'rgba(220,38,38,0.22)' : 'rgba(var(--accent-rgb, 34, 211, 238), 0.10)',
            color: active ? '#fecaca' : 'rgb(var(--accent2-rgb, 125, 211, 252))',
          }}
        >
          {active ? 'End Call' : 'Tap Orb · Start Call'}
        </span>
      </button>
    );
  }

  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      title={active ? 'End call' : 'Start call'}
      aria-label={active ? 'End Call' : 'Start Call'}
      className="flex cursor-pointer items-center gap-2 rounded-full border pl-1.5 pr-3 py-1 font-mono text-[0.73rem] font-medium transition-all active:scale-[0.98]"
      style={{
        minHeight: isCompact ? 38 : 32,
        borderColor: active ? '#dc2626' : 'rgba(var(--accent-rgb, 34, 211, 238), 0.45)',
        background: active ? 'rgba(220,38,38,0.88)' : 'rgba(6, 12, 22, 0.85)',
        color: active ? '#ffffff' : 'rgb(var(--accent2-rgb, 125, 211, 252))',
        boxShadow: active
          ? '0 0 16px rgba(220,38,38,0.45)'
          : '0 0 12px rgba(var(--accent-rgb, 34, 211, 238), 0.16)',
      }}
    >
      {orbSvg}
      <span className="whitespace-nowrap">{active ? 'End Call' : 'Start Call'}</span>
    </button>
  );
}