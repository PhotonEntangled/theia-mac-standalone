'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { PageHeader } from '../PageHeader';

const DEFAULT_COCKPIT_URL =
  process.env.NEXT_PUBLIC_ALETHEIA_COCKPIT_URL?.trim() ||
  'http://127.0.0.1:30190/?view=board';

function readDesktopAccent(): { accentRgb: string; accentHex: string } {
  if (typeof document === 'undefined') {
    return { accentRgb: '34, 211, 238', accentHex: '#22d3ee' };
  }
  const style = getComputedStyle(document.documentElement);
  return {
    accentRgb: style.getPropertyValue('--accent-rgb').trim() || '34, 211, 238',
    accentHex: style.getPropertyValue('--accent-hex').trim() || '#22d3ee',
  };
}

/**
 * Unified THEIA Factory Control Plane page inside Desktop Jarvis.
 * Syncs Desktop's active holographic accent color directly into the Cockpit iframe.
 */
export function CockpitPage({ onNavigateHome }: { onNavigateHome: () => void }) {
  const [reloadNonce, setReloadNonce] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  const pushAccentToCockpit = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    const { accentRgb, accentHex } = readDesktopAccent();
    win.postMessage({ type: 'theia:set-accent', accentRgb, accentHex }, '*');
  }, []);

  useEffect(() => {
    if (!loaded) return;
    pushAccentToCockpit();
    const obs = new MutationObserver(pushAccentToCockpit);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'data-theme'] });
    return () => obs.disconnect();
  }, [loaded, pushAccentToCockpit]);

  const iframeSrc = useMemo(() => {
    const { accentRgb, accentHex } = readDesktopAccent();
    const sep = DEFAULT_COCKPIT_URL.includes('?') ? '&' : '?';
    const qs = `accentRgb=${encodeURIComponent(accentRgb)}&accentHex=${encodeURIComponent(accentHex)}`;
    return reloadNonce > 0
      ? `${DEFAULT_COCKPIT_URL}${sep}${qs}&_r=${reloadNonce}`
      : `${DEFAULT_COCKPIT_URL}${sep}${qs}`;
  }, [reloadNonce]);

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 12 }}
      transition={{ duration: 0.22 }}
      className="fixed inset-0 z-30 flex flex-col bg-[#06090f] text-[var(--jv-ink)]"
    >
      <PageHeader
        title="Cockpit"
        subtitle="THEIA Factory Control Plane · Board, Agent Teams, Harness & Core Four"
        onNavigateHome={onNavigateHome}
        right={
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] text-white/75">
              <span className={`h-1.5 w-1.5 rounded-full ${loaded ? 'bg-emerald-400' : 'bg-amber-400 animate-pulse'}`} />
              {loaded ? 'Live' : 'Connecting'}
            </span>
            <button
              type="button"
              onClick={() => {
                setLoaded(false);
                setReloadNonce((n) => n + 1);
              }}
              className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-white/85 transition hover:bg-white/10"
            >
              Refresh
            </button>
            <a
              href={DEFAULT_COCKPIT_URL}
              target="_blank"
              rel="noreferrer"
              className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-white/85 transition hover:bg-white/10"
            >
              Open Tab
            </a>
          </div>
        }
      />

      <div className="relative flex-1 overflow-hidden">
        <iframe
          ref={iframeRef}
          key={reloadNonce}
          src={iframeSrc}
          title="THEIA Cockpit"
          onLoad={() => {
            setLoaded(true);
            pushAccentToCockpit();
          }}
          allow="microphone; clipboard-read; clipboard-write"
          className="h-full w-full border-0 bg-[#06090f]"
        />
      </div>
    </motion.div>
  );
}
