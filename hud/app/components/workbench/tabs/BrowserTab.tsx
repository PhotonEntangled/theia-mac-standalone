'use client';

import { useEffect, useRef, useState } from 'react';
import { useWorkbench } from '../WorkbenchContext';

interface BrowserTabState {
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  pausedByUser: boolean;
  agentControlling: boolean;
}

export function BrowserTab({ initialUrl }: { initialUrl?: string }) {
  const { modalOpenCount } = useWorkbench();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const hasElectronBrowser = typeof window !== 'undefined' && Boolean(window.electron?.browser);
  const [urlInput, setUrlInput] = useState(initialUrl || 'https://example.com');
  const [state, setState] = useState<BrowserTabState>({
    url: initialUrl || 'about:blank',
    title: 'Browser',
    canGoBack: false,
    canGoForward: false,
    loading: false,
    pausedByUser: false,
    agentControlling: false,
  });

  useEffect(() => {
    const bridge = window.electron?.browser;
    if (!bridge) return;
    void bridge.getState().then((s) => {
      if (s) {
        setState(s);
        if (s.url && s.url !== 'about:blank') setUrlInput(s.url);
      }
    });
    const unsub = bridge.onState((s: BrowserTabState) => {
      setState(s);
      if (s.url && s.url !== 'about:blank') setUrlInput(s.url);
    });
    if (initialUrl) {
      void bridge.navigate(initialUrl);
    }
    return () => {
      unsub();
      void bridge.setVisible(false);
    };
  }, [initialUrl]);

  useEffect(() => {
    const bridge = window.electron?.browser;
    const el = containerRef.current;
    if (!bridge || !el) return;

    const syncBounds = () => {
      if (modalOpenCount > 0) {
        void bridge.setVisible(false);
        return;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) {
        void bridge.setVisible(false);
        return;
      }
      void bridge.setVisible(true);
      void bridge.setBounds({
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      });
    };

    syncBounds();
    const ro = new ResizeObserver(syncBounds);
    ro.observe(el);
    window.addEventListener('resize', syncBounds);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', syncBounds);
      void bridge.setVisible(false);
    };
  }, [modalOpenCount]);

  if (!hasElectronBrowser) {
    return (
      <div className="flex h-full flex-col items-center justify-center bg-[#080b10] p-6 text-center">
        <div className="max-w-md space-y-2.5 rounded-xl border border-white/10 bg-[#0d1118] p-5">
          <div className="text-[13.5px] font-medium text-neutral-100">
            Native Browser requires the Electron 36 Shell
          </div>
          <p className="text-[12px] leading-relaxed text-neutral-400">
            You are currently viewing the HUD in Edge/Chrome `--app` mode (`window.electron` is unavailable).
            Run <code className="rounded bg-white/10 px-1.5 py-0.5 text-cyan-300">npm run build:electron &amp;&amp; npm start</code> inside{' '}
            <code className="rounded bg-white/10 px-1.5 py-0.5 text-neutral-300">jarvis-aletheia-dev</code> to launch the native shared Chromium view with CDP computer-use.
          </p>
        </div>
      </div>
    );
  }

  const bridge = window.electron!.browser!;

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#080b10]">
      <div className="flex items-center gap-1.5 border-b border-white/10 bg-[#0b0e14] px-2.5 py-1.5">
        <button
          type="button"
          disabled={!state.canGoBack}
          onClick={() => void bridge.back()}
          className="cursor-pointer rounded px-2 py-1 text-[12px] text-neutral-300 hover:bg-white/[0.06] disabled:opacity-35"
          title="Back"
        >
          ←
        </button>
        <button
          type="button"
          disabled={!state.canGoForward}
          onClick={() => void bridge.forward()}
          className="cursor-pointer rounded px-2 py-1 text-[12px] text-neutral-300 hover:bg-white/[0.06] disabled:opacity-35"
          title="Forward"
        >
          →
        </button>
        <button
          type="button"
          onClick={() => void bridge.reload()}
          className="cursor-pointer rounded px-2 py-1 text-[12px] text-neutral-300 hover:bg-white/[0.06]"
          title="Reload"
        >
          {state.loading ? '×' : '↻'}
        </button>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void bridge.navigate(urlInput);
          }}
          className="min-w-0 flex-1"
        >
          <input
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="Enter URL..."
            className="w-full rounded-md border border-white/10 bg-black/45 px-2.5 py-1 font-mono text-[11.5px] text-neutral-200 outline-none focus:border-cyan-400/50"
          />
        </form>

        <button
          type="button"
          onClick={() => void bridge.setPaused(!state.pausedByUser)}
          className={`cursor-pointer rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
            state.pausedByUser
              ? 'border-amber-400/40 bg-amber-500/15 text-amber-200'
              : state.agentControlling
                ? 'border-cyan-400/45 bg-cyan-500/15 text-cyan-200'
                : 'border-white/10 bg-white/[0.04] text-neutral-300 hover:bg-white/[0.08]'
          }`}
        >
          {state.pausedByUser ? 'Resume Agent' : state.agentControlling ? 'THEIA Acting · Take Over' : 'Take Over'}
        </button>
      </div>

      {/* Native WebContentsView overlays this exact rect */}
      <div ref={containerRef} className="min-h-0 flex-1 bg-black/40" />
    </div>
  );
}
