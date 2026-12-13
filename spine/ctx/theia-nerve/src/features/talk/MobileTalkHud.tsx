import { useState, type ReactNode } from 'react';
import { ChevronDown, ChevronUp, FolderOpen } from 'lucide-react';

type Pane = 'chat' | 'source';
export type MobileMode = 'auto' | 'talk' | 'talk-glm' | 'deep';

interface MobileTalkHudProps {
  pane: Pane;
  sourceTitle?: string;
  threadTitle: string;
  onPaneChange: (pane: Pane) => void;
  onOpenSource: () => void;
  onOpenThreads: () => void;
  zoomSlotRef: (element: HTMLDivElement | null) => void;
  mode: MobileMode;
  onModeChange: (mode: MobileMode) => void;
  controls: ReactNode;
}

export function MobileTalkHud({
  pane, sourceTitle, threadTitle, onPaneChange, onOpenSource, onOpenThreads,
  zoomSlotRef, mode, onModeChange, controls,
}: MobileTalkHudProps) {
  const [focus, setFocus] = useState({ chat: false, source: true });
  const collapsed = focus[pane];
  const isSource = pane === 'source';
  return (
    <header
      data-testid="mobile-talk-hud"
      data-collapsed={collapsed}
      className="theia-holo-glass theia-top-inset-fallback relative shrink-0 border-b pt-[env(safe-area-inset-top,0px)] lg:hidden"
    >
      {/* Opaque cover over the status-bar / Dynamic Island safe-area strip so the
          translucent glass + backdrop blur never renders behind the island when
          THEIA runs as an installed home-screen app (zero-height in the browser,
          where the inset is 0 and browser chrome owns that region). */}
      <div
        aria-hidden="true"
        data-testid="mobile-talk-hud-safe-top"
        className="pointer-events-none absolute inset-x-0 top-0 h-[env(safe-area-inset-top,0px)] bg-[#070c15]"
      />
      <div className="flex min-h-[44px] min-w-0 items-center gap-1.5 px-[max(0.5rem,env(safe-area-inset-left),env(safe-area-inset-right))]">
        <div
          role="group"
          aria-label="Mobile view switcher"
          data-testid="mobile-stage-switcher"
          className="flex shrink-0 rounded-lg border border-cyan-500/25 bg-[#07111c] p-0.5"
        >
          {(['chat', 'source'] as const).map((item) => (
            <button
              key={item}
              type="button"
              data-testid={`mobile-pane-${item}`}
              aria-pressed={pane === item}
              onClick={() => onPaneChange(item)}
              className={`min-h-8 cursor-pointer rounded-md border px-2.5 text-xs font-medium transition-colors ${
                pane === item
                  ? 'border-[rgba(var(--accent-rgb,34,211,238),0.55)] bg-[rgba(var(--accent-rgb,34,211,238),0.2)] text-white shadow-[0_0_12px_rgba(var(--accent-rgb,34,211,238),0.2)]'
                  : 'border-transparent text-slate-400 hover:text-white'
              }`}
            >
              {item === 'chat' ? 'Chat' : 'Source'}
            </button>
          ))}
        </div>

        <button
          type="button"
          data-testid={isSource ? 'mobile-switch-source' : 'mobile-thread-pill'}
          onClick={isSource ? onOpenSource : onOpenThreads}
          aria-label={isSource ? `${sourceTitle ? 'Switch source: ' + sourceTitle : 'Open source'}` : `Switch thread: ${threadTitle}`}
          className="flex min-h-9 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md border border-transparent px-2 text-left text-xs font-medium text-cyan-100/90 transition-colors hover:border-cyan-500/25 hover:bg-[#071521]"
        >
          {isSource && <FolderOpen aria-hidden="true" className="size-3.5 shrink-0 text-cyan-400" />}
          <span className="truncate">{isSource ? sourceTitle || 'Open source' : threadTitle}</span>
          {!isSource && <ChevronDown aria-hidden="true" className="size-3 shrink-0 text-cyan-400/80" />}
        </button>

        {isSource && <div ref={zoomSlotRef} className="shrink-0" />}

        <button
          type="button"
          aria-label={collapsed ? 'Expand top controls' : 'Collapse top controls'}
          aria-expanded={!collapsed}
          onClick={() => setFocus((prev) => ({ ...prev, [pane]: !prev[pane] }))}
          className="grid size-9 shrink-0 cursor-pointer place-items-center rounded-lg border border-cyan-500/25 bg-[#07111c] text-cyan-200 transition-colors hover:border-cyan-400/50 hover:bg-cyan-500/15"
        >
          {collapsed ? <ChevronDown aria-hidden="true" className="size-4" /> : <ChevronUp aria-hidden="true" className="size-4" />}
        </button>
      </div>

      {!collapsed && (
        <div
          data-testid="mobile-talk-hud-controls"
          className="no-scrollbar flex min-h-[46px] items-center gap-2 overflow-x-auto border-t border-cyan-500/15 bg-[#040910]/90 px-[max(0.625rem,env(safe-area-inset-left),env(safe-area-inset-right))] py-1.5"
        >
          <div className="relative shrink-0">
            <select
              aria-label="Conversation mode"
              data-testid="mobile-mode-select"
              value={mode}
              onChange={(event) => onModeChange(event.target.value as MobileMode)}
              className="h-9 min-w-[7.25rem] cursor-pointer appearance-none rounded-md border border-cyan-500/30 bg-[#071521] pl-2.5 pr-7 font-mono text-xs font-medium text-cyan-100 outline-none focus:border-cyan-400"
            >
              <option className="bg-[#071521] text-slate-100" value="auto">Auto (JEV)</option>
              <option className="bg-[#071521] text-slate-100" value="talk">Talk · Qwen Fast</option>
              <option className="bg-[#071521] text-slate-100" value="talk-glm">Talk · GLM Flash</option>
              <option className="bg-[#071521] text-slate-100" value="deep">Deep · Prime</option>
            </select>
            <ChevronDown
              aria-hidden="true"
              className="pointer-events-none absolute right-2 top-1/2 size-3.5 -translate-y-1/2 text-cyan-400/80"
            />
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {controls}
          </div>
        </div>
      )}
    </header>
  );
}
