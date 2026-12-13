'use client';

/**
 * Executive Brief / Pre-Accept Decision Triage HUD Widget.
 * Distills dense multi-topic messages into a scannable Bottom Line,
 * <=3 Must-Knows/Gotchas (with verbatim source quotes), and <=7 checkable
 * actions (Accept / Hold / Question) with 1-click dispatch to Agent Teams.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { sfx } from '../../../lib/sfx';
import { getTrace } from '../../../lib/trace';
import type { ExecutiveBriefPayload } from '../../../api/aletheia/triage/route';

type DecisionState = 'accept' | 'hold' | 'question';

declare global {
  interface Window {
    __aletheiaPendingTriage?: { text: string; contextLabel?: string } | null;
  }
}

function severityColor(sev: 'high' | 'medium' | 'info'): string {
  if (sev === 'high') return 'var(--jv-bad)';
  if (sev === 'medium') return 'var(--jv-warn)';
  return 'rgb(var(--accent-rgb))';
}

export function ExecutiveBriefWidget() {
  const [inputText, setInputText] = useState('');
  const [contextLabel, setContextLabel] = useState('Message Triage');
  const [brief, setBrief] = useState<ExecutiveBriefPayload | null>(null);
  const [decisions, setDecisions] = useState<Record<string, DecisionState>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [expandedQuotes, setExpandedQuotes] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(false);
  const [dispatching, setDispatching] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const runTriage = useCallback(async (rawText: string, label = 'Message Triage') => {
    const text = rawText.trim();
    if (!text) return;
    sfx('click_sfx', 0.4);
    setLoading(true);
    setStatusMsg(null);
    setContextLabel(label);
    try {
      const res = await fetch('/api/aletheia/triage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, contextLabel: label }),
      });
      const data = (await res.json()) as { ok?: boolean; brief?: ExecutiveBriefPayload; error?: string };
      if (!res.ok || !data.brief) {
        setStatusMsg(data.error || 'Could not triage message');
        return;
      }
      setBrief(data.brief);
      const initial: Record<string, DecisionState> = {};
      for (const item of data.brief.items) {
        initial[item.code] = item.needsDecision ? 'hold' : 'accept';
      }
      setDecisions(initial);
      setNotes({});
      setExpandedQuotes({});
    } catch {
      setStatusMsg('Triage service unreachable');
    } finally {
      setLoading(false);
    }
  }, []);

  const triageLastReply = useCallback(async () => {
    const trace = getTrace();
    const lastSaid = [...trace].reverse().find((e) => e.kind === 'said' && e.title.trim().length > 0);
    if (lastSaid) {
      setInputText(lastSaid.title);
      await runTriage(lastSaid.title, 'Latest Comms Log Reply');
      return;
    }
    try {
      const res = await fetch('/api/aletheia/hud-thread', { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as { messages?: Array<{ role?: string; text?: string }> };
        const lastRemote = [...(data.messages ?? [])].reverse().find((m) => m.role === 'assistant' && m.text?.trim());
        if (lastRemote?.text) {
          setInputText(lastRemote.text);
          await runTriage(lastRemote.text, 'Latest Spine Reply');
          return;
        }
      }
    } catch {
      /* ignore */
    }
    setStatusMsg('No recent assistant reply found; paste text above.');
  }, [runTriage]);

  useEffect(() => {
    const pending = window.__aletheiaPendingTriage;
    if (pending?.text) {
      window.__aletheiaPendingTriage = null;
      setInputText(pending.text);
      void runTriage(pending.text, pending.contextLabel || 'Comms Log Reply');
    }
    const onOpenTriage = (ev: Event) => {
      const detail = (ev as CustomEvent<{ text?: string; contextLabel?: string }>).detail;
      if (!detail?.text) return;
      window.__aletheiaPendingTriage = null;
      setInputText(detail.text);
      void runTriage(detail.text, detail.contextLabel || 'Comms Log Reply');
    };
    window.addEventListener('jarvis:open-triage', onOpenTriage);
    return () => window.removeEventListener('jarvis:open-triage', onOpenTriage);
  }, [runTriage]);

  const acceptedItems = useMemo(
    () => (brief?.items ?? []).filter((it) => decisions[it.code] === 'accept'),
    [brief, decisions],
  );
  const questionItems = useMemo(
    () => (brief?.items ?? []).filter((it) => decisions[it.code] === 'question'),
    [brief, decisions],
  );

  const dispatchAccepted = useCallback(async () => {
    if (!brief || acceptedItems.length === 0 || dispatching) return;
    sfx('select_confirm', 0.5);
    setDispatching(true);
    setStatusMsg(null);
    const title = `Brief: ${acceptedItems.map((i) => i.title).slice(0, 2).join(' + ')}${acceptedItems.length > 2 ? ` (+${acceptedItems.length - 2})` : ''}`;
    const descLines = [
      `Bottom line: ${brief.bottomLine}`,
      '',
      'Approved items (Gate A pre-triage accepted):',
      ...acceptedItems.map((it) => `- [${it.code}] ${it.title}: ${it.goalPrompt}`),
    ];
    if (brief.mustKnows.length > 0) {
      descLines.push('', 'Acknowledged Must-Knows:', ...brief.mustKnows.map((k) => `- [${k.code}/${k.severity}] ${k.point}`));
    }
    try {
      const res = await fetch('/api/aletheia/factory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'dispatch',
          title: title.slice(0, 120),
          description: descLines.join('\n'),
          labels: ['executive-brief'],
          priority: 'high',
          executeNow: true,
        }),
      });
      if (res.ok) {
        setStatusMsg(`Dispatched ${acceptedItems.length} accepted item(s) to Agent Team.`);
        window.dispatchEvent(new CustomEvent('jarvis:aletheia-factory-updated'));
      } else {
        setStatusMsg('Dispatch failed: check Agent Team server connection.');
      }
    } catch {
      setStatusMsg('Unable to reach Agent Team server.');
    } finally {
      setDispatching(false);
    }
  }, [acceptedItems, brief, dispatching]);

  const sendQuestions = useCallback(() => {
    if (questionItems.length === 0) return;
    sfx('click_sfx', 0.4);
    const prompt = [
      'Before I approve, please clarify these items:',
      ...questionItems.map((it) => `- [${it.code}] ${it.title}${notes[it.code]?.trim() ? `: ${notes[it.code].trim()}` : ''}`),
    ].join('\n');
    void navigator.clipboard?.writeText(prompt).catch(() => {});
    window.dispatchEvent(new CustomEvent('jarvis:hud-paste', { detail: { text: prompt } }));
    setStatusMsg(`Copied ${questionItems.length} question(s) to clipboard & sent to HUD.`);
  }, [notes, questionItems]);

  return (
    <div className="flex h-full min-h-0 flex-col gap-2 text-[11.5px] text-[var(--jv-ink)]" onPointerDown={(e) => e.stopPropagation()}>
      {/* Input / Trigger Strip */}
      <div className="flex shrink-0 flex-col gap-1.5">
        <textarea
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          placeholder="Paste a dense message, proposal, or reply to distill before accepting..."
          rows={brief ? 2 : 4}
          className="w-full resize-none rounded-md border border-white/10 bg-black/35 px-2.5 py-1.5 text-[11px] leading-snug text-[var(--jv-ink)] outline-none focus:border-white/25"
        />
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              className="jv-btn sm"
              disabled={loading || !inputText.trim()}
              onClick={() => void runTriage(inputText, contextLabel)}
            >
              {loading ? 'Distilling…' : 'Distill Brief'}
            </button>
            <button
              type="button"
              className="jv-btn sm"
              disabled={loading}
              onClick={() => void triageLastReply()}
            >
              Triage Last Reply
            </button>
          </div>
          {brief && (
            <button
              type="button"
              className="jv-btn sm"
              onClick={() => { setBrief(null); setStatusMsg(null); }}
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {statusMsg && (
        <div className="shrink-0 rounded border border-white/10 bg-white/5 px-2.5 py-1 text-[10.5px] text-[var(--jv-mist)]">
          {statusMsg}
        </div>
      )}

      {/* Brief Content */}
      {brief ? (
        <div className="hud-scroll min-h-0 flex-1 space-y-2.5 overflow-y-auto pr-1">
          {/* Bottom Line */}
          <div className="rounded-lg border border-white/15 bg-black/35 px-2.5 py-2">
            <div className="font-mono text-[9.5px] uppercase tracking-[0.14em] text-[var(--jv-faint)]">
              Bottom Line · {brief.contextLabel}
            </div>
            <p className="mt-0.5 text-[12px] font-medium leading-snug text-[var(--jv-ink)]">{brief.bottomLine}</p>
          </div>

          {/* Must-Knows / Gotchas */}
          {brief.mustKnows.length > 0 && (
            <div className="space-y-1">
              <div className="font-mono text-[9.5px] uppercase tracking-[0.14em] text-[var(--jv-faint)]">
                Must-Knows Before Accepting
              </div>
              {brief.mustKnows.map((k) => (
                <div key={k.code} className="rounded-md border border-white/10 bg-black/25 px-2.5 py-1.5">
                  <div className="flex items-start gap-2">
                    <span
                      className="mt-0.5 shrink-0 rounded px-1 py-px font-mono text-[9.5px] font-semibold uppercase"
                      style={{ color: severityColor(k.severity), border: `1px solid ${severityColor(k.severity)}` }}
                    >
                      {k.code}
                    </span>
                    <span className="min-w-0 flex-1 text-[11px] leading-snug text-[var(--jv-ink)]">{k.point}</span>
                    {k.sourceQuote && (
                      <button
                        type="button"
                        className="shrink-0 font-mono text-[9.5px] text-[var(--jv-faint)] hover:text-[var(--jv-ink)]"
                        onClick={() => setExpandedQuotes((p) => ({ ...p, [k.code]: !p[k.code] }))}
                      >
                        {expandedQuotes[k.code] ? 'hide' : 'quote'}
                      </button>
                    )}
                  </div>
                  {expandedQuotes[k.code] && k.sourceQuote && (
                    <div className="mt-1 border-l border-white/20 pl-2 text-[10px] italic text-[var(--jv-faint)]">
                      “{k.sourceQuote}”
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Checkable Action Items */}
          {brief.items.length > 0 && (
            <div className="space-y-1.5">
              <div className="font-mono text-[9.5px] uppercase tracking-[0.14em] text-[var(--jv-faint)]">
                Decisions &amp; Actions ({acceptedItems.length} Accept · {questionItems.length} Question)
              </div>
              {brief.items.map((it) => {
                const state = decisions[it.code] ?? 'hold';
                return (
                  <div key={it.code} className="rounded-md border border-white/10 bg-black/30 px-2.5 py-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-[10px] text-[var(--jv-faint)]">{it.code}</span>
                          <span className="font-medium text-[var(--jv-ink)]">{it.title}</span>
                          <span className="rounded bg-white/5 px-1 font-mono text-[9px] uppercase text-[var(--jv-faint)]">
                            {it.effort}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[10.5px] leading-snug text-[var(--jv-mist)]">{it.impact}</p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1 font-mono text-[9.5px]">
                        {(['accept', 'hold', 'question'] as const).map((st) => {
                          const active = state === st;
                          const color = st === 'accept' ? 'var(--jv-ok)' : st === 'question' ? 'var(--jv-warn)' : 'var(--jv-faint)';
                          return (
                            <button
                              key={st}
                              type="button"
                              onClick={() => setDecisions((p) => ({ ...p, [it.code]: st }))}
                              className="rounded px-1.5 py-0.5 capitalize"
                              style={{
                                border: `1px solid ${active ? color : 'rgba(255,255,255,0.12)'}`,
                                background: active ? 'rgba(255,255,255,0.08)' : 'transparent',
                                color: active ? color : 'var(--jv-faint)',
                              }}
                            >
                              {st === 'question' ? '?' : st}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    {state === 'question' && (
                      <input
                        type="text"
                        value={notes[it.code] ?? ''}
                        onChange={(e) => setNotes((p) => ({ ...p, [it.code]: e.target.value }))}
                        placeholder="Optional note or question..."
                        className="mt-1.5 w-full rounded border border-white/10 bg-black/40 px-2 py-1 text-[10.5px] text-[var(--jv-ink)] outline-none"
                      />
                    )}
                    {it.sourceQuote && (
                      <div className="mt-1 flex justify-end">
                        <button
                          type="button"
                          className="font-mono text-[9px] text-[var(--jv-faint)] hover:text-[var(--jv-ink)]"
                          onClick={() => setExpandedQuotes((p) => ({ ...p, [it.code]: !p[it.code] }))}
                        >
                          {expandedQuotes[it.code] ? 'hide source' : 'source quote'}
                        </button>
                      </div>
                    )}
                    {expandedQuotes[it.code] && it.sourceQuote && (
                      <div className="mt-1 border-l border-white/20 pl-2 text-[10px] italic text-[var(--jv-faint)]">
                        “{it.sourceQuote}”
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <div className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-white/10 p-4 text-center text-[11px] text-[var(--jv-faint)]">
          Paste any dense message or click “Triage Last Reply” to extract Must-Knows and checkable actions before accepting.
        </div>
      )}

      {/* Seamless Handoff Footer */}
      {brief && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-white/10 pt-2">
          <button
            type="button"
            className="jv-btn sm"
            disabled={questionItems.length === 0}
            onClick={sendQuestions}
          >
            Ask Questions ({questionItems.length})
          </button>
          <button
            type="button"
            className="jv-btn sm"
            disabled={acceptedItems.length === 0 || dispatching}
            onClick={() => void dispatchAccepted()}
            style={{ borderColor: acceptedItems.length > 0 ? 'var(--jv-ok)' : undefined }}
          >
            {dispatching ? 'Dispatching…' : `Dispatch Accepted (${acceptedItems.length}) → Team`}
          </button>
        </div>
      )}
    </div>
  );
}
