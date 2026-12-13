import type { ReactNode } from 'react';
import { Bell, MessageSquare, LayoutGrid, Sliders, Settings, Activity, Mic, Layers } from 'lucide-react';
import { THEIA_WORDMARK } from '@/lib/theia-brand';
import { resolveHoloAccent, type HoloAccentId } from '@/lib/holoAccent';

export type TheiaPrimaryView = 'talk' | 'hud' | 'board' | 'harness';

interface TheiaNavBarProps {
  activeView: TheiaPrimaryView;
  onViewChange: (view: TheiaPrimaryView) => void;
  connectionState: string;
  voiceGpuHealthy?: boolean;
  sessionCostUsd?: number;
  pendingBriefingsCount?: number;
  onOpenBriefings?: () => void;
  pendingVoiceoversCount?: number;
  onOpenVoiceovers?: () => void;
  onOpenSettings?: () => void;
  onOpenCoreFour?: () => void;
  holoAccentId?: HoloAccentId;
  onCycleHoloAccent?: () => void;
  modePicker?: ReactNode;
  scoped?: boolean;
  /** "bar" = pinned top chrome (safe-area aware). "popover" = embedded in the
   *  mobile Talk workspace dropdown, where it floats mid-screen and must not
   * reserve the status-bar/island inset or stick to the viewport top. */
  variant?: 'bar' | 'popover';
}

const NAV_ITEMS: Array<{ id: TheiaPrimaryView; label: string; icon: typeof MessageSquare }> = [
  { id: 'talk', label: 'Talk', icon: MessageSquare },
  { id: 'hud', label: 'HUD', icon: Activity },
  { id: 'board', label: 'Board', icon: LayoutGrid },
  { id: 'harness', label: 'Harness', icon: Sliders },
];

function formatUsd(cost: number): string {
  if (!Number.isFinite(cost) || cost <= 0) return '$0.00';
  if (cost < 0.01) return `$${cost.toFixed(4)}`;
  return `$${cost.toFixed(2)}`;
}

export function TheiaNavBar({
  activeView,
  onViewChange,
  connectionState,
  voiceGpuHealthy = true,
  sessionCostUsd = 0,
  pendingBriefingsCount = 0,
  onOpenBriefings,
  pendingVoiceoversCount = 0,
  onOpenVoiceovers,
  onOpenSettings,
  onOpenCoreFour,
  holoAccentId = 'cyan',
  onCycleHoloAccent,
  modePicker,
  scoped = false,
  variant = 'bar',
}: TheiaNavBarProps) {
  const isConnected = connectionState === 'connected';
  const healthColor = !isConnected
    ? 'bg-[#ef4444]'
    : voiceGpuHealthy
      ? 'bg-[#10b981]'
      : 'bg-[#f59e0b]';
  const healthTitle = !isConnected
    ? `Gateway ${connectionState}`
    : voiceGpuHealthy
      ? 'Connected · GPU Voice Ready'
      : 'Connected · Voice GPU Degraded';

  const chromeClass =
    variant === 'popover'
      ? 'pt-1.5'
      : 'sticky top-0 z-30 theia-top-inset-fallback pt-[max(env(safe-area-inset-top),0.45rem)]';
  return (
    <header
      data-testid="theia-nav-bar"
      data-variant={variant}
      className={`theia-holo-glass flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-1.5 border-b ${chromeClass} pb-1.5 pl-[max(env(safe-area-inset-left),0.5rem)] pr-[max(env(safe-area-inset-right),0.5rem)] sm:gap-2 sm:pl-[max(env(safe-area-inset-left),1.25rem)] sm:pr-[max(env(safe-area-inset-right),1.25rem)]`}
    >
      {/* Left: Brand */}
      <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
        <span
          className="inline-block h-4 w-1 rounded-full" style={{ backgroundColor: 'rgb(var(--accent-rgb, 34, 211, 238))', boxShadow: '0 0 12px rgba(var(--accent-rgb, 34, 211, 238), 0.8)' }}
          aria-hidden="true"
        />
        <span className="font-display text-[0.8rem] sm:text-[0.95rem] font-semibold tracking-[0.14em] text-[#f8fafc]">
          {THEIA_WORDMARK}
        </span>
        {modePicker}
      </div>

      {/* Center: 4 Primary Views (phone-first 375px+ safe) */}
      <nav
        aria-label="Primary navigation"
        className="flex items-center gap-0.5 sm:gap-1 rounded-lg border border-cyan-500/20 bg-[#07111c] p-0.5 sm:p-1"
      >
        {NAV_ITEMS.filter(({ id }) => !scoped || id !== 'hud').map(({ id, label, icon: Icon }) => {
          const active = activeView === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onViewChange(id)}
              data-testid={`nav-${id}`}
              aria-current={active ? 'page' : undefined}
              className={`flex cursor-pointer items-center gap-1 sm:gap-1.5 rounded-md px-1.5 sm:px-3 py-1 sm:py-1.5 text-[0.72rem] sm:text-[0.8rem] font-medium transition-all duration-150 ${
                active
                  ? 'text-white shadow-[0_0_14px_rgba(var(--accent-rgb,34,211,238),0.26)] border border-[rgba(var(--accent-rgb,34,211,238),0.5)] bg-[rgba(var(--accent-rgb,34,211,238),0.18)]'
                  : 'border border-transparent text-slate-400 hover:bg-white/[0.06] hover:text-white'
              }`}
            >
              <Icon className="hidden sm:block h-3.5 w-3.5 shrink-0" />
              <span>{label}</span>
            </button>
          );
        })}
      </nav>

      {/* Right: Health + Cost + Stop-Briefings + Settings */}
      {!scoped && <div className="flex shrink-0 items-center gap-1 sm:gap-2">
        <div
          className="flex items-center gap-1.5 rounded-md border border-cyan-500/20 bg-[#07111c] px-1.5 sm:px-2 py-1"
          title={healthTitle}
        >
          <span className={`h-2 w-2 rounded-full ${healthColor}`} />
          <span className="hidden sm:inline text-[0.74rem] font-medium text-[#cbd5e1]/80">
            {isConnected ? 'Live' : 'Offline'}
          </span>
        </div>

        <div
          className="hidden xs:block sm:block rounded-md border border-cyan-500/20 bg-[#07111c] px-1.5 sm:px-2 py-1 font-mono text-[0.68rem] sm:text-[0.74rem] text-[#cbd5e1] tabular-nums"
          title="Session OpenRouter spend (real token usage)"
          data-testid="session-cost-badge"
        >
          {formatUsd(sessionCostUsd)}
        </div>

        {onOpenVoiceovers && (
          <button
            type="button"
            onClick={onOpenVoiceovers}
            data-testid="nav-voiceovers-btn"
            title={
              pendingVoiceoversCount > 0
                ? `Voiceover Studio (${pendingVoiceoversCount} pending)`
                : 'Voiceover Studio'
            }
            aria-label="Open Voiceover Studio"
            className={`relative flex h-8 cursor-pointer items-center gap-1 rounded-md border px-2 transition-all ${
              pendingVoiceoversCount > 0
                ? 'border-[#dc2626]/60 bg-[#dc2626]/15 text-[#fca5a5] hover:bg-[#dc2626]/25'
                : 'border-cyan-500/20 bg-[#07111c] text-[#cbd5e1]/75 hover:border-[#cbd5e1]/30 hover:text-[#f8fafc]'
            }`}
          >
            <Mic className="h-3.5 w-3.5 shrink-0" />
            {pendingVoiceoversCount > 0 && (
              <span
                data-testid="nav-voiceovers-badge"
                className="font-mono text-[0.7rem] font-semibold tabular-nums text-[#f8fafc]"
              >
                {pendingVoiceoversCount}
              </span>
            )}
          </button>
        )}

        {onOpenBriefings && (
          <button
            type="button"
            onClick={onOpenBriefings}
            data-testid="nav-briefings-btn"
            title={
              pendingBriefingsCount > 0
                ? `${pendingBriefingsCount} pending Stop-Briefing${pendingBriefingsCount === 1 ? '' : 's'} (Default-Deny)`
                : 'Stop-Briefings Approval Sheet'
            }
            aria-label="Open Stop-Briefings"
            className={`relative flex h-8 cursor-pointer items-center gap-1 rounded-md border px-2 transition-all ${
              pendingBriefingsCount > 0
                ? 'border-[#dc2626]/75 bg-[#dc2626]/20 text-[#fca5a5] shadow-[0_0_12px_rgba(220,38,38,0.28)] hover:bg-[#dc2626]/30'
                : 'border-cyan-500/20 bg-[#07111c] text-[#cbd5e1]/75 hover:border-[#cbd5e1]/30 hover:text-[#f8fafc]'
            }`}
          >
            <Bell className={`h-3.5 w-3.5 shrink-0 ${pendingBriefingsCount > 0 ? 'animate-pulse text-[#ef4444]' : ''}`} />
            {pendingBriefingsCount > 0 && (
              <span
                data-testid="nav-briefings-badge"
                className="font-mono text-[0.7rem] font-semibold tabular-nums text-[#f8fafc]"
              >
                {pendingBriefingsCount}
              </span>
            )}
          </button>
        )}

        {onCycleHoloAccent && (
          <button
            type="button"
            onClick={onCycleHoloAccent}
            title={`Hologram theme: ${resolveHoloAccent(holoAccentId).label} (tap to cycle)`}
            aria-label="Cycle holographic accent color"
            className="flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-[rgba(var(--accent-rgb,34,211,238),0.3)] bg-black/30 px-2 font-mono text-[0.68rem] text-slate-200 transition-colors hover:bg-white/[0.08]"
          >
            <span
              className="h-2.5 w-2.5 rounded-full"
              style={{
                backgroundColor: resolveHoloAccent(holoAccentId).hex,
                boxShadow: `0 0 8px ${resolveHoloAccent(holoAccentId).hex}`,
              }}
            />
            <span className="hidden lg:inline">{resolveHoloAccent(holoAccentId).id}</span>
          </button>
        )}

        {onOpenCoreFour && (
          <button
            type="button"
            onClick={onOpenCoreFour}
            data-testid="nav-core-four-btn"
            title="Core Four Controls (Ctrl+,)"
            aria-label="Open Core Four Controls"
            className="flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-cyan-400/35 bg-cyan-500/15 px-2 font-mono text-[0.7rem] text-cyan-100 shadow-[0_0_10px_rgba(34,211,238,0.14)] transition-colors hover:bg-cyan-500/25"
          >
            <Layers className="h-3.5 w-3.5 shrink-0 text-cyan-300" />
            <span className="hidden md:inline">Core Four</span>
          </button>
        )}

        <button
          type="button"
          onClick={onOpenSettings}
          title="Settings"
          aria-label="Settings"
          className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md border border-cyan-500/20 bg-[#07111c] text-[#cbd5e1]/75 transition-colors hover:border-[#cbd5e1]/30 hover:text-[#f8fafc]"
        >
          <Settings className="h-4 w-4" />
        </button>
      </div>}
    </header>
  );
}
