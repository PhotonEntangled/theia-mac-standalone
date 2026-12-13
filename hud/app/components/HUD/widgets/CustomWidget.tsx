'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  buildInBackground, getSavedWidget, loadWidgetState, saveWidgetState,
} from '../../../lib/widgets';
import { buildWidgetDocument } from '../../../lib/widgetRuntime';
import {
  askJarvis, callToolFromWidget, haCall, haStates, openWidgetByName, tellJarvis, widgetApi,
} from '../../../lib/widgetActions';
import { notify, type NotifyLevel } from '../../../lib/notify';
import { HudButton } from '../kit';

/** Widget versions already sent back for an automatic repair (once each). */
const autoRepaired = new Set<string>();

/** Last data pushed to each widget, so a panel that remounts picks it back up. */
const lastData = new Map<string, unknown>();

if (typeof window !== 'undefined') {
  window.addEventListener('jarvis:widget-data', (e) => {
    const { id, data } = (e as CustomEvent<{ id: string; data: unknown }>).detail ?? {};
    if (id) lastData.set(id, data);
  });
}

function readAccent(): string {
  if (typeof document === 'undefined') return '34, 211, 238';
  return getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb').trim() || '34, 211, 238';
}

export interface CustomWidgetConfig {
  widgetId?: string;
  building?: boolean;
  label?: string;
  error?: string;
  /** Bumped when the saved code changes, to reload the frame. */
  version?: number;
}

export function CustomWidget({
  moduleId, config, onTitle, onResize, onClose,
}: {
  moduleId: string;
  config?: CustomWidgetConfig;
  onTitle: (title: string) => void;
  onResize: (w: number, h: number) => void;
  onClose: () => void;
}) {
  const widgetId = config?.widgetId ?? moduleId;
  const saved = useMemo(() => getSavedWidget(widgetId), [widgetId, config?.version, config?.building]); // eslint-disable-line react-hooks/exhaustive-deps
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);

  const srcDoc = useMemo(() => {
    if (!saved) return '';
    return buildWidgetDocument({
      id: widgetId,
      html: saved.html,
      frame: saved.frame,
      accent: readAccent(),
      state: loadWidgetState(widgetId),
      data: lastData.get(widgetId),
    });
  }, [saved, widgetId]);

  // Bridge: answer requests from the widget's `jarvis` object.
  useEffect(() => {
    if (!saved) return;
    const onMessage = async (e: MessageEvent) => {
      const frame = frameRef.current;
      if (!frame || e.source !== frame.contentWindow) return;
      const m = e.data as { __jw?: number; id?: number; type?: string; payload?: Record<string, unknown> };
      if (!m?.__jw || !m.type) return;
      const p = m.payload ?? {};

      // Answers to manage_widgets read are collected by widgetReader, not here.
      if (m.type === 'read-result') return;

      if (m.type === 'error') {
        const message = String(p.message ?? 'Unknown error');
        // A widget that breaks within two minutes of being written gets one
        // automatic repair; after that the user decides with the Repair button.
        const key = `${saved.id}:${saved.updatedAt}`;
        if (Date.now() - saved.updatedAt < 120_000 && !autoRepaired.has(key)) {
          autoRepaired.add(key);
          buildInBackground({
            id: saved.id, description: saved.description, previous: saved,
            change: `It failed on first load with: ${message}${p.stack ? `\n${String(p.stack)}` : ''}. Fix the cause, keep everything else.`,
            announce: false,
          });
          return;
        }
        setRuntimeError(message);
        return;
      }

      const reply = (result?: unknown, error?: string) => {
        frame.contentWindow?.postMessage({ __jw: 1, reply: m.id, result, error }, '*');
      };

      try {
        switch (m.type) {
          case 'call': return reply(await callToolFromWidget(String(p.tool), (p.args as Record<string, unknown>) ?? {}));
          case 'ask':
            askJarvis(
              String(p.text ?? ''),
              Array.isArray(p.images) ? (p.images as Array<{ name?: string; type?: string; dataUrl: string }>) : undefined,
            );
            return reply(true);
          case 'tell': tellJarvis(String(p.text ?? '')); return reply(true);
          case 'notify':
            notify(String(p.title ?? saved.name), p.message ? String(p.message) : undefined, (['info', 'success', 'warn', 'error'].includes(String(p.level)) ? p.level : 'info') as NotifyLevel);
            return reply(true);
          case 'url': {
            const url = String(p.url ?? '');
            if (!/^https?:\/\//i.test(url)) throw new Error('Only http(s) links can be opened.');
            window.open(url, '_blank', 'noopener,noreferrer');
            return reply(true);
          }
          case 'widget': openWidgetByName(String(p.name ?? '')); return reply(true);
          case 'title': onTitle(String(p.title ?? '').slice(0, 60)); return reply(true);
          case 'resize': {
            const w = Math.max(200, Math.min(1000, Number(p.width) || 0));
            const h = Math.max(140, Math.min(900, Number(p.height) || 0));
            if (w && h) onResize(w, h);
            return reply(true);
          }
          case 'close': onClose(); return reply(true);
          case 'store': saveWidgetState(widgetId, (p.state as Record<string, unknown>) ?? {}); return reply(true);
          case 'api': return reply(await widgetApi(String(p.name), (p.params as Record<string, unknown>) ?? {}));
          case 'ha_states': return reply(await haStates(String(p.filter ?? '')));
          case 'ha_call': return reply(await haCall(String(p.domain), String(p.service), (p.data as Record<string, unknown>) ?? {}));
          default: return reply(undefined, `Unknown request "${m.type}".`);
        }
      } catch (err) {
        reply(undefined, (err as Error).message);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [saved, widgetId, onTitle, onResize, onClose]);

  // Live data from Jarvis (build_widget send_data).
  useEffect(() => {
    const onData = (e: Event) => {
      const { id, data } = (e as CustomEvent<{ id: string; data: unknown }>).detail ?? {};
      if (id !== widgetId) return;
      frameRef.current?.contentWindow?.postMessage({ __jw: 1, type: 'data', payload: data }, '*');
    };
    window.addEventListener('jarvis:widget-data', onData);
    return () => window.removeEventListener('jarvis:widget-data', onData);
  }, [widgetId]);

  // Theme changes.
  useEffect(() => {
    const obs = new MutationObserver(() => {
      frameRef.current?.contentWindow?.postMessage({ __jw: 1, type: 'theme', payload: { accent: readAccent() } }, '*');
    });
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] });
    return () => obs.disconnect();
  }, []);

  const [errorFor, setErrorFor] = useState(srcDoc);
  if (errorFor !== srcDoc) {
    setErrorFor(srcDoc);
    setRuntimeError(null);
  }

  if (config?.building) return <Fabricating label={config.label} />;

  if (config?.error && !saved) {
    return (
      <div className="flex h-full flex-col justify-center gap-3 p-4">
        <p className="hud-font text-[14px]" style={{ color: 'var(--hud-amber)' }}>The widget could not be built.</p>
        <p className="text-[12.5px]" style={{ color: 'var(--hud-ink-dim)' }}>{config.error}</p>
        {config.label && (
          <div>
            <HudButton onClick={() => buildInBackground({ id: widgetId, description: config.label ?? '' })}>Try again</HudButton>
          </div>
        )}
      </div>
    );
  }

  if (!saved) {
    return (
      <div className="flex h-full items-center justify-center p-4 text-center text-[13px]" style={{ color: 'var(--hud-ink-dim)' }}>
        This widget is no longer in the library. Ask Jarvis to build it again.
      </div>
    );
  }

  return (
    <div className="relative h-full w-full">
      <iframe
        ref={frameRef}
        key={saved.updatedAt}
        title={saved.name}
        srcDoc={srcDoc}
        sandbox="allow-scripts allow-forms"
        className="block h-full w-full border-0 bg-transparent"
        style={{ colorScheme: 'dark' }}
      />
      {(runtimeError || config?.error) && (
        <motion.div
          initial={{ y: 20, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          className="absolute inset-x-2 bottom-2 flex items-center gap-2 px-3 py-2 text-[12px]"
          style={{ background: 'rgba(30,14,0,0.92)', border: '1px solid rgba(255,181,71,0.45)' }}
        >
          <span className="min-w-0 flex-1 truncate" style={{ color: 'var(--hud-amber)' }} title={runtimeError ?? config?.error}>
            {runtimeError ?? config?.error}
          </span>
          {runtimeError && (
            <button
              type="button"
              className="hud-font shrink-0 text-[11px] font-semibold tracking-[0.08em] underline-offset-2 hover:underline"
              style={{ color: 'var(--hud-ink)' }}
              onClick={() => {
                buildInBackground({ id: widgetId, description: saved.description, previous: saved, change: `Fix this runtime error: ${runtimeError}`, announce: false });
                setRuntimeError(null);
              }}
            >
              Repair
            </button>
          )}
          <button type="button" aria-label="Dismiss" className="shrink-0 px-1" style={{ color: 'var(--hud-ink-dim)' }} onClick={() => setRuntimeError(null)}>×</button>
        </motion.div>
      )}
    </div>
  );
}

/** Shown while the builder writes the widget: a blueprint being drafted. */
function Fabricating({ label }: { label?: string }) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const t = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <div
      className="relative flex h-full flex-col items-center justify-center gap-4 overflow-hidden p-5 text-center"
      style={{
        backgroundImage:
          'linear-gradient(rgba(var(--accent-rgb),0.07) 1px, transparent 1px), linear-gradient(90deg, rgba(var(--accent-rgb),0.07) 1px, transparent 1px)',
        backgroundSize: '18px 18px',
      }}
    >
      <motion.div
        aria-hidden
        className="absolute inset-x-0 h-16"
        style={{ background: 'linear-gradient(180deg, transparent, rgba(var(--accent-rgb),0.12), transparent)' }}
        animate={{ top: ['-20%', '110%'] }}
        transition={{ duration: 2.2, repeat: Infinity, ease: 'linear' }}
      />
      <svg width="64" height="64" viewBox="0 0 64 64" aria-hidden>
        <motion.g animate={{ rotate: 360 }} transition={{ duration: 6, repeat: Infinity, ease: 'linear' }} style={{ originX: '32px', originY: '32px' }}>
          <circle cx="32" cy="32" r="28" fill="none" stroke="rgba(var(--accent-rgb),0.35)" strokeDasharray="4 6" />
        </motion.g>
        <motion.g animate={{ rotate: -360 }} transition={{ duration: 3, repeat: Infinity, ease: 'linear' }} style={{ originX: '32px', originY: '32px' }}>
          <path d="M32 10a22 22 0 0 1 22 22" fill="none" stroke="rgb(var(--accent-rgb))" strokeWidth="2" />
        </motion.g>
        <rect x="27" y="27" width="10" height="10" fill="none" stroke="rgb(var(--accent-rgb))" transform="rotate(45 32 32)" />
      </svg>
      <div className="relative">
        <p className="hud-font text-[14px] font-semibold tracking-[0.06em]" style={{ color: 'var(--hud-ink)' }}>
          Writing your widget
        </p>
        {label && (
          <p className="mx-auto mt-1 max-w-[260px] text-[12px] leading-snug" style={{ color: 'var(--hud-ink-dim)' }}>
            {label.length > 140 ? `${label.slice(0, 140)}…` : label}
          </p>
        )}
        <p className="hud-num mt-2 text-[11px]" style={{ color: 'rgba(var(--accent-rgb),0.8)' }}>{elapsed}s</p>
      </div>
    </div>
  );
}
