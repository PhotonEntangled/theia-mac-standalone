'use client';

import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { dirOf, fileUrl, formatBytes, type ProjectFile } from '../../lib/projects';
import { MarkdownBody, parseMarkdown, type Heading, type MdContext } from './markdown';

/**
 * Reading views for text files: Markdown rendered as a document with a
 * contents list, and CSV/TSV as a sortable, searchable grid. Both can be
 * switched back to the plain-text editor.
 */

const MAX_READ_BYTES = 4 * 1024 * 1024;

export function useFileText(projectId: string, file: ProjectFile): { text: string | null; truncated: boolean } {
  const [text, setText] = useState<string | null>(null);
  const truncated = file.size > MAX_READ_BYTES;
  useEffect(() => {
    let alive = true;
    const url = `${fileUrl(projectId, file.path, file.mtime)}&as=text${truncated ? `&head=${64 * 1024}` : ''}`;
    fetch(url)
      .then((r) => (r.ok ? r.text() : ''))
      .then((t) => { if (alive) setText(t); })
      .catch(() => { if (alive) setText(''); });
    return () => { alive = false; };
  }, [projectId, file.path, file.mtime, truncated]);
  return { text, truncated };
}

/** Joins a path written in a file to the folder the file sits in, folding "." and "..". Null if it climbs out. */
export function resolveRelative(fromDir: string, target: string): string | null {
  const parts = fromDir ? fromDir.split('/') : [];
  for (const piece of target.split('/')) {
    if (!piece || piece === '.') continue;
    if (piece === '..') { if (!parts.length) return null; parts.pop(); continue; }
    parts.push(piece);
  }
  return parts.join('/');
}

function safeDecode(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

/** How a file's links and pictures map onto the project and the web. */
export function useProjectLinks(projectId: string, file: ProjectFile, files: ProjectFile[], onOpenPath: (path: string) => void): MdContext {
  return useMemo(() => {
    const byPath = new Map(files.map((f) => [f.path, f]));
    const byLower = new Map(files.map((f) => [f.path.toLowerCase(), f]));
    const here = dirOf(file.path);
    const find = (raw: string) => {
      const clean = safeDecode(raw.split('#')[0].split('?')[0]);
      // Relative to this file first, then from the top of the project.
      for (const candidate of [resolveRelative(here, clean), resolveRelative('', clean.replace(/^\/+/, ''))]) {
        if (!candidate) continue;
        const hit = byPath.get(candidate) ?? byLower.get(candidate.toLowerCase());
        if (hit) return hit;
      }
      return null;
    };
    return {
      resolve: (raw, kind) => {
        const href = raw.trim();
        if (!href) return null;
        if (/^https?:\/\//i.test(href)) return { href, external: true };
        if (/^mailto:/i.test(href) && kind === 'link') return { href };
        // No javascript:, data:, file: or other schemes from a file in a project.
        if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return null;
        const hit = find(href);
        if (!hit) return null;
        return { href: fileUrl(projectId, hit.path, hit.mtime), projectPath: hit.path };
      },
      onOpenPath,
      kindOf: (p) => {
        const f = byPath.get(p);
        if (!f) return null;
        return f.kind === 'model' || f.kind === 'pdf' || f.kind === 'image' ? f.kind : 'file';
      },
    };
  }, [projectId, file.path, files, onOpenPath]);
}

// ── Markdown ────────────────────────────────────────────────────────────────

function Contents({ headings, active, onJump }: { headings: Heading[]; active: string | null; onJump: (id: string) => void }) {
  // Long documents list only their top two levels; short ones list everything down to level 4.
  const top = Math.min(...headings.map((h) => h.level));
  const deep = headings.length <= 40 ? top + 3 : top + 1;
  const shown = headings.filter((h) => h.level <= deep);
  // The open section keeps its sub-headings visible even when the list is cut short.
  const [openSection, setOpenSection] = useState<string | null>(null);
  const activeParent = useMemo(() => {
    if (!active) return null;
    let parent: string | null = null;
    for (const h of headings) {
      if (h.level <= top + 1) parent = h.id;
      if (h.id === active) return parent;
    }
    return null;
  }, [headings, active, top]);
  const expanded = openSection ?? activeParent;

  return (
    <nav className="md-toc jv-scroll" aria-label="Contents">
      <p className="jv-readout mb-2">Contents</p>
      {headings.map((h, i) => {
        const isShown = shown.includes(h);
        // Steps under the open chapter appear even in a long document.
        let underOpen = false;
        if (!isShown && expanded) {
          for (let j = i - 1; j >= 0; j--) {
            if (headings[j].level <= top + 1) { underOpen = headings[j].id === expanded; break; }
          }
        }
        if (!isShown && !underOpen) return null;
        return (
          <button
            key={h.id}
            type="button"
            className={`md-toc-item ${active === h.id ? 'is-active' : ''}`}
            style={{ paddingLeft: 8 + (h.level - top) * 12 }}
            onClick={() => {
              if (h.level <= top + 1) setOpenSection(h.id);
              onJump(h.id);
            }}
          >
            {h.text}
          </button>
        );
      })}
    </nav>
  );
}

export function MarkdownReader({ text, ctx, truncated, size }: { text: string; ctx: MdContext; truncated: boolean; size: number }) {
  const { blocks, headings } = useMemo(() => parseMarkdown(text), [text]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const deferred = useDeferredValue(query);

  // The heading nearest the top of the view is the one highlighted in the contents.
  useEffect(() => {
    const root = scrollRef.current;
    if (!root || !headings.length) return;
    const onScroll = () => {
      const top = root.getBoundingClientRect().top + 24;
      let current: string | null = headings[0]?.id ?? null;
      for (const h of headings) {
        const el = document.getElementById(`md-${h.id}`);
        if (!el) continue;
        if (el.getBoundingClientRect().top - top <= 0) current = h.id;
        else break;
      }
      setActive(current);
    };
    onScroll();
    root.addEventListener('scroll', onScroll, { passive: true });
    return () => root.removeEventListener('scroll', onScroll);
  }, [headings]);

  const jump = (id: string) => {
    const el = document.getElementById(`md-${id}`);
    const root = scrollRef.current;
    if (el && root) root.scrollTo({ top: el.offsetTop - 12, behavior: 'smooth' });
  };

  // Find in page: highlight matches and scroll to the first.
  const [hits, setHits] = useState(0);
  useEffect(() => {
    const root = scrollRef.current?.querySelector('.md-body');
    if (!root) return;
    root.querySelectorAll('mark.md-hit').forEach((m) => m.replaceWith(document.createTextNode(m.textContent ?? '')));
    root.normalize();
    const q = deferred.trim().toLowerCase();
    if (q.length < 2) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    while (walker.nextNode()) nodes.push(walker.currentNode as Text);
    let count = 0;
    let first: HTMLElement | null = null;
    for (const node of nodes) {
      const value = node.nodeValue ?? '';
      const lower = value.toLowerCase();
      let at = lower.indexOf(q);
      if (at < 0) continue;
      const frag = document.createDocumentFragment();
      let last = 0;
      while (at >= 0 && count < 500) {
        frag.append(value.slice(last, at));
        const mark = document.createElement('mark');
        mark.className = 'md-hit';
        mark.textContent = value.slice(at, at + q.length);
        frag.append(mark);
        first ??= mark;
        count++;
        last = at + q.length;
        at = lower.indexOf(q, last);
      }
      frag.append(value.slice(last));
      node.replaceWith(frag);
    }
    // Reported after paint, not during the effect, so React does not re-render mid-effect.
    requestAnimationFrame(() => setHits(count));
    const scroller = scrollRef.current;
    if (first && scroller) scroller.scrollTo({ top: first.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 80, behavior: 'smooth' });
  }, [deferred, blocks]);

  return (
    <div className="flex h-full min-h-0">
      {headings.length > 2 && <Contents headings={headings} active={active} onJump={jump} />}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center gap-3 py-2 pl-6 pr-[150px]" style={{ borderBottom: '1px solid var(--jv-rim-soft)' }}>
          <input
            className="jv-input"
            style={{ height: 30, maxWidth: 280, fontSize: 12.5 }}
            placeholder="Find in this document"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') setQuery(''); }}
          />
          {deferred.trim().length >= 2 && <span className="jv-readout">{hits} match{hits === 1 ? '' : 'es'}</span>}
          {truncated && <span className="jv-readout ml-auto">Showing the first 64 KB of {formatBytes(size)}</span>}
        </div>
        <div ref={scrollRef} className="jv-scroll relative min-h-0 flex-1 overflow-y-auto">
          <MarkdownBody blocks={blocks} ctx={ctx} />
        </div>
      </div>
    </div>
  );
}

// ── CSV ─────────────────────────────────────────────────────────────────────

/** RFC 4180 parsing: quoted fields, doubled quotes, line breaks inside quotes. */
export function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; }
        else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"' && field === '') { quoted = true; continue; }
    if (ch === delimiter) { row.push(field); field = ''; continue; }
    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field); field = '';
      rows.push(row); row = [];
      continue;
    }
    field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

function guessDelimiter(text: string, ext: string): string {
  if (ext === 'tsv') return '\t';
  const sample = text.split('\n').slice(0, 5).join('\n');
  const counts = [',', ';', '\t', '|'].map((d) => [d, sample.split(d).length] as const);
  return counts.sort((a, b) => b[1] - a[1])[0][0];
}

const NUM_RE = /^[-+]?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?%?$/;
const toNumber = (s: string) => Number(s.replace(/[,%]/g, ''));

export function CsvGrid({ text, ext, ctx, truncated, size }: { text: string; ext: string; ctx: MdContext; truncated: boolean; size: number }) {
  const parsed = useMemo(() => {
    const rows = parseDelimited(text, guessDelimiter(text, ext));
    const width = Math.max(0, ...rows.map((r) => r.length));
    const head = (rows[0] ?? []).map((h, i) => h.trim() || `Column ${i + 1}`);
    while (head.length < width) head.push(`Column ${head.length + 1}`);
    const body = rows.slice(1);
    // A column is numeric when nearly every filled cell is a number.
    const numeric = head.map((_, c) => {
      const filled = body.map((r) => (r[c] ?? '').trim()).filter(Boolean);
      return filled.length > 0 && filled.filter((v) => NUM_RE.test(v)).length / filled.length >= 0.9;
    });
    return { head, body, numeric };
  }, [text, ext]);

  const [sort, setSort] = useState<{ col: number; dir: 1 | -1 } | null>(null);
  const [query, setQuery] = useState('');
  const deferred = useDeferredValue(query);
  const [hidden, setHidden] = useState<Set<number>>(new Set());
  const [wrap, setWrap] = useState(false);

  const rows = useMemo(() => {
    const q = deferred.trim().toLowerCase();
    let out = parsed.body.map((r, i) => ({ r, i }));
    if (q) out = out.filter(({ r }) => r.some((c) => c.toLowerCase().includes(q)));
    if (sort) {
      const { col, dir } = sort;
      const num = parsed.numeric[col];
      out = [...out].sort((a, b) => {
        const x = (a.r[col] ?? '').trim();
        const y = (b.r[col] ?? '').trim();
        // Empty cells always sink to the bottom.
        if (!x || !y) return x ? -1 : y ? 1 : 0;
        return (num ? toNumber(x) - toNumber(y) : x.localeCompare(y, undefined, { numeric: true, sensitivity: 'base' })) * dir;
      });
    }
    return out;
  }, [parsed, deferred, sort]);

  // Totals for numeric columns over the rows on screen.
  const totals = useMemo(
    () => parsed.numeric.map((isNum, c) => (isNum ? rows.reduce((sum, { r }) => sum + (NUM_RE.test((r[c] ?? '').trim()) ? toNumber(r[c]) : 0), 0) : null)),
    [parsed.numeric, rows],
  );

  const LIMIT = 2000;
  const shown = rows.slice(0, LIMIT);
  const cols = parsed.head.map((h, i) => ({ h, i })).filter(({ i }) => !hidden.has(i));

  const cell = (value: string, c: number) => {
    const v = value.trim();
    if (!v) return <span className="text-[var(--jv-ghost)]">—</span>;
    if (/^https?:\/\//i.test(v)) {
      let host = v;
      try { host = new URL(v).hostname.replace(/^www\./, ''); } catch { /* keep the raw text */ }
      return (
        <a className="md-link" href={v} title={v} onClick={(e) => { e.preventDefault(); window.open(v, '_blank', 'noopener,noreferrer'); }}>
          {host}
        </a>
      );
    }
    // A path to a file in the project opens it.
    if (/\.[a-z0-9]{2,5}$/i.test(v) && v.includes('/')) {
      const target = ctx.resolve(v, 'link');
      if (target?.projectPath) {
        return (
          <button type="button" className={`md-chip is-${ctx.kindOf(target.projectPath) ?? 'file'}`} onClick={() => ctx.onOpenPath(target.projectPath!)} title={v}>
            <span>{v.split('/').pop()}</span>
          </button>
        );
      }
    }
    if (parsed.numeric[c]) return <span className="tabular-nums">{v}</span>;
    return v;
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-3 py-2 pl-5 pr-[150px]" style={{ borderBottom: '1px solid var(--jv-rim-soft)' }}>
        <input
          className="jv-input"
          style={{ height: 30, maxWidth: 260, fontSize: 12.5 }}
          placeholder="Filter rows"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') setQuery(''); }}
        />
        <span className="jv-readout">
          {rows.length === parsed.body.length ? `${parsed.body.length} rows` : `${rows.length} of ${parsed.body.length} rows`} · {parsed.head.length} columns
        </span>
        <label className="ml-auto flex items-center gap-2 text-[12.5px] text-[var(--jv-mist)]">
          <button type="button" role="switch" aria-checked={wrap} aria-label="Wrap long text" className="jv-toggle" onClick={() => setWrap((w) => !w)} />
          Wrap text
        </label>
        {hidden.size > 0 && (
          <button type="button" className="jv-btn sm quiet" onClick={() => setHidden(new Set())}>Show {hidden.size} hidden column{hidden.size === 1 ? '' : 's'}</button>
        )}
        {truncated && <span className="jv-readout">First 64 KB of {formatBytes(size)}</span>}
      </div>
      <div className="jv-scroll min-h-0 flex-1 overflow-auto">
        <table className={`csv-grid ${wrap ? 'is-wrap' : ''}`}>
          <thead>
            <tr>
              <th className="csv-rownum">#</th>
              {cols.map(({ h, i }) => (
                <th key={i} className={parsed.numeric[i] ? 'is-num' : undefined} aria-sort={sort?.col === i ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}>
                  <span className="csv-th">
                    <button
                      type="button"
                      className="csv-sort"
                      onClick={() => setSort((s) => (s?.col !== i ? { col: i, dir: 1 } : s.dir === 1 ? { col: i, dir: -1 } : null))}
                      title="Sort"
                    >
                      {h}
                      <span className="csv-arrow">{sort?.col === i ? (sort.dir === 1 ? '▲' : '▼') : ''}</span>
                    </button>
                    <button type="button" className="csv-hide" onClick={() => setHidden((s) => new Set(s).add(i))} title="Hide column" aria-label={`Hide ${h}`}>×</button>
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map(({ r, i: rowIndex }) => (
              <tr key={rowIndex}>
                <td className="csv-rownum">{rowIndex + 1}</td>
                {cols.map(({ i }) => (
                  <td key={i} className={parsed.numeric[i] ? 'is-num' : undefined}>{cell(r[i] ?? '', i)}</td>
                ))}
              </tr>
            ))}
          </tbody>
          {totals.some((t) => t !== null) && shown.length > 1 && (
            <tfoot>
              <tr>
                <td className="csv-rownum">Σ</td>
                {cols.map(({ i }) => (
                  <td key={i} className="is-num">{totals[i] !== null ? Number(totals[i]!.toFixed(2)).toLocaleString() : ''}</td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
        {rows.length > LIMIT && <p className="px-5 py-3 text-[12.5px] text-[var(--jv-faint)]">Showing the first {LIMIT} of {rows.length} rows. Filter to narrow it down.</p>}
        {rows.length === 0 && <p className="px-5 py-6 text-[13px] text-[var(--jv-faint)]">No rows match.</p>}
      </div>
    </div>
  );
}
