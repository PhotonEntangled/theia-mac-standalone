'use client';

import { Fragment, type ReactNode } from 'react';

/**
 * A small Markdown renderer for project files: headings, paragraphs, lists
 * (nested, with checkboxes), quotes, code, tables, rules, links and images.
 *
 * It builds React elements directly and never sets raw HTML, so a file in a
 * project cannot run script or inject markup into Jarvis. Of the HTML people
 * write in READMEs, <img>, <a> and <br> are understood (only their src, alt,
 * href and width), layout wrappers like <p align> are dropped, and anything
 * else is shown as plain text.
 */

export interface MdContext {
  /** Turns a link or image target into what the page should use, or null to drop it. */
  resolve: (href: string, kind: 'link' | 'image') => { href: string; projectPath?: string; external?: boolean } | null;
  /** Opens a file of the project in the viewer. */
  onOpenPath: (path: string) => void;
  /** Kind of a project file, so links to models and drawings get an icon. */
  kindOf: (path: string) => string | null;
}

export interface Heading { level: number; text: string; id: string }

type Block =
  | { t: 'h'; level: number; text: string; id: string }
  | { t: 'p'; text: string }
  | { t: 'code'; lang: string; text: string }
  | { t: 'quote'; blocks: Block[] }
  | { t: 'list'; ordered: boolean; start: number; items: Array<{ check: boolean | null; blocks: Block[] }> }
  | { t: 'table'; align: Array<'left' | 'right' | 'center' | null>; head: string[]; rows: string[][] }
  | { t: 'hr' };

export function slugify(text: string): string {
  return text.toLowerCase().replace(/[`*_~[\]()<>]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'section';
}

const LIST_RE = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})\s*([\w+-]*)/;
const HR_RE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const HEADING_RE = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\' && s[i + 1] === '|') { cur += '|'; i++; continue; }
    if (ch === '`') inCode = !inCode;
    if (ch === '|' && !inCode) { cells.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

function parseBlocks(src: string, ids: Map<string, number>): Block[] {
  const lines = src.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n');
  const blocks: Block[] = [];
  let i = 0;
  const isBlank = (l: string | undefined) => l === undefined || l.trim() === '';
  const startsBlock = (l: string) =>
    FENCE_RE.test(l) || HEADING_RE.test(l) || HR_RE.test(l) || /^\s{0,3}>/.test(l) || LIST_RE.test(l);

  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) { i++; continue; }

    const fence = line.match(FENCE_RE);
    if (fence) {
      const marker = fence[1];
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(marker)) body.push(lines[i++]);
      i++;
      blocks.push({ t: 'code', lang: fence[2] ?? '', text: body.join('\n') });
      continue;
    }

    const heading = line.match(HEADING_RE);
    if (heading) {
      const text = heading[2];
      const base = slugify(text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1'));
      const n = ids.get(base) ?? 0;
      ids.set(base, n + 1);
      blocks.push({ t: 'h', level: heading[1].length, text, id: n ? `${base}-${n}` : base });
      i++;
      continue;
    }

    if (HR_RE.test(line)) { blocks.push({ t: 'hr' }); i++; continue; }

    if (/^\s{0,3}>/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && !isBlank(lines[i]) && (/^\s{0,3}>/.test(lines[i]) || !startsBlock(lines[i]))) {
        body.push(lines[i].replace(/^\s{0,3}>\s?/, ''));
        i++;
      }
      blocks.push({ t: 'quote', blocks: parseBlocks(body.join('\n'), ids) });
      continue;
    }

    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1])) {
      const head = splitRow(line);
      const align = splitRow(lines[i + 1]).map((c) => {
        const l = c.startsWith(':');
        const r = c.endsWith(':');
        return l && r ? 'center' : r ? 'right' : l ? 'left' : null;
      });
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && !isBlank(lines[i]) && lines[i].includes('|')) rows.push(splitRow(lines[i++]));
      blocks.push({ t: 'table', align, head, rows });
      continue;
    }

    const item = line.match(LIST_RE);
    if (item) {
      const baseIndent = item[1].length;
      const ordered = /\d/.test(item[2]);
      const start = ordered ? parseInt(item[2], 10) : 1;
      const items: Array<{ check: boolean | null; lines: string[] }> = [];
      while (i < lines.length) {
        const l = lines[i];
        const m = l.match(LIST_RE);
        if (m && m[1].length === baseIndent && /\d/.test(m[2]) === ordered) {
          let text = m[3];
          let check: boolean | null = null;
          const box = text.match(/^\[([ xX])\]\s+(.*)$/);
          if (box) { check = box[1] !== ' '; text = box[2]; }
          items.push({ check, lines: [text] });
          i++;
          continue;
        }
        if (isBlank(l)) {
          // A blank line ends the list unless the next line carries on inside it.
          const next = lines[i + 1];
          if (next !== undefined && (next.match(/^(\s*)/)?.[1].length ?? 0) > baseIndent) { items[items.length - 1]?.lines.push(''); i++; continue; }
          break;
        }
        const indent = l.match(/^(\s*)/)?.[1].length ?? 0;
        if (indent > baseIndent || (!startsBlock(l) && items.length)) {
          items[items.length - 1].lines.push(l.slice(Math.min(indent, baseIndent + 2)));
          i++;
          continue;
        }
        break;
      }
      blocks.push({
        t: 'list',
        ordered,
        start,
        items: items.map((it) => ({ check: it.check, blocks: parseBlocks(it.lines.join('\n'), ids) })),
      });
      continue;
    }

    const para: string[] = [];
    while (i < lines.length && !isBlank(lines[i]) && !(para.length && startsBlock(lines[i]))) {
      if (lines[i].includes('|') && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1])) break;
      para.push(lines[i++]);
    }
    blocks.push({ t: 'p', text: para.join('\n') });
  }
  return blocks;
}

export function parseMarkdown(src: string): { blocks: Block[]; headings: Heading[] } {
  const blocks = parseBlocks(src, new Map());
  const headings: Heading[] = [];
  const walk = (list: Block[]) => {
    for (const b of list) {
      if (b.t === 'h') headings.push({ level: b.level, text: b.text.replace(/[*_`]/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1'), id: b.id });
      if (b.t === 'quote') walk(b.blocks);
    }
  };
  walk(blocks);
  return { blocks, headings };
}

// ── Inline ──────────────────────────────────────────────────────────────────

const ICONS: Record<string, ReactNode> = {
  model: <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round"><path d="M8 1.500 2 4.750v6.500L8 14.500l6-3.250v-6.500z" /><path d="M2 4.750 8 8l6-3.250M8 8v6.500" /></svg>,
  pdf: <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round"><path d="M4 1.500h5.500L13 5v9.500H4z" /><path d="M9.500 1.500V5H13M6 9h5M6 11.500h3.500" /></svg>,
  image: <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round"><rect x="2" y="3" width="12" height="10" rx="1" /><path d="m2.500 11.500 3.500-3.500 3 3 2-2 2.500 2.500" /></svg>,
  file: <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round"><path d="M4 1.500h5.500L13 5v9.500H4z" /><path d="M9.500 1.500V5H13" /></svg>,
  external: <svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M9 2.500h4.500V7M13.500 2.500 7 9M11 9.500V13.500H2.500V5H6.500" /></svg>,
};

/** Splits off a link target: `<path with spaces>` or a bare url, then an optional "title". */
function readTarget(raw: string): string {
  const s = raw.trim();
  if (s.startsWith('<')) {
    const end = s.indexOf('>');
    return end > 0 ? s.slice(1, end) : s.slice(1);
  }
  return s.split(/\s+/)[0] ?? '';
}

/** Finds the ")" that closes a link target, allowing balanced parentheses and <...>. */
function closeParen(s: string, from: number): number {
  let depth = 0;
  let inAngle = false;
  for (let i = from; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\') { i++; continue; }
    if (inAngle) { if (ch === '>') inAngle = false; continue; }
    if (ch === '<' && i === from) { inAngle = true; continue; }
    if (ch === '(') depth++;
    else if (ch === ')') { if (depth === 0) return i; depth--; }
  }
  return -1;
}

function closeBracket(s: string, from: number): number {
  let depth = 0;
  for (let i = from; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\') { i++; continue; }
    if (ch === '[') depth++;
    else if (ch === ']') { if (depth === 0) return i; depth--; }
  }
  return -1;
}

let keySeq = 0;
const k = () => `m${keySeq++}`;

export function renderInline(src: string, ctx: MdContext): ReactNode[] {
  const out: ReactNode[] = [];
  let text = '';
  const flush = () => { if (text) { out.push(text); text = ''; } };
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    const rest = src.slice(i);

    if (ch === '\\' && i + 1 < src.length && /[\\`*_{}[\]()#+\-.!|~<>]/.test(src[i + 1])) { text += src[i + 1]; i += 2; continue; }

    if (ch === '\n') {
      // Two trailing spaces or a backslash make a hard break; otherwise a space.
      if (/ {2,}$/.test(text) || text.endsWith('\\')) { text = text.replace(/ +$|\\$/, ''); flush(); out.push(<br key={k()} />); }
      else text += ' ';
      i++;
      continue;
    }

    if (ch === '`') {
      const run = rest.match(/^`+/)![0];
      const end = src.indexOf(run, i + run.length);
      if (end > 0) { flush(); out.push(<code key={k()} className="md-code">{src.slice(i + run.length, end).trim()}</code>); i = end + run.length; continue; }
    }

    if (ch === '!' && src[i + 1] === '[') {
      const close = closeBracket(src, i + 2);
      if (close > 0 && src[close + 1] === '(') {
        const end = closeParen(src, close + 2);
        if (end > 0) {
          const alt = src.slice(i + 2, close);
          const target = ctx.resolve(readTarget(src.slice(close + 2, end)), 'image');
          flush();
          if (target) {
            out.push(
              <span key={k()} className="md-figure">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={target.href}
                  alt={alt}
                  loading="lazy"
                  onClick={target.projectPath ? () => ctx.onOpenPath(target.projectPath!) : undefined}
                  style={target.projectPath ? { cursor: 'zoom-in' } : undefined}
                />
                {alt && <span className="md-caption">{alt}</span>}
              </span>,
            );
          } else if (alt) {
            out.push(<span key={k()} className="md-missing">[{alt}]</span>);
          }
          i = end + 1;
          continue;
        }
      }
    }

    if (ch === '[') {
      const close = closeBracket(src, i + 1);
      if (close > 0 && src[close + 1] === '(') {
        const end = closeParen(src, close + 2);
        if (end > 0) {
          const label = src.slice(i + 1, close);
          const raw = readTarget(src.slice(close + 2, end));
          flush();
          out.push(<Link key={k()} raw={raw} ctx={ctx}>{renderInline(label, ctx)}</Link>);
          i = end + 1;
          continue;
        }
      }
    }

    // A small, safe subset of the HTML people put in READMEs. Only src, alt, href and a
    // percentage width are read; everything else about the tag is ignored.
    if (ch === '<') {
      const img = rest.match(/^<img\b([^>]*)\/?>/i);
      if (img) {
        const attr = (name: string) => img[1].match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'))?.slice(1).find((v) => v !== undefined) ?? '';
        const target = ctx.resolve(attr('src'), 'image');
        const alt = attr('alt');
        const width = attr('width');
        flush();
        if (target) {
          out.push(
            <span key={k()} className="md-figure is-html">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={target.href}
                alt={alt}
                loading="lazy"
                style={{ width: /^\d{1,3}%$/.test(width) ? width : undefined, cursor: target.projectPath ? 'zoom-in' : undefined }}
                onClick={target.projectPath ? () => ctx.onOpenPath(target.projectPath!) : undefined}
              />
            </span>,
          );
        }
        i += img[0].length;
        continue;
      }
      const anchorTag = rest.match(/^<a\b[^>]*?\bhref\s*=\s*"([^"]*)"[^>]*>([\s\S]*?)<\/a>/i);
      if (anchorTag) {
        flush();
        out.push(<Link key={k()} raw={anchorTag[1]} ctx={ctx}>{renderInline(anchorTag[2], ctx)}</Link>);
        i += anchorTag[0].length;
        continue;
      }
      const br = rest.match(/^<br\s*\/?>/i);
      if (br) { flush(); out.push(<br key={k()} />); i += br[0].length; continue; }
      // Layout wrappers are dropped and their contents kept.
      const wrapper = rest.match(/^<\/?(p|div|center|span|b|strong|i|em|u|sub|sup|details|summary|picture|source)\b[^>]*>/i);
      if (wrapper) { i += wrapper[0].length; continue; }
    }

    const auto = rest.match(/^<(https?:\/\/[^\s>]+)>/) ?? rest.match(/^(https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"])/);
    if (auto && (ch === '<' || ch === 'h') && !/[\w/]$/.test(text)) {
      flush();
      out.push(<Link key={k()} raw={auto[1]} ctx={ctx}>{auto[1]}</Link>);
      i += auto[0].length;
      continue;
    }

    const strong = rest.match(/^(\*\*|__)(?=\S)([\s\S]*?\S)\1(?![*_])/);
    if (strong && !(ch === '_' && /\w$/.test(text))) { flush(); out.push(<strong key={k()}>{renderInline(strong[2], ctx)}</strong>); i += strong[0].length; continue; }

    const strike = rest.match(/^~~(?=\S)([\s\S]*?\S)~~/);
    if (strike) { flush(); out.push(<del key={k()}>{renderInline(strike[1], ctx)}</del>); i += strike[0].length; continue; }

    const em = rest.match(/^([*_])(?=\S)([\s\S]*?\S)\1(?![*_\w])/);
    if (em && !(ch === '_' && /\w$/.test(text))) { flush(); out.push(<em key={k()}>{renderInline(em[2], ctx)}</em>); i += em[0].length; continue; }

    text += ch;
    i++;
  }
  flush();
  return out;
}

function Link({ raw, ctx, children }: { raw: string; ctx: MdContext; children: ReactNode }) {
  if (raw.startsWith('#')) {
    const id = decodeURIComponent(raw.slice(1));
    return (
      <a
        className="md-link"
        href={raw}
        onClick={(e) => { e.preventDefault(); document.getElementById(`md-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }}
      >
        {children}
      </a>
    );
  }
  const target = ctx.resolve(raw, 'link');
  if (!target) return <span className="md-missing" title={`${raw} is not in this project`}>{children}</span>;
  if (target.projectPath) {
    const kind = ctx.kindOf(target.projectPath) ?? 'file';
    return (
      <button type="button" className={`md-chip is-${kind}`} onClick={() => ctx.onOpenPath(target.projectPath!)} title={target.projectPath}>
        {ICONS[kind] ?? ICONS.file}
        <span>{children}</span>
      </button>
    );
  }
  return (
    <a
      className="md-link"
      href={target.href}
      onClick={(e) => { e.preventDefault(); window.open(target.href, '_blank', 'noopener,noreferrer'); }}
    >
      {children}
      {target.external && <span className="md-ext">{ICONS.external}</span>}
    </a>
  );
}

// ── Blocks ──────────────────────────────────────────────────────────────────

function H({ level, id, children }: { level: number; id: string; children: ReactNode }) {
  const props = { id: `md-${id}`, className: `md-h md-h${level}` };
  switch (level) {
    case 1: return <h1 {...props}>{children}</h1>;
    case 2: return <h2 {...props}>{children}</h2>;
    case 3: return <h3 {...props}>{children}</h3>;
    case 4: return <h4 {...props}>{children}</h4>;
    case 5: return <h5 {...props}>{children}</h5>;
    default: return <h6 {...props}>{children}</h6>;
  }
}

/** A paragraph that is only a label like "Parts:" or "Files:" followed by text reads better as a labelled row. */
function Paragraph({ text, ctx }: { text: string; ctx: MdContext }) {
  const label = text.match(/^([A-Z][\w /]{1,22}):\s+([\s\S]+)$/);
  if (label && !label[1].includes('http')) {
    return (
      <p className="md-p md-field">
        <span className="md-field-label">{label[1]}</span>
        <span className="md-field-body">{renderInline(label[2], ctx)}</span>
      </p>
    );
  }
  return <p className="md-p">{renderInline(text, ctx)}</p>;
}

function Blocks({ blocks, ctx }: { blocks: Block[]; ctx: MdContext }) {
  return (
    <>
      {blocks.map((b, idx) => {
        switch (b.t) {
          case 'h':
            return <H key={idx} level={b.level} id={b.id}>{renderInline(b.text, ctx)}</H>;
          case 'p':
            return <Paragraph key={idx} text={b.text} ctx={ctx} />;
          case 'hr':
            return <hr key={idx} className="md-hr" />;
          case 'code':
            return <pre key={idx} className="md-pre" data-lang={b.lang || undefined}><code>{b.text}</code></pre>;
          case 'quote': {
            // GitHub alerts ("> [!NOTE]", "> [!WARNING]") get a label and a colour; a quote
            // starting with ⚠️ reads as a warning too.
            const first = b.blocks[0];
            const alert = first?.t === 'p' ? first.text.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/i) : null;
            const kind = alert ? alert[1].toLowerCase() : first?.t === 'p' && first.text.startsWith('⚠️') ? 'warning' : null;
            const blocks = alert && first?.t === 'p'
              ? [{ ...first, text: first.text.slice(alert[0].length) }, ...b.blocks.slice(1)].filter((x) => x.t !== 'p' || x.text.trim())
              : b.blocks;
            return (
              <blockquote key={idx} className={`md-quote ${kind ? `is-${kind}` : ''} ${kind === 'warning' || kind === 'caution' ? 'is-warn' : ''}`}>
                {alert && <span className="md-alert-label">{alert[1].charAt(0).toUpperCase() + alert[1].slice(1).toLowerCase()}</span>}
                <Blocks blocks={blocks} ctx={ctx} />
              </blockquote>
            );
          }
          case 'list': {
            const items = b.items.map((it, j) => (
              <li key={j} className={it.check !== null ? 'md-task' : undefined}>
                {it.check !== null && <span className={`md-box ${it.check ? 'is-on' : ''}`} aria-hidden />}
                {/* A one-paragraph item renders inline, like Markdown everywhere else. */}
                {it.blocks.length === 1 && it.blocks[0].t === 'p'
                  ? renderInline(it.blocks[0].text, ctx)
                  : <Blocks blocks={it.blocks} ctx={ctx} />}
              </li>
            ));
            return b.ordered
              ? <ol key={idx} className="md-list" start={b.start}>{items}</ol>
              : <ul key={idx} className="md-list">{items}</ul>;
          }
          case 'table':
            return (
              <div key={idx} className="md-table-wrap jv-scroll">
                <table className="md-table">
                  <thead>
                    <tr>{b.head.map((c, j) => <th key={j} style={{ textAlign: b.align[j] ?? undefined }}>{renderInline(c, ctx)}</th>)}</tr>
                  </thead>
                  <tbody>
                    {b.rows.map((row, r) => (
                      <tr key={r}>{b.head.map((_, j) => <td key={j} style={{ textAlign: b.align[j] ?? undefined }}>{renderInline(row[j] ?? '', ctx)}</td>)}</tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          default:
            return <Fragment key={idx} />;
        }
      })}
    </>
  );
}

export function MarkdownBody({ blocks, ctx }: { blocks: Block[]; ctx: MdContext }) {
  return <div className="md-body"><Blocks blocks={blocks} ctx={ctx} /></div>;
}
