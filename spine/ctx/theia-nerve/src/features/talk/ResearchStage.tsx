import React, { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  BookOpen,
  ChevronDown,
  FileText,
  Highlighter,
  Layers,
  Loader2,
  Lock,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import type { VaultNoteDocument, VaultNoteSummary, VisualStagePayload } from './types';

interface ResearchStageProps {
  notes: VaultNoteSummary[];
  notesLoading: boolean;
  activeNote: VaultNoteDocument | null;
  noteLoading: boolean;
  noteError: string | null;
  highlightQuote: string | null;
  highlightLabel?: string | null;
  scrollHeading: string | null;
  scrollNonce: number;
  visual: VisualStagePayload | null;
  activeTab: 'note' | 'visual';
  onTabChange: (tab: 'note' | 'visual') => void;
  onSelectNote: (notePath: string) => void;
  onClearHighlight: () => void;
  onClose: () => void;
}

function splitFrontmatter(markdown: string): { meta: Array<{ key: string; value: string }>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(markdown);
  if (!m) return { meta: [], body: markdown };
  const meta: Array<{ key: string; value: string }> = [];
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.+)$/.exec(line.trim());
    if (kv && !kv[2].startsWith('[') && kv[2].length <= 90) {
      meta.push({ key: kv[1], value: kv[2].replace(/^["']|["']$/g, '').trim() });
    }
  }
  return { meta: meta.slice(0, 5), body: markdown.slice(m[0].length) };
}

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function slugifyHeading(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-');
}

function extractNodeText(children: React.ReactNode): string {
  if (typeof children === 'string' || typeof children === 'number') return String(children);
  if (Array.isArray(children)) return children.map(extractNodeText).join('');
  if (React.isValidElement<{ children?: React.ReactNode }>(children)) {
    return extractNodeText(children.props.children);
  }
  return '';
}

function findQuoteRange(source: string, quote: string): { start: number; end: number } | null {
  const trimmed = quote.trim();
  if (!trimmed || !source) return null;
  const lowerSrc = source.toLowerCase();
  const lowerQuote = trimmed.toLowerCase();

  // 1. Direct case-insensitive substring match
  const exactIdx = lowerSrc.indexOf(lowerQuote);
  if (exactIdx >= 0) {
    return { start: exactIdx, end: exactIdx + trimmed.length };
  }

  // 2. Whitespace-flexible regex match
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    const tryCounts = [words.length, Math.min(8, words.length), Math.min(5, words.length)];
    for (const count of tryCounts) {
      if (count < 2) continue;
      const pattern = words
        .slice(0, count)
        .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        .join('[\\s\u00a0]+');
      try {
        const re = new RegExp(pattern, 'i');
        const m = re.exec(source);
        if (m && m.index >= 0) {
          return { start: m.index, end: m.index + m[0].length };
        }
      } catch {
        // ignore invalid regex
      }
    }
  }
  return null;
}

function highlightChildren(
  children: React.ReactNode,
  quote: string | null,
  matchedRef: { current: boolean },
): React.ReactNode {
  if (!quote || !quote.trim()) return children;

  return React.Children.map(children, (child) => {
    if (typeof child === 'string') {
      const range = findQuoteRange(child, quote);
      if (!range) return child;
      const isFirst = !matchedRef.current;
      matchedRef.current = true;
      return (
        <>
          {child.slice(0, range.start)}
          <mark
            data-testid={isFirst ? 'research-highlight' : 'research-highlight-extra'}
            className="rounded bg-crimson-500/25 px-1 py-0.5 text-[#f8fafc] ring-1 ring-crimson-500/50"
          >
            {child.slice(range.start, range.end)}
          </mark>
          {child.slice(range.end)}
        </>
      );
    }
    if (React.isValidElement<{ children?: React.ReactNode }>(child) && child.props.children !== undefined) {
      return React.cloneElement(child, {
        children: highlightChildren(child.props.children, quote, matchedRef),
      });
    }
    return child;
  });
}

// ── Inline Obsidian/Silver/Crimson Mermaid SVG Renderer ───────────────

interface FlowNode {
  id: string;
  label: string;
  shape: 'rect' | 'round' | 'diamond';
}

interface FlowEdge {
  from: string;
  to: string;
  label?: string;
  dashed?: boolean;
}

function parseMermaidFlow(source: string): {
  direction: 'TD' | 'LR';
  nodes: FlowNode[];
  edges: FlowEdge[];
} | null {
  const lines = source
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('%%'));
  if (lines.length === 0) return null;

  const header = lines[0];
  const headerMatch = /^(?:graph|flowchart)\s+(TD|TB|LR|RL|BT)/i.exec(header);
  if (!headerMatch) return null;
  const dirRaw = headerMatch[1].toUpperCase();
  const direction: 'TD' | 'LR' = dirRaw === 'LR' || dirRaw === 'RL' ? 'LR' : 'TD';

  const nodeMap = new Map<string, FlowNode>();
  const edges: FlowEdge[] = [];

  const registerNode = (token: string): string => {
    const cleaned = token.trim().replace(/;$/, '');
    const diamond = /^([A-Za-z0-9_-]+)\{(.+)\}$/.exec(cleaned);
    if (diamond) {
      const id = diamond[1];
      nodeMap.set(id, { id, label: diamond[2].replace(/^["']|["']$/g, '').trim(), shape: 'diamond' });
      return id;
    }
    const round = /^([A-Za-z0-9_-]+)\(+(.+?)\)+$/.exec(cleaned);
    if (round) {
      const id = round[1];
      nodeMap.set(id, { id, label: round[2].replace(/^["']|["']$/g, '').trim(), shape: 'round' });
      return id;
    }
    const rect = /^([A-Za-z0-9_-]+)\[(.+)\]$/.exec(cleaned);
    if (rect) {
      const id = rect[1];
      nodeMap.set(id, { id, label: rect[2].replace(/^["']|["']$/g, '').trim(), shape: 'rect' });
      return id;
    }
    const bare = /^([A-Za-z0-9_-]+)$/.exec(cleaned);
    const id = bare ? bare[1] : cleaned;
    if (!nodeMap.has(id)) {
      nodeMap.set(id, { id, label: id, shape: 'rect' });
    }
    return id;
  };

  for (const line of lines.slice(1)) {
    if (/^(?:subgraph|end|style|classDef|class|click)\b/i.test(line)) continue;
    // Match A -->|label| B, A -- label --> B, A -.-> B, A --> B
    const pipeEdge = /^(.+?)\s*(-->|-.->|==>|---)\s*\|([^|]+)\|\s*(.+)$/.exec(line);
    if (pipeEdge) {
      const from = registerNode(pipeEdge[1]);
      const to = registerNode(pipeEdge[4]);
      edges.push({ from, to, label: pipeEdge[3].trim(), dashed: pipeEdge[2].includes('.') });
      continue;
    }
    const inlineLabelEdge = /^(.+?)\s*--\s+([^->]+?)\s+-->\s*(.+)$/.exec(line);
    if (inlineLabelEdge) {
      const from = registerNode(inlineLabelEdge[1]);
      const to = registerNode(inlineLabelEdge[3]);
      edges.push({ from, to, label: inlineLabelEdge[2].trim() });
      continue;
    }
    const simpleEdge = /^(.+?)\s*(-->|-.->|==>|---)\s*(.+)$/.exec(line);
    if (simpleEdge) {
      const from = registerNode(simpleEdge[1]);
      const to = registerNode(simpleEdge[3]);
      edges.push({ from, to, dashed: simpleEdge[2].includes('.') });
      continue;
    }
    if (/^[A-Za-z0-9_-]+[\[\(\{]/.test(line)) {
      registerNode(line);
    }
  }

  const nodes = [...nodeMap.values()];
  if (nodes.length === 0) return null;
  return { direction, nodes, edges };
}

function MermaidDiagram({ source }: { source: string }) {
  const [showRaw, setShowRaw] = useState(false);
  const parsed = useMemo(() => parseMermaidFlow(source), [source]);

  if (!parsed || showRaw) {
    return (
      <div className="rounded-xl border border-border bg-[#0c0c0f] p-4">
        <div className="mb-2 flex items-center justify-between">
          <span className="font-mono text-[0.72rem] uppercase tracking-wider text-[#94a3b8]">
            Mermaid Diagram Source
          </span>
          {parsed && (
            <button
              type="button"
              onClick={() => setShowRaw(false)}
              className="cursor-pointer rounded border border-border px-2 py-0.5 text-[0.72rem] text-[#e4e7ee] hover:border-[#dc2626]/60"
            >
              Show SVG
            </button>
          )}
        </div>
        <pre className="overflow-x-auto whitespace-pre-wrap font-mono text-[0.8rem] leading-relaxed text-[#cbd5e1]">
          {source}
        </pre>
      </div>
    );
  }

  // Topological layering
  const { direction, nodes, edges } = parsed;
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const n of nodes) {
    inDegree.set(n.id, 0);
    adj.set(n.id, []);
  }
  for (const e of edges) {
    adj.get(e.from)?.push(e.to);
    inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
  }
  const layer = new Map<string, number>();
  const queue = nodes.filter((n) => (inDegree.get(n.id) ?? 0) === 0).map((n) => n.id);
  if (queue.length === 0 && nodes.length > 0) queue.push(nodes[0].id);
  for (const id of queue) layer.set(id, 0);
  const visited = new Set<string>(queue);

  while (queue.length > 0) {
    const cur = queue.shift()!;
    const curLayer = layer.get(cur) ?? 0;
    for (const next of adj.get(cur) || []) {
      const proposed = curLayer + 1;
      if (proposed > (layer.get(next) ?? -1)) {
        layer.set(next, proposed);
      }
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  for (const n of nodes) {
    if (!layer.has(n.id)) layer.set(n.id, 0);
  }

  const layers = new Map<number, FlowNode[]>();
  for (const n of nodes) {
    const l = layer.get(n.id) ?? 0;
    const arr = layers.get(l) || [];
    arr.push(n);
    layers.set(l, arr);
  }

  const nodeW = 168;
  const nodeH = 48;
  const gapX = 48;
  const gapY = 56;
  const pad = 28;
  const pos = new Map<string, { x: number; y: number }>();

  const maxLayer = Math.max(...layers.keys(), 0);
  const maxBreadth = Math.max(...[...layers.values()].map((a) => a.length), 1);

  if (direction === 'TD') {
    const totalW = maxBreadth * nodeW + (maxBreadth - 1) * gapX + pad * 2;
    const totalH = (maxLayer + 1) * nodeH + maxLayer * gapY + pad * 2;
    for (const [l, items] of layers.entries()) {
      const rowW = items.length * nodeW + (items.length - 1) * gapX;
      const startX = (totalW - rowW) / 2;
      const y = pad + l * (nodeH + gapY);
      items.forEach((n, idx) => {
        pos.set(n.id, { x: startX + idx * (nodeW + gapX), y });
      });
    }
    return (
      <div className="rounded-xl border border-border bg-[#0c0c0f] p-3">
        <div className="mb-2 flex items-center justify-between px-1">
          <span className="font-mono text-[0.68rem] uppercase tracking-wider text-[#94a3b8]">
            Mermaid SVG · {nodes.length} nodes
          </span>
          <button
            type="button"
            onClick={() => setShowRaw(true)}
            className="cursor-pointer rounded border border-border px-2 py-0.5 text-[0.7rem] text-[#94a3b8] hover:text-[#f8fafc]"
          >
            Source
          </button>
        </div>
        <div className="overflow-x-auto">
          <svg
            viewBox={`0 0 ${Math.max(360, totalW)} ${Math.max(160, totalH)}`}
            className="h-auto w-full min-w-[320px]"
            role="img"
            aria-label="Mermaid flow diagram"
          >
            <defs>
              <marker id="theia-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                <path d="M0,1 L8,4 L0,7 Z" fill="#dc2626" />
              </marker>
            </defs>
            {edges.map((e, i) => {
              const a = pos.get(e.from);
              const b = pos.get(e.to);
              if (!a || !b) return null;
              const x1 = a.x + nodeW / 2;
              const y1 = a.y + nodeH;
              const x2 = b.x + nodeW / 2;
              const y2 = b.y;
              const midY = (y1 + y2) / 2;
              const pathD = `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2 - 2}`;
              return (
                <g key={`${e.from}-${e.to}-${i}`}>
                  <path
                    d={pathD}
                    fill="none"
                    stroke="rgba(228,231,238,0.45)"
                    strokeWidth="1.5"
                    strokeDasharray={e.dashed ? '4 4' : undefined}
                    markerEnd="url(#theia-arrow)"
                  />
                  {e.label && (
                    <text
                      x={(x1 + x2) / 2}
                      y={midY - 4}
                      textAnchor="middle"
                      fill="#cbd5e1"
                      fontSize="10"
                      fontFamily="Inter, sans-serif"
                    >
                      {e.label}
                    </text>
                  )}
                </g>
              );
            })}
            {nodes.map((n, idx) => {
              const p = pos.get(n.id);
              if (!p) return null;
              const isRoot = idx === 0;
              return (
                <g key={n.id} transform={`translate(${p.x}, ${p.y})`}>
                  <rect
                    width={nodeW}
                    height={nodeH}
                    rx={n.shape === 'round' ? 24 : 8}
                    fill="#111216"
                    stroke={isRoot ? '#dc2626' : 'rgba(226,232,240,0.28)'}
                    strokeWidth={isRoot ? 1.6 : 1.2}
                  />
                  <text
                    x={nodeW / 2}
                    y={nodeH / 2 + 4}
                    textAnchor="middle"
                    fill="#f1f5f9"
                    fontSize="12"
                    fontWeight="500"
                    fontFamily="Inter, sans-serif"
                  >
                    {n.label.length > 22 ? `${n.label.slice(0, 21)}…` : n.label}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      </div>
    );
  }

  // LR layout
  const totalW = (maxLayer + 1) * nodeW + maxLayer * gapX + pad * 2;
  const totalH = maxBreadth * nodeH + (maxBreadth - 1) * gapY + pad * 2;
  for (const [l, items] of layers.entries()) {
    const colH = items.length * nodeH + (items.length - 1) * gapY;
    const startY = (totalH - colH) / 2;
    const x = pad + l * (nodeW + gapX);
    items.forEach((n, idx) => {
      pos.set(n.id, { x, y: startY + idx * (nodeH + gapY) });
    });
  }

  return (
    <div className="rounded-xl border border-border bg-[#0c0c0f] p-3">
      <div className="mb-2 flex items-center justify-between px-1">
        <span className="font-mono text-[0.68rem] uppercase tracking-wider text-[#94a3b8]">
          Mermaid SVG · {nodes.length} nodes
        </span>
        <button
          type="button"
          onClick={() => setShowRaw(true)}
          className="cursor-pointer rounded border border-border px-2 py-0.5 text-[0.7rem] text-[#94a3b8] hover:text-[#f8fafc]"
        >
          Source
        </button>
      </div>
      <div className="overflow-x-auto">
        <svg
          viewBox={`0 0 ${Math.max(380, totalW)} ${Math.max(160, totalH)}`}
          className="h-auto w-full min-w-[340px]"
          role="img"
          aria-label="Mermaid flow diagram"
        >
          <defs>
            <marker id="theia-arrow-lr" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
              <path d="M0,1 L8,4 L0,7 Z" fill="#dc2626" />
            </marker>
          </defs>
          {edges.map((e, i) => {
            const a = pos.get(e.from);
            const b = pos.get(e.to);
            if (!a || !b) return null;
            const x1 = a.x + nodeW;
            const y1 = a.y + nodeH / 2;
            const x2 = b.x;
            const y2 = b.y + nodeH / 2;
            const midX = (x1 + x2) / 2;
            const pathD = `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2 - 2} ${y2}`;
            return (
              <g key={`${e.from}-${e.to}-${i}`}>
                <path
                  d={pathD}
                  fill="none"
                  stroke="rgba(228,231,238,0.45)"
                  strokeWidth="1.5"
                  strokeDasharray={e.dashed ? '4 4' : undefined}
                  markerEnd="url(#theia-arrow-lr)"
                />
                {e.label && (
                  <text
                    x={midX}
                    y={(y1 + y2) / 2 - 6}
                    textAnchor="middle"
                    fill="#cbd5e1"
                    fontSize="10"
                    fontFamily="Inter, sans-serif"
                  >
                    {e.label}
                  </text>
                )}
              </g>
            );
          })}
          {nodes.map((n, idx) => {
            const p = pos.get(n.id);
            if (!p) return null;
            const isRoot = idx === 0;
            return (
              <g key={n.id} transform={`translate(${p.x}, ${p.y})`}>
                <rect
                  width={nodeW}
                  height={nodeH}
                  rx={n.shape === 'round' ? 24 : 8}
                  fill="#111216"
                  stroke={isRoot ? '#dc2626' : 'rgba(226,232,240,0.28)'}
                  strokeWidth={isRoot ? 1.6 : 1.2}
                />
                <text
                  x={nodeW / 2}
                  y={nodeH / 2 + 4}
                  textAnchor="middle"
                  fill="#f1f5f9"
                  fontSize="12"
                  fontWeight="500"
                  fontFamily="Inter, sans-serif"
                >
                  {n.label.length > 22 ? `${n.label.slice(0, 21)}…` : n.label}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

// ── Visual Cards & Table Renderer ─────────────────────────────────────

function VisualStageRenderer({ visual }: { visual: VisualStagePayload }) {
  if (visual.kind === 'mermaid') {
    const src = typeof visual.content === 'string' ? visual.content : JSON.stringify(visual.content, null, 2);
    return <MermaidDiagram source={src} />;
  }

  if (visual.kind === 'table') {
    let headers: string[] = [];
    let rows: string[][] = [];

    if (typeof visual.content === 'string') {
      const trimmed = visual.content.trim();
      try {
        const parsed = JSON.parse(trimmed) as { headers?: unknown[]; rows?: unknown[][] } | Record<string, unknown>[];
        if (Array.isArray(parsed) && parsed.length > 0 && typeof parsed[0] === 'object') {
          headers = Object.keys(parsed[0]);
          rows = parsed.map((r) => headers.map((h) => String((r as Record<string, unknown>)[h] ?? '')));
        } else if (!Array.isArray(parsed) && Array.isArray(parsed.headers) && Array.isArray(parsed.rows)) {
          headers = parsed.headers.map(String);
          rows = parsed.rows.map((r) => (Array.isArray(r) ? r.map(String) : [String(r)]));
        }
      } catch {
        // Parse markdown pipe table
        const mdLines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.includes('|'));
        if (mdLines.length >= 2) {
          const splitRow = (line: string) =>
            line.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
          headers = splitRow(mdLines[0]);
          const dataLines = mdLines.slice(1).filter((l) => !/^\|?[\s:-]+(\|[\s:-]+)*\|?$/.test(l));
          rows = dataLines.map(splitRow);
        }
      }
    } else if (Array.isArray(visual.content) && visual.content.length > 0 && typeof visual.content[0] === 'object') {
      headers = Object.keys(visual.content[0] as Record<string, unknown>);
      rows = (visual.content as Record<string, unknown>[]).map((r) => headers.map((h) => String(r[h] ?? '')));
    } else if (visual.content && typeof visual.content === 'object') {
      const obj = visual.content as { headers?: unknown[]; rows?: unknown[][] };
      if (Array.isArray(obj.headers) && Array.isArray(obj.rows)) {
        headers = obj.headers.map(String);
        rows = obj.rows.map((r) => (Array.isArray(r) ? r.map(String) : [String(r)]));
      }
    }

    if (headers.length > 0) {
      return (
        <div className="overflow-x-auto rounded-xl border border-border bg-[#0c0c0f]">
          <table className="w-full border-collapse text-left text-[0.84rem]">
            <thead>
              <tr className="border-b border-border bg-[#111216]">
                {headers.map((h, idx) => (
                  <th key={idx} className="px-3.5 py-2.5 font-semibold text-[#e4e7ee]">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rIdx) => (
                <tr key={rIdx} className="border-b border-border/60 last:border-b-0 hover:bg-[#14161c]/70">
                  {headers.map((_, cIdx) => (
                    <td key={cIdx} className="px-3.5 py-2.5 text-[#cbd5e1]">
                      {row[cIdx] ?? ''}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
  }

  // Default / 'cards' renderer
  interface CardItem {
    title: string;
    subtitle?: string;
    badge?: string;
    body?: string;
    points?: string[];
  }

  let cards: CardItem[] = [];
  const raw = visual.content;
  let parsedData: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsedData = JSON.parse(raw);
    } catch {
      parsedData = raw;
    }
  }

  if (Array.isArray(parsedData)) {
    cards = parsedData.map((item, idx) => {
      if (typeof item === 'string') return { title: `Point ${idx + 1}`, body: item };
      const obj = (item || {}) as Record<string, unknown>;
      return {
        title: String(obj.title || obj.heading || obj.name || `Card ${idx + 1}`),
        subtitle: obj.subtitle ? String(obj.subtitle) : undefined,
        badge: obj.badge || obj.tag ? String(obj.badge || obj.tag) : undefined,
        body: obj.body || obj.description || obj.summary ? String(obj.body || obj.description || obj.summary) : undefined,
        points: Array.isArray(obj.points) ? obj.points.map(String) : undefined,
      };
    });
  } else if (typeof parsedData === 'string') {
    const blocks = parsedData.split(/\n\n+/).map((b) => b.trim()).filter(Boolean);
    cards = blocks.map((b, idx) => {
      const lines = b.split(/\r?\n/);
      return {
        title: lines[0].replace(/^#+\s*/, '').replace(/^[-*]\s*/, '').trim() || `Item ${idx + 1}`,
        body: lines.slice(1).join('\n').trim() || undefined,
      };
    });
  }

  if (cards.length > 0) {
    return (
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {cards.map((card, i) => (
          <div
            key={i}
            className="flex flex-col rounded-xl border border-border bg-[#0c0c0f] p-4 shadow-sm transition-colors hover:border-[rgba(226,232,240,0.22)]"
          >
            <div className="mb-1.5 flex items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="h-3.5 w-1 shrink-0 rounded-full bg-[#dc2626]" />
                <h3 className="text-[0.92rem] font-semibold text-[#f1f5f9]">{card.title}</h3>
              </div>
              {card.badge && (
                <span className="shrink-0 rounded-full border border-[#dc2626]/35 bg-[#dc2626]/12 px-2 py-0.5 font-mono text-[0.68rem] text-[#fca5a5]">
                  {card.badge}
                </span>
              )}
            </div>
            {card.subtitle && (
              <p className="mb-1.5 text-[0.78rem] font-medium text-[#94a3b8]">{card.subtitle}</p>
            )}
            {card.body && (
              <p className="text-[0.84rem] leading-relaxed text-[#cbd5e1]">{card.body}</p>
            )}
            {card.points && card.points.length > 0 && (
              <ul className="mt-2 space-y-1 text-[0.82rem] text-[#cbd5e1]">
                {card.points.map((pt, j) => (
                  <li key={j} className="flex items-start gap-2">
                    <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#dc2626]/80" />
                    <span>{pt}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="prose prose-invert prose-sm max-w-none rounded-xl border border-border bg-[#0c0c0f] p-4">
      <ReactMarkdown remarkPlugins={[remarkGfm]}>
        {typeof visual.content === 'string' ? visual.content : JSON.stringify(visual.content, null, 2)}
      </ReactMarkdown>
    </div>
  );
}

// ── Main ResearchStage Component ──────────────────────────────────────

export function ResearchStage({
  notes,
  notesLoading,
  activeNote,
  noteLoading,
  noteError,
  highlightQuote,
  highlightLabel,
  scrollHeading,
  scrollNonce,
  visual,
  activeTab,
  onTabChange,
  onSelectNote,
  onClearHighlight,
  onClose,
}: ResearchStageProps) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState('');
  const [activeHeadingText, setActiveHeadingText] = useState<string | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const pickerRef = useRef<HTMLDivElement | null>(null);

  // Close picker on outside click
  useEffect(() => {
    if (!pickerOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setPickerOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [pickerOpen]);

  const filteredNotes = useMemo(() => {
    const q = pickerQuery.trim().toLowerCase();
    if (!q) return notes.slice(0, 120);
    return notes
      .filter((n) => `${n.title} ${n.path} ${n.folder}`.toLowerCase().includes(q))
      .slice(0, 120);
  }, [notes, pickerQuery]);

  // Smoothly scroll to highlighted quote when it changes or note finishes loading
  useEffect(() => {
    if (activeTab !== 'note' || !highlightQuote || !activeNote) return;
    const timer = window.setTimeout(() => {
      const container = scrollContainerRef.current;
      if (!container) return;
      const mark = container.querySelector('[data-testid="research-highlight"]');
      if (mark instanceof HTMLElement) {
        mark.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 80);
    return () => window.clearTimeout(timer);
  }, [activeTab, highlightQuote, activeNote?.path, activeNote?.content]);

  // Smoothly scroll to matching Markdown heading on scroll_to
  useEffect(() => {
    if (activeTab !== 'note' || !scrollHeading || !activeNote) return;
    const timer = window.setTimeout(() => {
      const container = scrollContainerRef.current;
      if (!container) return;
      const targetNorm = normalizeText(scrollHeading);
      if (!targetNorm) return;
      const headings = Array.from(container.querySelectorAll<HTMLElement>('[data-heading-text]'));
      const match =
        headings.find((el) => el.dataset.headingText === targetNorm) ||
        headings.find((el) => (el.dataset.headingText || '').startsWith(targetNorm)) ||
        headings.find((el) => (el.dataset.headingText || '').includes(targetNorm)) ||
        headings.find((el) => targetNorm.includes(el.dataset.headingText || ''));
      if (match) {
        setActiveHeadingText(match.dataset.headingText || null);
        match.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 80);
    return () => window.clearTimeout(timer);
  }, [activeTab, scrollHeading, scrollNonce, activeNote?.path]);

  const parsedNote = useMemo(
    () => splitFrontmatter(activeNote?.content || ''),
    [activeNote?.content],
  );
  const matchedRef = { current: false };

  const makeHeading = (Tag: 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6', sizeClass: string) => {
    return ({ children }: { children?: React.ReactNode }) => {
      const rawText = extractNodeText(children);
      const norm = normalizeText(rawText);
      const slug = slugifyHeading(rawText);
      const isFocused = Boolean(activeHeadingText && norm === activeHeadingText);
      return (
        <Tag
          id={slug || undefined}
          data-heading-text={norm}
          className={`${sizeClass} scroll-mt-6 transition-colors ${
            isFocused ? 'border-l-2 border-[#dc2626] pl-2.5 text-[#f8fafc]' : ''
          }`}
        >
          {highlightChildren(children, highlightQuote, matchedRef)}
        </Tag>
      );
    };
  };

  return (
    <section
      data-testid="research-stage"
      aria-label="Research Stage"
      className="flex h-full min-h-0 min-w-0 w-full flex-1 flex-col overflow-hidden bg-[#09090b] text-[#f1f5f9]"
    >
      {/* Stage Header: Note Picker + Tabs + Close */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-[#0c0c0f] px-3 py-2 sm:px-4">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {/* Vault Note Picker Dropdown */}
          <div className="relative min-w-0" ref={pickerRef}>
            <button
              type="button"
              data-testid="stage-note-picker-btn"
              onClick={() => setPickerOpen((v) => !v)}
              className="flex max-w-[230px] cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-[#111216] px-2.5 py-1.5 text-[0.78rem] font-medium text-[#e4e7ee] transition-colors hover:border-[rgba(226,232,240,0.28)] sm:max-w-[290px]"
            >
              <BookOpen className="h-3.5 w-3.5 shrink-0 text-[#dc2626]" />
              <span className="truncate">{activeNote ? activeNote.title : 'Select Vault Note…'}</span>
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#94a3b8]" />
            </button>

            {pickerOpen && (
              <div
                data-testid="stage-note-picker-menu"
                className="absolute left-0 top-full z-40 mt-1.5 flex w-[min(90vw,340px)] flex-col overflow-hidden rounded-xl border border-border bg-[#0c0c0f] shadow-2xl"
              >
                <div className="flex items-center gap-2 border-b border-border bg-[#111216] px-2.5 py-2">
                  <Search className="h-3.5 w-3.5 shrink-0 text-[#94a3b8]" />
                  <input
                    type="text"
                    value={pickerQuery}
                    onChange={(e) => setPickerQuery(e.target.value)}
                    placeholder="Filter ALETHEIORAMA notes…"
                    autoFocus
                    className="w-full bg-transparent text-[0.8rem] text-[#f1f5f9] placeholder:text-[#64748b] focus:outline-none"
                  />
                </div>
                <div className="max-h-72 overflow-y-auto p-1">
                  {notesLoading ? (
                    <div className="flex items-center justify-center gap-2 py-6 text-[0.78rem] text-[#94a3b8]">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>Loading vault…</span>
                    </div>
                  ) : filteredNotes.length === 0 ? (
                    <div className="py-6 text-center text-[0.78rem] text-[#64748b]">
                      No matching notes
                    </div>
                  ) : (
                    filteredNotes.map((n) => {
                      const isSelected = activeNote?.path === n.path;
                      return (
                        <button
                          key={n.path}
                          type="button"
                          onClick={() => {
                            setPickerOpen(false);
                            onTabChange('note');
                            onSelectNote(n.path);
                          }}
                          className={`flex w-full cursor-pointer flex-col rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                            isSelected
                              ? 'bg-[#dc2626]/18 text-[#f8fafc]'
                              : 'text-[#cbd5e1] hover:bg-[#14161c]'
                          }`}
                        >
                          <span className="truncate text-[0.8rem] font-medium">{n.title}</span>
                          {n.folder && (
                            <span className="truncate font-mono text-[0.68rem] text-[#64748b]">
                              {n.folder}
                            </span>
                          )}
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Note / Visual tab switcher when visual is available */}
          {visual && (
            <div className="inline-flex shrink-0 rounded-lg border border-border bg-[#111216] p-0.5">
              <button
                type="button"
                onClick={() => onTabChange('note')}
                className={`flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[0.72rem] font-medium transition-colors ${
                  activeTab === 'note' ? 'bg-[#dc2626] text-white' : 'text-[#94a3b8] hover:text-[#f1f5f9]'
                }`}
              >
                <FileText className="h-3 w-3" />
                <span>Paper</span>
              </button>
              <button
                type="button"
                onClick={() => onTabChange('visual')}
                className={`flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[0.72rem] font-medium transition-colors ${
                  activeTab === 'visual' ? 'bg-[#dc2626] text-white' : 'text-[#94a3b8] hover:text-[#f1f5f9]'
                }`}
              >
                <Layers className="h-3 w-3" />
                <span>Visual</span>
              </button>
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <span
            title="Strictly read-only view of ALETHEIORAMA"
            className="hidden items-center gap-1 rounded-md border border-border bg-[#111216] px-2 py-1 font-mono text-[0.66rem] text-[#94a3b8] sm:inline-flex"
          >
            <Lock className="h-2.5 w-2.5 text-[#94a3b8]" />
            <span>READ-ONLY</span>
          </span>
          <button
            type="button"
            data-testid="stage-close-btn"
            onClick={onClose}
            aria-label="Close Research Stage"
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-[#94a3b8] transition-colors hover:bg-[#181a20] hover:text-[#f8fafc]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Active Highlight Callout Bar */}
      {activeTab === 'note' && highlightQuote && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-crimson-500/35 bg-crimson-500/10 px-3 py-1.5 sm:px-4">
          <div className="flex min-w-0 items-center gap-2 text-[0.76rem] text-[#fca5a5]">
            <Highlighter className="h-3.5 w-3.5 shrink-0 text-[#ef4444]" />
            <span className="truncate">
              {highlightLabel ? `${highlightLabel}: ` : ''}“{highlightQuote}”
            </span>
          </div>
          <button
            type="button"
            onClick={onClearHighlight}
            aria-label="Clear highlight"
            className="shrink-0 cursor-pointer rounded p-0.5 text-[#fca5a5]/80 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Stage Body */}
      <div
        ref={scrollContainerRef}
        data-testid="research-stage-body"
        className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-4 py-5 sm:px-6"
      >
        {activeTab === 'visual' && visual ? (
          <div className="mx-auto max-w-3xl space-y-4">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-[#dc2626]" />
              <h2 className="text-[1.05rem] font-semibold tracking-tight text-[#f8fafc]">
                {visual.title || 'Visual Stage'}
              </h2>
              <span className="rounded-full border border-border bg-[#111216] px-2 py-0.5 font-mono text-[0.68rem] uppercase text-[#94a3b8]">
                {visual.kind}
              </span>
            </div>
            <VisualStageRenderer visual={visual} />
          </div>
        ) : noteLoading ? (
          <div className="flex h-48 items-center justify-center gap-2 text-[0.86rem] text-[#94a3b8]">
            <Loader2 className="h-4 w-4 animate-spin text-[#dc2626]" />
            <span>Loading vault note…</span>
          </div>
        ) : noteError ? (
          <div className="mx-auto max-w-xl rounded-xl border border-[#ef4444]/35 bg-[#ef4444]/10 p-4 text-[0.85rem] text-[#fca5a5]">
            {noteError}
          </div>
        ) : activeNote ? (
          <article className="mx-auto max-w-3xl pb-10">
            <header className="mb-5 border-b border-border pb-3">
              <h1 className="text-[1.25rem] font-semibold tracking-tight text-[#f8fafc]">
                {activeNote.title}
              </h1>
              <p className="mt-1 font-mono text-[0.72rem] text-[#64748b]">{activeNote.path}</p>
              {parsedNote.meta.length > 0 && (
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {parsedNote.meta.map((item) => (
                    <span
                      key={item.key}
                      className="max-w-full break-all rounded-md border border-border bg-[#111216] px-2 py-0.5 font-mono text-[0.68rem] text-[#94a3b8]"
                    >
                      <span className="text-[#64748b]">{item.key}:</span> {item.value}
                    </span>
                  ))}
                </div>
              )}
            </header>

            {parsedNote.body.trim().length === 0 ? (
              <p className="text-[0.86rem] italic text-[#64748b]">
                This vault note is currently empty.
              </p>
            ) : (
              <div className="prose prose-invert prose-sm max-w-none break-words leading-relaxed text-[#e2e8f0] [&_a]:text-[#fca5a5] [&_blockquote]:border-l-2 [&_blockquote]:border-[#dc2626]/60 [&_blockquote]:pl-3.5 [&_blockquote]:text-[#cbd5e1] [&_code]:rounded [&_code]:bg-[#14161c] [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.8rem] [&_hr]:border-border [&_li]:my-1 [&_p]:my-3 [&_pre]:overflow-x-auto [&_pre]:rounded-xl [&_pre]:border [&_pre]:border-border [&_pre]:bg-[#0c0c0f] [&_pre]:p-3.5 [&_strong]:text-[#f8fafc] [&_table]:w-full [&_td]:border [&_td]:border-border [&_td]:px-3 [&_td]:py-2 [&_th]:border [&_th]:border-border [&_th]:bg-[#111216] [&_th]:px-3 [&_th]:py-2">
                <ReactMarkdown
                  remarkPlugins={[remarkGfm]}
                  components={{
                    h1: makeHeading('h1', 'mt-6 mb-3 text-[1.2rem] font-semibold text-[#f8fafc]'),
                    h2: makeHeading('h2', 'mt-6 mb-2.5 text-[1.06rem] font-semibold text-[#f1f5f9]'),
                    h3: makeHeading('h3', 'mt-5 mb-2 text-[0.96rem] font-semibold text-[#e2e8f0]'),
                    h4: makeHeading('h4', 'mt-4 mb-1.5 text-[0.9rem] font-semibold text-[#cbd5e1]'),
                    h5: makeHeading('h5', 'mt-3 mb-1 text-[0.86rem] font-semibold text-[#cbd5e1]'),
                    h6: makeHeading('h6', 'mt-3 mb-1 text-[0.82rem] font-semibold text-[#94a3b8]'),
                    p: ({ children }) => <p>{highlightChildren(children, highlightQuote, matchedRef)}</p>,
                    li: ({ children }) => <li>{highlightChildren(children, highlightQuote, matchedRef)}</li>,
                    blockquote: ({ children }) => (
                      <blockquote>{highlightChildren(children, highlightQuote, matchedRef)}</blockquote>
                    ),
                    td: ({ children }) => <td>{highlightChildren(children, highlightQuote, matchedRef)}</td>,
                  }}
                >
                  {parsedNote.body}
                </ReactMarkdown>
              </div>
            )}
          </article>
        ) : (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-[#dc2626]/30 bg-[#140d10]">
              <BookOpen className="h-5 w-5 text-[#dc2626]" />
            </div>
            <h2 className="text-[1rem] font-semibold text-[#f1f5f9]">Research Stage</h2>
            <p className="mt-1 max-w-sm text-[0.84rem] text-[#94a3b8]">
              Pick a note from ALETHEIORAMA above, or ask Theia to open a paper, highlight a passage, or render a diagram.
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
