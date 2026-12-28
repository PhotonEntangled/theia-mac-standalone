'use client';

/**
 * Jarvis's typed replies, laid out for reading: paragraphs, lists, headings,
 * links, inline code and code blocks with a copy button. Small on purpose, and
 * it only ever builds React elements, so nothing in a reply can run as markup.
 */

import React, { useState } from 'react';

const MONO = 'ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace';

function safeUrl(url: string): string | null {
  return /^(https?:\/\/|mailto:)/i.test(url.trim()) ? url.trim() : null;
}

/** Bold, italic, code, file-pills and links inside one line of text. */
function inline(
  text: string,
  key: string,
  onOpenFile?: (path: string, lineRange?: string) => void,
): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const pattern = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\[[^\]\n]+\]\([^)\s]+\))|(\*[^*\s][^*\n]*\*)|(https?:\/\/[^\s<>)\]]+)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let n = 0;
  while ((match = pattern.exec(text))) {
    if (match.index > last) out.push(text.slice(last, match.index));
    const token = match[0];
    const k = `${key}-${n++}`;
    if (match[1]) {
      const inner = token.slice(1, -1);
      const fileMatch = onOpenFile
        ? /^((?:[A-Za-z]:[\\/]|\/srv\/|[a-zA-Z0-9_.-]+\/)[^\s#`]+\.[a-zA-Z0-9]{1,8})(?:#(L\d+(?:-L?\d+)?))?$/.exec(inner.trim())
        : null;
      if (fileMatch && onOpenFile) {
        out.push(
          <button
            key={k}
            type="button"
            onClick={() => onOpenFile(fileMatch[1], fileMatch[2])}
            className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-[1px] text-[0.88em] transition-colors hover:bg-cyan-500/20"
            style={{ fontFamily: MONO, color: '#7dd3fc', background: 'rgba(56, 189, 248, 0.1)' }}
          >
            {inner}
          </button>,
        );
      } else {
        out.push(
          <code key={k} className="px-[5px] py-[1px] text-[0.9em]" style={{ fontFamily: MONO, color: 'rgb(var(--accent-rgb))', background: 'rgba(var(--accent-rgb),0.1)', borderRadius: 3 }}>
            {inner}
          </code>,
        );
      }
    } else if (match[2]) {
      out.push(<strong key={k} className="font-semibold" style={{ color: 'var(--jv-ink)' }}>{inline(token.slice(2, -2), k, onOpenFile)}</strong>);
    } else if (match[3]) {
      const split = token.lastIndexOf('](');
      const label = token.slice(1, split);
      const url = safeUrl(token.slice(split + 2, -1));
      out.push(url
        ? <a key={k} href={url} target="_blank" rel="noreferrer noopener" className="underline decoration-[rgba(var(--accent-rgb),0.5)] underline-offset-2" style={{ color: 'rgb(var(--accent-rgb))' }}>{label}</a>
        : label);
    } else if (match[4]) {
      out.push(<em key={k}>{inline(token.slice(1, -1), k, onOpenFile)}</em>);
    } else {
      const url = safeUrl(token.replace(/[.,;:!?]+$/, ''));
      const tail = token.slice((url ?? token).length);
      out.push(url
        ? <a key={k} href={url} target="_blank" rel="noreferrer noopener" className="underline decoration-[rgba(var(--accent-rgb),0.5)] underline-offset-2" style={{ color: 'rgb(var(--accent-rgb))' }}>{url}</a>
        : token);
      if (url && tail) out.push(tail);
    }
    last = match.index + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function CodeBlock({ code, lang }: { code: string; lang: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="my-3 overflow-hidden" style={{ background: 'rgba(0,0,0,0.5)', boxShadow: 'inset 0 0 0 1px rgba(var(--accent-rgb),0.2)', clipPath: 'polygon(0 0, calc(100% - 10px) 0, 100% 10px, 100% 100%, 0 100%)' }}>
      <div className="flex h-7 items-center justify-between pl-3 pr-1.5" style={{ background: 'rgba(var(--accent-rgb),0.07)' }}>
        <span className="jv-readout" style={{ fontSize: 9.5 }}>{lang || 'code'}</span>
        <button
          type="button"
          className="jv-readout px-2 py-1 transition-colors hover:text-[var(--jv-ink)]"
          style={{ fontSize: 9.5, color: copied ? 'var(--jv-ok)' : undefined }}
          onClick={() => {
            void navigator.clipboard?.writeText(code).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1400);
            }).catch(() => {});
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="jv-scroll overflow-x-auto px-3.5 py-3 text-[12.5px] leading-[1.55]" style={{ fontFamily: MONO, color: 'var(--jv-ink)' }}>
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function Markdown({
  text,
  onOpenFile,
}: {
  text: string;
  onOpenFile?: (path: string, lineRange?: string) => void;
}) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;
  let key = 0;
  const next = () => `b${key++}`;

  while (i < lines.length) {
    const line = lines[i];

    const fence = /^\s*```(\S*)\s*$/.exec(line);
    if (fence) {
      const body: string[] = [];
      i += 1;
      // A block still being written has no closing fence yet; show what there is.
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) body.push(lines[i++]);
      i += 1;
      blocks.push(<CodeBlock key={next()} code={body.join('\n')} lang={fence[1]} />);
      continue;
    }

    if (!line.trim()) { i += 1; continue; }

    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      const k = next();
      const big = heading[1].length <= 2;
      blocks.push(
        <h3 key={k} className={`jv-title mb-1.5 mt-4 font-semibold first:mt-0 ${big ? 'text-[16px]' : 'text-[14px]'}`} style={{ color: 'var(--jv-ink)' }}>
          {inline(heading[2], k, onOpenFile)}
        </h3>,
      );
      i += 1;
      continue;
    }

    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
      blocks.push(<hr key={next()} className="my-4 border-0" style={{ height: 1, background: 'linear-gradient(90deg, rgba(var(--accent-rgb),0.45), transparent)' }} />);
      i += 1;
      continue;
    }

    const bullet = /^(\s*)([-*•]|\d+[.)])\s+(.*)$/;
    if (bullet.test(line)) {
      const ordered = /^\s*\d+[.)]/.test(line);
      const items: { text: string; n: string }[] = [];
      while (i < lines.length) {
        const m = bullet.exec(lines[i]);
        if (m) {
          items.push({ text: m[3], n: m[2].replace(/[.)]$/, '') });
          i += 1;
        } else if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && items.length) {
          items[items.length - 1].text += ` ${lines[i].trim()}`;
          i += 1;
        } else break;
      }
      const k = next();
      blocks.push(
        <ul key={k} className="my-2 space-y-1.5">
          {items.map((item, n) => (
            <li key={n} className="flex gap-2.5">
              {ordered ? (
                <span className="jv-readout mt-[3px] w-4 shrink-0 text-right" style={{ color: 'rgb(var(--accent-rgb))', letterSpacing: 0 }}>{item.n}</span>
              ) : (
                <span aria-hidden className="mt-[9px] h-[5px] w-[5px] shrink-0" style={{ background: 'rgb(var(--accent-rgb))', clipPath: 'polygon(50% 0, 100% 50%, 50% 100%, 0 50%)' }} />
              )}
              <span className="min-w-0 flex-1">{inline(item.text, `${k}-${n}`, onOpenFile)}</span>
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const quote: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ''));
      const k = next();
      blocks.push(
        <blockquote key={k} className="my-2 pl-3" style={{ borderLeft: '2px solid rgba(var(--accent-rgb),0.5)', color: 'var(--jv-mist)' }}>
          {inline(quote.join(' '), k, onOpenFile)}
        </blockquote>,
      );
      continue;
    }

    // GFM pipe table
    if (/^\s*\|.+\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
      const parseRow = (row: string) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const headers = parseRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.+\|\s*$/.test(lines[i])) {
        rows.push(parseRow(lines[i++]));
      }
      const k = next();
      blocks.push(
        <div key={k} className="jv-scroll my-3 overflow-x-auto rounded-lg border border-white/10">
          <table className="w-full border-collapse text-left text-[12.5px]">
            <thead className="bg-white/[0.04] text-neutral-200">
              <tr>
                {headers.map((h, hi) => (
                  <th key={hi} className="border-b border-white/10 px-3 py-1.5 font-medium">
                    {inline(h, `${k}-h-${hi}`, onOpenFile)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {rows.map((r, ri) => (
                <tr key={ri} className="hover:bg-white/[0.02]">
                  {headers.map((_, ci) => (
                    <td key={ci} className="px-3 py-1.5 text-neutral-300">
                      {inline(r[ci] ?? '', `${k}-r-${ri}-${ci}`, onOpenFile)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    const para: string[] = [];
    while (
      i < lines.length && lines[i].trim() &&
      !/^\s*```/.test(lines[i]) && !/^#{1,4}\s/.test(lines[i]) && !bullet.test(lines[i]) && !/^\s*>\s?/.test(lines[i]) && !/^\s*\|.+\|\s*$/.test(lines[i])
    ) para.push(lines[i++]);
    const k = next();
    blocks.push(
      <p key={k} className="my-2 first:mt-0 last:mb-0">
        {para.map((l, n) => <React.Fragment key={n}>{n > 0 && <br />}{inline(l, `${k}-${n}`, onOpenFile)}</React.Fragment>)}
      </p>,
    );
  }

  return <div className="select-text cursor-text text-[14.5px] leading-[1.65]" style={{ color: 'var(--jv-mist)', userSelect: 'text', WebkitUserSelect: 'text' }}>{blocks}</div>;
}
