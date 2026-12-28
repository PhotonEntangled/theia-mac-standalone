'use client';

import '@xterm/xterm/css/xterm.css';
import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';

function resolveTerminalWsUrl(): string {
  if (typeof window === 'undefined') return '';
  const explicit = process.env.NEXT_PUBLIC_SPINE_WS_URL?.trim();
  if (explicit) return `${explicit.replace(/\/+$/, '')}/api/aletheia/terminal/ws`;
  const isLocalHost = window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost';
  if (isLocalHost) {
    return 'wss://127.0.0.1:30190/api/aletheia/terminal/ws';
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/api/aletheia/terminal/ws`;
}

export function TerminalTab() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [status, setStatus] = useState<'connecting' | 'connected' | 'closed' | 'error'>('connecting');
  const [sessionNonce, setSessionNonce] = useState(0);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 12.5,
      fontFamily: 'ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace',
      theme: {
        background: '#080b10',
        foreground: '#e2e8f0',
        cursor: '#38bdf8',
      },
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(el);
    fitAddon.fit();

    setStatus('connecting');
    const wsUrl = resolveTerminalWsUrl();
    const ws = new WebSocket(wsUrl);

    ws.onopen = () => {
      setStatus('connected');
      fitAddon.fit();
      ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
    };

    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        term.write(ev.data);
      } else if (ev.data instanceof Blob) {
        void ev.data.text().then((txt) => term.write(txt));
      }
    };

    ws.onerror = () => {
      setStatus('error');
    };

    ws.onclose = () => {
      setStatus('closed');
      term.writeln('\r\n\x1b[90m[Spine PTY session closed]\x1b[0m');
    };

    const dataSub = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(data);
      }
    });

    const ro = new ResizeObserver(() => {
      fitAddon.fit();
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      dataSub.dispose();
      ws.close();
      term.dispose();
    };
  }, [sessionNonce]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#080b10]">
      <div className="flex items-center justify-between border-b border-white/10 bg-[#0b0e14] px-3 py-1.5 text-[11px]">
        <div className="flex items-center gap-2">
          <span
            className={`h-2 w-2 rounded-full ${
              status === 'connected'
                ? 'bg-emerald-400'
                : status === 'connecting'
                  ? 'animate-pulse bg-cyan-400'
                  : 'bg-red-400'
            }`}
          />
          <span className="font-mono text-neutral-300">aletheia-server · bash</span>
          <span className="font-mono text-[10px] text-neutral-500">{status}</span>
        </div>
        <button
          type="button"
          onClick={() => setSessionNonce((n) => n + 1)}
          className="cursor-pointer rounded border border-white/10 px-2 py-0.5 text-[11px] text-neutral-300 hover:bg-white/[0.06]"
        >
          Reconnect
        </button>
      </div>
      <div ref={hostRef} className="min-h-0 flex-1 p-2" />
    </div>
  );
}
