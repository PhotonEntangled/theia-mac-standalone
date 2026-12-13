'use client';

import { useEffect, useState } from 'react';
import { HEADLINES_START, headlinesAfter, headlinesView, loadHeadlines, type HeadlinesState } from '../../../lib/widgetStates';
import { ErrorNote } from '../../ErrorNote';
import { WidgetNotice } from './WidgetNotice';

/** Rotating world-news headlines from the existing /api/news-headlines
 *  route (BBC RSS — free, no key). A failed request stops the spinner and
 *  offers a retry (A118); headlines already on screen stay, marked as not updating. */
export function HeadlinesWidget() {
  const [state, setState] = useState<HeadlinesState>(HEADLINES_START);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [index, setIndex] = useState(0);
  const items = state.items ?? [];

  useEffect(() => {
    let alive = true;
    const load = async () => {
      const result = await loadHeadlines((url) => fetch(url));
      if (!alive) return;
      setState((prev) => headlinesAfter(prev, result));
      setLoading(false);
    };
    void load();
    const interval = window.setInterval(load, 5 * 60_000);
    return () => { alive = false; window.clearInterval(interval); };
  }, [attempt]);

  const count = items.length;
  useEffect(() => {
    if (count === 0) return;
    const t = window.setInterval(() => setIndex((i) => (i + 1) % count), 8000);
    return () => window.clearInterval(t);
  }, [count]);

  const retry = () => { setLoading(true); setAttempt((n) => n + 1); };
  const view = headlinesView(state, loading);

  if (view === 'loading') {
    return <div className="h-full flex items-center justify-center"><div className="w-5 h-5 rounded-full border border-cyan-400/40 border-t-cyan-400 animate-spin" /></div>;
  }
  if (view === 'failed') {
    return (
      <div className="h-full flex items-center">
        <ErrorNote compact tone="warn" className="w-full" error={state.reason || 'The request failed'} what="load the headlines" service="the news feed" onRetry={retry} />
      </div>
    );
  }
  if (view === 'empty') {
    return <WidgetNotice title="No headlines right now" actionLabel="Check again" onAction={retry} />;
  }

  // The list can get shorter between refreshes; keep the position inside it.
  const at = index % items.length;
  const current = items[at];
  const nextThree = [1, 2, 3].map((o) => items[(at + o) % items.length]);
  const tint = state.failed ? 'var(--jv-warn, #ffb547)' : 'var(--accent-hex, #22d3ee)';

  return (
    <div className="flex flex-col h-full gap-2">
      {/* Featured headline */}
      <button
        onClick={() => window.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { page: 'news' } }))}
        className="text-left group"
      >
        <div className="flex items-center gap-1.5 mb-1">
          <span className={`w-1 h-1 rounded-full ${state.failed ? '' : 'animate-pulse'}`} style={{ background: tint }} />
          <span className="font-mono text-[8px] uppercase tracking-[0.3em]" style={{ color: tint }}>
            {state.failed ? 'Not updating' : 'Live'} · {at + 1}/{items.length}
          </span>
        </div>
        <p className="font-mono text-[12px] text-white/85 leading-snug group-hover:text-cyan-300 transition-colors line-clamp-3">
          {current.title}
        </p>
      </button>

      {state.failed && (
        <button
          type="button"
          onClick={retry}
          title={state.reason || undefined}
          className="self-start font-mono text-[9px] text-white/50 underline underline-offset-4 hover:text-white/90"
        >
          {loading ? 'Checking…' : 'Could not refresh. Try again'}
        </button>
      )}

      {/* Upcoming */}
      <div className="mt-auto flex flex-col gap-1 border-t border-white/5 pt-1.5">
        {nextThree.map((h, i) => (
          <p key={i} className="font-mono text-[9px] text-white/30 truncate">· {h.title}</p>
        ))}
      </div>
    </div>
  );
}
