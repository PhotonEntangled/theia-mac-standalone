'use client';

/**
 * The frame around the home screen: a slim top rail (which is also the handle
 * for dragging the window), brackets in the four corners and tick rulers down
 * the sides. It never takes the pointer away from widgets — only the rail is a
 * drag region, and widgets carve themselves out of it.
 */

import { motion, useReducedMotion } from 'framer-motion';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { HudClock } from '../HudChrome';
import { HudFrame } from './HudFrame';
import { hudFrameState, onHudFrameChange } from '../../lib/hudFrame';
import { isLocalOwnerMode } from '../../lib/access';
import { THEIA_HUD_RAIL_LABEL, THEIA_PALETTE } from '../../lib/theiaBranding';
import { StandaloneUpdatePill } from '../HUD/StandaloneUpdatePill';

function useDateLine(): string {
  const [line, setLine] = useState('');
  useEffect(() => {
    const tick = () => setLine(new Date().toLocaleDateString([], { weekday: 'short', day: '2-digit', month: 'short' }));
    tick();
    const t = window.setInterval(tick, 60_000);
    return () => window.clearInterval(t);
  }, []);
  return line;
}

function SpineReconnectPill() {
  const [status, setStatus] = useState<{
    connected: boolean;
    target: string;
    msiAvailable?: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let disposed = false;
    const poll = async () => {
      try {
        const res = await fetch('/api/aletheia/reconnect', { cache: 'no-store' });
        if (!res.ok || disposed) return;
        const data = (await res.json()) as { connected?: boolean; target?: string; msiAvailable?: boolean };
        setStatus({
          connected: Boolean(data.connected),
          target: data.target || 'msi',
          msiAvailable: Boolean(data.msiAvailable),
        });
      } catch {
        if (!disposed) setStatus({ connected: false, target: 'offline' });
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 20_000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, []);

  const handleReconnect = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await fetch('/api/aletheia/reconnect', { method: 'POST' });
      if (res.ok) {
        const data = (await res.json()) as { connected?: boolean; target?: string; msiAvailable?: boolean };
        setStatus({
          connected: Boolean(data.connected),
          target: data.target || 'msi',
          msiAvailable: Boolean(data.msiAvailable),
        });
        window.dispatchEvent(new CustomEvent('jarvis:aletheia-factory-updated'));
      }
    } catch {
      setStatus({ connected: false, target: 'offline' });
    } finally {
      setBusy(false);
    }
  };

  const dotColor = busy
    ? 'var(--jv-warn)'
    : status?.connected
      ? status.target === 'msi'
        ? 'var(--jv-ok)'
        : 'var(--jv-warn)'
      : 'var(--jv-bad)';

  const label = busy
    ? 'RECONNECTING…'
    : !status
      ? 'SPINE…'
      : status.connected
        ? status.target === 'msi'
          ? 'SPINE · MSI'
          : status.msiAvailable
            ? 'MSI READY · SWITCH'
            : 'SPINE · FAILOVER'
        : 'PROXY OFFLINE · RECONNECT';

  return (
    <button
      type="button"
      onClick={() => void handleReconnect()}
      disabled={busy}
      className="jv-no-drag flex items-center gap-1.5 rounded px-2 py-0.5 font-mono text-[9.5px] tracking-[0.12em] transition hover:brightness-125 disabled:opacity-60"
      style={{
        background: status && !status.connected ? 'rgba(239,68,68,0.16)' : 'rgba(255,255,255,0.05)',
        border: `1px solid ${status && !status.connected ? 'rgba(239,68,68,0.45)' : 'rgba(255,255,255,0.12)'}`,
        color: status && !status.connected ? '#fca5a5' : 'var(--jv-mist)',
      }}
      title="Click to reconnect AI proxy (prefers primary MSI server; starts Docker failover if MSI is offline)"
    >
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: dotColor }} />
      <span>{label}</span>
    </button>
  );
}

export function HomeHud() {
  const reduce = useReducedMotion();
  const date = useDateLine();
  // The outline with notches (Settings > Appearance). Off, the plainer brackets and rulers below stand in.
  const outline = useSyncExternalStore(onHudFrameChange, () => hudFrameState().enabled, () => false);
  const draw = { duration: reduce ? 0 : 0.5, ease: [0.3, 0, 0.2, 1] as const };

  return (
    <div className="pointer-events-none fixed inset-0 z-[5]" aria-hidden>
      {/* Top rail — drag handle for the window */}
      <motion.div
        className="jv-drag pointer-events-auto absolute inset-x-0 top-0 flex h-8 items-center justify-between pr-4"
        style={{ paddingLeft: 'calc(var(--chrome-left) + 16px)' }}
        initial={{ opacity: 0, y: -8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ ...draw, delay: reduce ? 0 : 0.15 }}
      >
        <span
          className="jv-title text-[11px] font-semibold tracking-[0.42em]"
          style={
            isLocalOwnerMode()
              ? { color: THEIA_PALETTE.silver, textShadow: '0 0 12px rgba(220, 38, 38, 0.5)' }
              : { color: 'rgba(var(--accent-rgb),0.85)', textShadow: '0 0 12px rgba(var(--accent-rgb),0.5)' }
          }
        >
          {isLocalOwnerMode() ? THEIA_HUD_RAIL_LABEL : 'J.A.R.V.I.S'}
        </span>
        <span className="flex items-center gap-3">
          {isLocalOwnerMode() && (
            <button
              type="button"
              onClick={() =>
                window.dispatchEvent(
                  new CustomEvent('jarvis:hud', {
                    detail: {
                      command: 'open',
                      widget: 'custom',
                      module_id: 'aletheia-paste-receiver',
                      title: 'PASTE RECEIVER',
                      widget_config: { widgetId: 'aletheia-paste-receiver' },
                    },
                  }),
                )
              }
              className="jv-no-drag rounded px-2 py-0.5 font-mono text-[9.5px] tracking-[0.12em] transition hover:brightness-125"
              style={{
                background: 'rgba(16,185,129,0.12)',
                border: '1px solid rgba(52,211,153,0.4)',
                color: '#6ee7b7',
              }}
              title="Open Paste Receiver (drop API keys, screenshots, or text)"
            >
              PASTE
            </button>
          )}
          {isLocalOwnerMode() && (
            <button
              type="button"
              onClick={() =>
                window.dispatchEvent(
                  new CustomEvent('jarvis:hud', { detail: { command: 'open', widget: 'kurzgesagt-studio' } }),
                )
              }
              className="jv-no-drag rounded px-2 py-0.5 font-mono text-[9.5px] tracking-[0.12em] transition hover:brightness-125"
              style={{
                background: 'rgba(34,211,238,0.1)',
                border: '1px solid rgba(34,211,238,0.35)',
                color: '#67e8f9',
              }}
              title="Open Kurzgesagt Studio video review & frame-director panel"
            >
              STUDIO
            </button>
          )}
          {isLocalOwnerMode() && <StandaloneUpdatePill />}
          {isLocalOwnerMode() && <SpineReconnectPill />}
          <span className="jv-readout" suppressHydrationWarning>{date}</span>
          <HudClock className="text-[var(--jv-mist)]" />
        </span>
      </motion.div>
      {outline && <HudFrame />}
      {!outline && <>
      <motion.span
        className="jv-rail-line absolute inset-x-0 top-8 h-px origin-center"
        style={{ background: 'linear-gradient(90deg, transparent, rgba(var(--accent-rgb),0.5) 12%, rgba(var(--accent-rgb),0.12) 50%, rgba(var(--accent-rgb),0.5) 88%, transparent)' }}
        initial={{ scaleX: 0 }}
        animate={{ scaleX: 1 }}
        transition={draw}
      />

      {/* Corner brackets */}
      {(['tl', 'tr', 'bl', 'br'] as const).map((c, i) => (
        <motion.span
          key={c}
          className="jv-corner"
          data-corner={c}
          initial={{ opacity: 0, scale: 1.6 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: reduce ? 0 : 0.35, delay: reduce ? 0 : 0.1 + i * 0.05, ease: [0.2, 0.9, 0.3, 1] }}
        />
      ))}

      {/* Side rulers */}
      <span className="jv-ruler" data-side="left" />
      <span className="jv-ruler" data-side="right" />
      </>}
    </div>
  );
}
