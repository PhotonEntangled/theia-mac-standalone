'use client';

import { useEffect, useState } from 'react';
import { TracedPath } from '../../fx/reveal';
import { pricesAsOf } from '../../../lib/widgetStates';
import { ErrorNote } from '../../ErrorNote';

interface Quote {
  symbol: string;
  price?: number;
  change?: number;
  changePct?: number;
  up?: boolean;
  sparkline?: number[];
  error?: string;
}

function Sparkline({ data, up, order = 0 }: { data: number[]; up: boolean; order?: number }) {
  if (!data || data.length < 2) return null;
  const min = Math.min(...data);
  const max = Math.max(...data);
  const range = max - min || 1;
  const d = data
    .map((v, i) => `${i ? 'L' : 'M'}${((i / (data.length - 1)) * 60).toFixed(1)},${(16 - ((v - min) / range) * 14).toFixed(1)}`)
    .join(' ');
  const color = up ? 'rgb(var(--accent-rgb))' : 'var(--hud-red)';
  return (
    <svg viewBox="0 0 60 18" width="60" height="18" className="shrink-0 overflow-visible">
      {/* The baseline is there first; the core then feeds particles in to draw the line. */}
      <line x1="0" x2="60" y1="17.5" y2="17.5" stroke="rgba(255,255,255,0.1)" strokeDasharray="1 3" />
      <TracedPath d={d} fill="none" stroke={color} strokeWidth="1.2" opacity="0.9" order={order} style={{ filter: `drop-shadow(0 0 3px ${color})` }} />
    </svg>
  );
}

/** Live quotes for a configurable symbol list (Yahoo Finance via the existing
 *  /api/stock-quote route — no API key required). */
export function StocksWidget({ config }: { config?: Record<string, unknown> }) {
  const [quotes, setQuotes] = useState<Quote[] | null>(null);
  // When the prices on screen were fetched, and why the latest refresh failed, if it did (A118).
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [failure, setFailure] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [, setTick] = useState(0);

  const symbols = typeof config?.symbols === 'string' && config.symbols.trim()
    ? config.symbols
    : 'AAPL,TSLA,NVDA,MSFT,SPY';

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch(`/api/stock-quote?symbols=${encodeURIComponent(symbols)}`);
        const data = await res.json().catch(() => null) as { quotes?: Quote[]; error?: string } | null;
        if (!alive) return;
        const got = res.ok && Array.isArray(data?.quotes) ? data.quotes : null;
        if (got && got.some((q) => typeof q.price === 'number')) {
          setQuotes(got);
          setUpdatedAt(Date.now());
          setFailure('');
        } else if (got) {
          // A reply with no price in it is not a good set of prices: keep the last one and its time.
          setQuotes((prev) => prev ?? got);
          setFailure(got[0]?.error || 'No prices came back');
        } else {
          setFailure(data?.error || `HTTP ${res.status}`);
        }
      } catch (err) {
        if (alive) setFailure(err instanceof Error ? err.message : String(err));
      }
    };
    void load();
    const interval = window.setInterval(load, 60_000);
    return () => { alive = false; window.clearInterval(interval); };
  }, [symbols, attempt]);

  // Redraw once a minute so the "as of" line can turn stale on its own.
  useEffect(() => {
    const t = window.setInterval(() => setTick((n) => n + 1), 60_000);
    return () => window.clearInterval(t);
  }, []);

  if (quotes === null && failure) {
    return (
      <div className="h-full flex items-center">
        <ErrorNote compact tone="warn" className="w-full" error={failure} what="load the prices" service="the market data service"
          onRetry={() => { setFailure(''); setAttempt((n) => n + 1); }} />
      </div>
    );
  }
  if (quotes === null) {
    return <div className="h-full flex items-center justify-center"><div className="w-5 h-5 rounded-full border border-cyan-400/40 border-t-cyan-400 animate-spin" /></div>;
  }

  const asOf = pricesAsOf(updatedAt, !!failure);

  return (
    <div className="flex flex-col">
      {asOf.text && (
        <p className="pb-1 text-[10.5px]" style={{ color: asOf.stale ? 'var(--jv-warn, #ffb547)' : 'var(--hud-ink-faint)' }} title={failure || undefined}>
          {asOf.text}
        </p>
      )}
      {quotes.map((q, row) => (
        <div key={q.symbol} className="flex items-center gap-3 py-2 border-b border-white/5 last:border-0">
          <span className="hud-font w-12 shrink-0 text-[12.5px] font-semibold" style={{ color: 'var(--hud-ink)' }}>{q.symbol}</span>
          {q.error ? (
            <span className="flex-1 text-[11.5px]" style={{ color: 'var(--hud-ink-faint)' }} title={q.error}>No quote right now</span>
          ) : (
            <>
              <Sparkline data={q.sparkline ?? []} up={!!q.up} order={row} />
              <span className="hud-num ml-auto text-[13px]" style={{ color: 'var(--hud-ink)' }}>{q.price?.toFixed(2)}</span>
              <span
                className="hud-num w-16 shrink-0 text-right text-[11.5px]"
                style={{ color: q.up ? 'var(--hud-mint)' : 'var(--hud-red)' }}
              >
                {q.up ? '▲' : '▼'} {Math.abs(q.changePct ?? 0).toFixed(2)}%
              </span>
            </>
          )}
        </div>
      ))}
    </div>
  );
}
