'use client';

/**
 * Zero-dependency Frontier Markdown Renderer for THEIA Pod `plan.md` artifacts.
 * Renders colored GFM callout alerts ([!IMPORTANT], [!WARNING], [!CAUTION], [!TIP], [!NOTE]),
 * visual Mermaid flowchart step-graphs, styled ownership tables, [NEW]/[MODIFY]/[DELETE] badges,
 * gate checkboxes, and fenced code blocks inside the Jarvis Aletheia HUD.
 */

import React, { useMemo, useState } from 'react';

interface PlanMarkdownRendererProps {
  content: string;
}

type AlertKind = 'IMPORTANT' | 'WARNING' | 'CAUTION' | 'TIP' | 'NOTE';

const ALERT_STYLES: Record<AlertKind, { border: string; bg: string; label: string; badge: string }> = {
  IMPORTANT: {
    border: 'rgba(168, 85, 247, 0.55)',
    bg: 'rgba(168, 85, 247, 0.10)',
    label: '#d8b4fe',
    badge: 'IMPORTANT',
  },
  WARNING: {
    border: 'rgba(245, 158, 11, 0.55)',
    bg: 'rgba(245, 158, 11, 0.10)',
    label: '#fcd34d',
    badge: 'WARNING',
  },
  CAUTION: {
    border: 'rgba(239, 68, 68, 0.55)',
    bg: 'rgba(239, 68, 68, 0.10)',
    label: '#fca5a5',
    badge: 'CAUTION',
  },
  TIP: {
    border: 'rgba(16, 185, 129, 0.55)',
    bg: 'rgba(16, 185, 129, 0.10)',
    label: '#6ee7b7',
    badge: 'TIP',
  },
  NOTE: {
    border: 'rgba(56, 189, 248, 0.55)',
    bg: 'rgba(56, 189, 248, 0.10)',
    label: '#7dd3fc',
    badge: 'NOTE',
  },
};

function renderInline(text: string): React.ReactNode {
  const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`|\[NEW\]|\[MODIFY\]|\[DELETE\])/g;
  const parts = text.split(tokenRe);
  return parts.map((part, idx) => {
    if (!part) return null;
    if (part === '[NEW]') {
      return (
        <span
          key={idx}
          className="mx-0.5 inline-block rounded border border-emerald-400/40 bg-emerald-500/15 px-1 py-0.2 font-mono text-[9px] font-semibold text-emerald-300"
        >
          NEW
        </span>
      );
    }
    if (part === '[MODIFY]') {
      return (
        <span
          key={idx}
          className="mx-0.5 inline-block rounded border border-amber-400/40 bg-amber-500/15 px-1 py-0.2 font-mono text-[9px] font-semibold text-amber-200"
        >
          MODIFY
        </span>
      );
    }
    if (part === '[DELETE]') {
      return (
        <span
          key={idx}
          className="mx-0.5 inline-block rounded border border-red-400/40 bg-red-500/15 px-1 py-0.2 font-mono text-[9px] font-semibold text-red-300"
        >
          DELETE
        </span>
      );
    }
    if (part.startsWith('**') && part.endsWith('**')) {
      return (
        <strong key={idx} className="font-semibold text-[var(--jv-ink)]">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code
          key={idx}
          className="rounded border border-white/10 bg-white/[0.06] px-1 py-0.2 font-mono text-[9.5px] text-cyan-200"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

interface ParsedFlow {
  direction: 'LR' | 'TD';
  edges: Array<{ fromLabel: string; toLabel: string; edgeLabel?: string }>;
}

function parseMermaidFlowchart(code: string): ParsedFlow | null {
  const lines = code
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('%%'));
  if (lines.length === 0) return null;
  const header = lines[0];
  const dirMatch = /^(?:flowchart|graph)\s+(LR|RL|TD|TB)/i.exec(header);
  if (!dirMatch) return null;
  const direction: 'LR' | 'TD' = dirMatch[1].toUpperCase() === 'LR' || dirMatch[1].toUpperCase() === 'RL' ? 'LR' : 'TD';

  const labels = new Map<string, string>();
  const registerNode = (raw: string): string => {
    const trimmed = raw.trim();
    const m = /^([A-Za-z0-9_-]+)\s*(?:\["([^"]+)"\]|\[([^\]]+)\]|\("([^"]+)"\)|\(([^)]+)\)|\{([^}]+)\})?$/.exec(trimmed);
    if (!m) return trimmed;
    const id = m[1];
    const lbl = m[2] || m[3] || m[4] || m[5] || m[6];
    if (lbl) labels.set(id, lbl.replace(/<br\s*\/?>/gi, ' · ').trim());
    return labels.get(id) || id;
  };

  const edges: Array<{ fromLabel: string; toLabel: string; edgeLabel?: string }> = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    const edgeMatch = /^(.+?)\s*-->(?:\|([^|]+)\|)?\s*(.+)$/.exec(line);
    if (edgeMatch) {
      const fromLabel = registerNode(edgeMatch[1]);
      const toLabel = registerNode(edgeMatch[3]);
      edges.push({ fromLabel, toLabel, edgeLabel: edgeMatch[2]?.trim() });
    } else {
      registerNode(line);
    }
  }
  if (edges.length === 0) return null;
  return { direction, edges };
}

function MermaidFlowBlock({ code }: { code: string }) {
  const parsed = useMemo(() => parseMermaidFlowchart(code), [code]);
  if (!parsed) {
    return (
      <pre className="my-2 overflow-x-auto rounded-lg border border-cyan-500/20 bg-black/55 p-2 font-mono text-[9.5px] text-cyan-200/90">
        {code}
      </pre>
    );
  }
  return (
    <div className="my-2 rounded-lg border border-cyan-500/25 bg-[#060f1e]/90 p-2.5">
      <div className="mb-1.5 flex items-center justify-between font-mono text-[8.5px] uppercase tracking-wider text-cyan-300/80">
        <span>Architecture Flow ({parsed.direction})</span>
        <span>Mermaid</span>
      </div>
      <div className={parsed.direction === 'LR' ? 'flex flex-wrap items-center gap-1.5' : 'flex flex-col gap-1.5'}>
        {parsed.edges.map((e, idx) => (
          <div key={idx} className="flex flex-wrap items-center gap-1.5 font-mono text-[9.5px]">
            <span className="rounded-md border border-white/15 bg-white/[0.06] px-2 py-1 text-[var(--jv-ink)]">
              {e.fromLabel}
            </span>
            <span className="flex items-center gap-1 text-cyan-300">
              {e.edgeLabel ? (
                <span className="rounded bg-cyan-500/15 px-1 py-0.5 text-[8.5px] text-cyan-200">
                  {e.edgeLabel}
                </span>
              ) : null}
              <span>→</span>
            </span>
            <span className="rounded-md border border-cyan-400/30 bg-cyan-500/10 px-2 py-1 text-cyan-100">
              {e.toLabel}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

type Block =
  | { type: 'heading'; level: number; text: string }
  | { type: 'alert'; kind: AlertKind; lines: string[] }
  | { type: 'code'; lang: string; code: string }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'list'; items: Array<{ text: string; checkbox?: boolean }> }
  | { type: 'paragraph'; text: string };

function parseMarkdownBlocks(md: string): Block[] {
  const lines = md.split(/\r?\n/);
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim().toLowerCase();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ type: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    // GFM Alert callout: > [!IMPORTANT]
    const alertMatch = /^>\s*\[!(IMPORTANT|WARNING|CAUTION|TIP|NOTE)\]\s*$/i.exec(trimmed);
    if (alertMatch) {
      const kind = alertMatch[1].toUpperCase() as AlertKind;
      const bodyLines: string[] = [];
      i++;
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        bodyLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      blocks.push({ type: 'alert', kind, lines: bodyLines });
      continue;
    }

    // Heading
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      blocks.push({ type: 'heading', level: headingMatch[1].length, text: headingMatch[2].trim() });
      i++;
      continue;
    }

    // Table
    if (trimmed.startsWith('|') && i + 1 < lines.length && /^\|[\s:|-]+\|/.test(lines[i + 1].trim())) {
      const parseRow = (r: string) =>
        r
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const headers = parseRow(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(parseRow(lines[i]));
        i++;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // List / Checklist
    if (/^[-*]\s+/.test(trimmed)) {
      const items: Array<{ text: string; checkbox?: boolean }> = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        const itemText = lines[i].trim().replace(/^[-*]\s+/, '');
        const cb = /^\[(x| )\]\s*(.*)$/i.exec(itemText);
        if (cb) {
          items.push({ checkbox: cb[1].toLowerCase() === 'x', text: cb[2] });
        } else {
          items.push({ text: itemText });
        }
        i++;
      }
      blocks.push({ type: 'list', items });
      continue;
    }

    // Paragraph (or regular blockquote)
    const paraLines: string[] = [trimmed.replace(/^>\s?/, '')];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith('```') &&
      !lines[i].trim().startsWith('#') &&
      !lines[i].trim().startsWith('|') &&
      !/^[-*]\s+/.test(lines[i].trim()) &&
      !/^>\s*\[!(IMPORTANT|WARNING|CAUTION|TIP|NOTE)\]/i.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim().replace(/^>\s?/, ''));
      i++;
    }
    blocks.push({ type: 'paragraph', text: paraLines.join(' ') });
  }

  return blocks;
}

export function PlanMarkdownRenderer({ content }: PlanMarkdownRendererProps) {
  const [rawMode, setRawMode] = useState(false);
  const blocks = useMemo(() => parseMarkdownBlocks(content || ''), [content]);

  return (
    <div className="relative">
      <div className="mb-1.5 flex justify-end">
        <button
          type="button"
          onClick={() => setRawMode((v) => !v)}
          className="rounded border border-white/10 bg-white/[0.04] px-2 py-0.5 font-mono text-[9px] text-[var(--jv-faint)] hover:border-white/25 hover:text-[var(--jv-ink)]"
        >
          {rawMode ? 'Rendered View' : 'Raw Markdown'}
        </button>
      </div>

      {rawMode ? (
        <pre className="jv-scroll max-h-64 overflow-auto whitespace-pre-wrap rounded-lg border border-white/10 bg-black/50 p-2.5 font-mono text-[10px] leading-relaxed text-[var(--jv-mist)]">
          {content}
        </pre>
      ) : (
        <div className="jv-scroll max-h-72 space-y-2 overflow-y-auto rounded-lg border border-white/10 bg-black/45 p-3 text-[10.5px] leading-relaxed text-[var(--jv-mist)]">
          {blocks.map((block, idx) => {
            if (block.type === 'heading') {
              const cls =
                block.level === 1
                  ? 'border-b border-white/10 pb-1 font-mono text-[12px] font-bold text-[var(--jv-ink)]'
                  : block.level === 2
                    ? 'mt-2 font-mono text-[11px] font-semibold text-cyan-200'
                    : 'mt-1.5 font-mono text-[10.5px] font-semibold text-[var(--jv-ink)]';
              return (
                <div key={idx} className={cls}>
                  {renderInline(block.text)}
                </div>
              );
            }

            if (block.type === 'alert') {
              const st = ALERT_STYLES[block.kind];
              return (
                <div
                  key={idx}
                  className="rounded-lg border px-2.5 py-2"
                  style={{ borderColor: st.border, background: st.bg }}
                >
                  <div className="mb-0.5 font-mono text-[9px] font-bold tracking-wider" style={{ color: st.label }}>
                    {st.badge}
                  </div>
                  <div className="space-y-0.5 text-[10px] text-[var(--jv-ink)]">
                    {block.lines.map((line, li) => (
                      <p key={li}>{renderInline(line)}</p>
                    ))}
                  </div>
                </div>
              );
            }

            if (block.type === 'code') {
              if (block.lang === 'mermaid') {
                return <MermaidFlowBlock key={idx} code={block.code} />;
              }
              return (
                <div key={idx} className="overflow-hidden rounded-lg border border-white/10 bg-black/60">
                  {block.lang && (
                    <div className="border-b border-white/10 bg-white/[0.03] px-2 py-0.5 font-mono text-[8.5px] uppercase text-[var(--jv-faint)]">
                      {block.lang}
                    </div>
                  )}
                  <pre className="overflow-x-auto p-2 font-mono text-[9.5px] leading-snug text-emerald-200/90">
                    {block.code}
                  </pre>
                </div>
              );
            }

            if (block.type === 'table') {
              return (
                <div key={idx} className="overflow-x-auto rounded-lg border border-white/10">
                  <table className="w-full border-collapse text-left font-mono text-[9.5px]">
                    <thead>
                      <tr className="border-b border-white/10 bg-white/[0.05] text-[var(--jv-ink)]">
                        {block.headers.map((h, hi) => (
                          <th key={hi} className="px-2 py-1 font-semibold">
                            {renderInline(h)}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {block.rows.map((row, ri) => (
                        <tr key={ri} className="border-b border-white/5 last:border-b-0">
                          {row.map((cell, ci) => (
                            <td key={ci} className="px-2 py-1 align-top text-[var(--jv-mist)]">
                              {renderInline(cell)}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              );
            }

            if (block.type === 'list') {
              return (
                <ul key={idx} className="space-y-1 pl-1">
                  {block.items.map((item, ii) => (
                    <li key={ii} className="flex items-start gap-1.5">
                      {item.checkbox !== undefined ? (
                        <span
                          className="shrink-0 font-mono text-[9.5px]"
                          style={{ color: item.checkbox ? 'var(--jv-ok)' : 'var(--jv-warn)' }}
                        >
                          {item.checkbox ? '[x]' : '[ ]'}
                        </span>
                      ) : (
                        <span className="shrink-0 text-cyan-300">•</span>
                      )}
                      <span>{renderInline(item.text)}</span>
                    </li>
                  ))}
                </ul>
              );
            }

            return (
              <p key={idx} className="text-[10.5px] text-[var(--jv-mist)]">
                {renderInline(block.text)}
              </p>
            );
          })}
        </div>
      )}
    </div>
  );
}
