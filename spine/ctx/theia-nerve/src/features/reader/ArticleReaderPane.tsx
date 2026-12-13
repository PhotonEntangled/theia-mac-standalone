/**
 * ArticleReaderPane — Obsidian-Styled Readability HTML & Markdown Reader
 *
 * Features:
 *  - Sanitizes HTML with DOMPurify (defense-in-depth on top of server sanitization)
 *  - Renders Markdown/Obsidian notes via react-markdown + remark-gfm
 *  - W3C TextQuoteSelector fuzzy quote anchoring with animated crimson highlight & smooth scroll
 *  - Programmatic zoom_to_region typography scaling & focus scroll
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ExternalLink } from 'lucide-react';
import { ReaderZoom } from './ReaderZoom';
import { applyCrimsonHighlight, clearReaderHighlights } from './textAnchor';
import type { HighlightPassageDirective, ZoomToRegionDirective } from './types';

export interface ArticleReaderPaneProps {
  title: string;
  author?: string | null;
  siteName?: string | null;
  sourceUrl?: string;
  vaultPath?: string;
  contentHtml?: string;
  markdownContent?: string;
  highlightDirective?: HighlightPassageDirective | null;
  zoomDirective?: ZoomToRegionDirective | null;
  zoomSlot?: HTMLElement | null;
}

export function ArticleReaderPane({
  title,
  author,
  siteName,
  sourceUrl,
  vaultPath,
  contentHtml,
  markdownContent,
  highlightDirective,
  zoomDirective,
  zoomSlot,
}: ArticleReaderPaneProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [textScale, setTextScale] = useState(1.0);
  const [lastHighlightNote, setLastHighlightNote] = useState<string | null>(null);

  const sanitizedHtml = useMemo(() => {
    if (!contentHtml) return '';
    return DOMPurify.sanitize(contentHtml, {
      FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form'],
      FORBID_ATTR: ['onerror', 'onload', 'onclick', 'style'],
    });
  }, [contentHtml]);
  const readerMarkdown = useMemo(() => {
    if (!vaultPath || markdownContent === undefined) return markdownContent;
    const body = markdownContent.replace(/^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '').trimStart();
    const heading = /^#\s+([^\r\n]+)(?:\r?\n|$)/.exec(body);
    // The reader header already renders the note's first H1.
    return heading?.[1].trim() === title ? body.slice(heading[0].length) : body;
  }, [markdownContent, title, vaultPath]);

  // Reset highlights when source changes
  useEffect(() => {
    setLastHighlightNote(null);
    if (contentRef.current) {
      clearReaderHighlights(contentRef.current);
    }
  }, [title, contentHtml, markdownContent]);

  // Apply zoom_to_region directives
  useEffect(() => {
    if (!zoomDirective) return;
    if (zoomDirective.reset) {
      setTextScale(1.0);
      return;
    }
    if (typeof zoomDirective.scale === 'number') {
      setTextScale(Math.max(0.85, Math.min(1.6, zoomDirective.scale)));
    } else {
      setTextScale((s) => Math.min(1.45, Number((s + 0.15).toFixed(2))));
    }
    if (zoomDirective.anchorQuote && contentRef.current) {
      applyCrimsonHighlight(
        contentRef.current,
        { type: 'TextQuoteSelector', exact: zoomDirective.anchorQuote },
        {
          clearPrevious: false,
          scrollContainer: scrollRef.current,
          scrollBehavior: 'smooth',
          pulse: true,
        },
      );
    }
  }, [zoomDirective]);

  // Apply highlight_passage directives
  useEffect(() => {
    if (!highlightDirective || !contentRef.current) return;
    const { locator, clearPreviousActive, pulse, style, label, scrollBehavior } = highlightDirective;

    if (locator.quote) {
      const res = applyCrimsonHighlight(contentRef.current, locator.quote, {
        clearPrevious: clearPreviousActive !== false,
        scrollContainer: scrollRef.current,
        scrollBehavior: scrollBehavior === 'instant' ? 'instant' : 'smooth',
        pulse,
        style,
        label,
      });
      if (res.matched) {
        setLastHighlightNote(label || `Anchored (${Math.round(res.confidence * 100)}%)`);
      } else {
        setLastHighlightNote('Passage not found verbatim in current view');
      }
      return;
    }

    if (locator.section) {
      const needle = locator.section.toLowerCase();
      const headings = Array.from(contentRef.current.querySelectorAll('h1, h2, h3, h4, h5, h6'));
      const hit = headings.find((h) => (h.textContent || '').toLowerCase().includes(needle));
      if (hit) {
        hit.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setLastHighlightNote(label || locator.section);
      }
    }
  }, [highlightDirective]);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-[#0b0c10]">
      <ReaderZoom
        slot={zoomSlot}
        percent={Math.round(textScale * 100)}
        onDecrease={() => setTextScale(s => Math.max(0.85, Number((s - 0.1).toFixed(2))))}
        onIncrease={() => setTextScale(s => Math.min(1.6, Number((s + 0.1).toFixed(2))))}
        onReset={() => setTextScale(1)}
        labels={['Decrease text size', 'Increase text size', 'Reset text size']}
      />
      {lastHighlightNote && (
        <div role="status" className="shrink-0 truncate border-b border-[#dc2626]/25 bg-[#1a0d10] px-4 py-1 font-mono text-[0.68rem] text-[#fca5a5]">
          {lastHighlightNote}
        </div>
      )}

      {/* Main obsidian reading canvas */}
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-4 pb-24 pt-5 sm:px-8">
        <article
          className="mx-auto max-w-[70ch]"
          style={{ fontSize: `${textScale}rem` }}
        >
          <header className="mb-7 border-b border-[#cbd5e1]/12 pb-5">
            <div className="mb-2 flex flex-wrap items-center gap-2 font-mono text-[0.68rem] uppercase tracking-[0.12em] text-[#94a3b8]">
              {vaultPath ? (
                <span className="rounded border border-[#dc2626]/35 bg-[#dc2626]/12 px-2 py-0.5 text-[#fca5a5]">
                  ALETHEIORAMA · READ-ONLY
                </span>
              ) : siteName ? (
                <span>{siteName}</span>
              ) : (
                <span>DOCUMENT</span>
              )}
              {author && <span>· {author}</span>}
              {sourceUrl && /^https?:\/\//i.test(sourceUrl) && (
                <a
                  href={sourceUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[#cbd5e1] hover:text-[#dc2626]"
                >
                  <span>Original</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>
            <h1 className="text-[1.65em] font-semibold leading-tight tracking-tight text-[#f8fafc]">
              {title}
            </h1>
            {vaultPath && (
              <p className="mt-1.5 break-all font-mono text-[0.72rem] text-[#64748b]">{vaultPath}</p>
            )}
          </header>

          <div
            ref={contentRef}
            className="theia-reader-prose space-y-4 leading-[1.72] text-[#cbd5e1] [&_h1]:mt-8 [&_h1]:text-[1.4em] [&_h1]:font-semibold [&_h1]:text-[#f8fafc] [&_h2]:mt-7 [&_h2]:text-[1.22em] [&_h2]:font-semibold [&_h2]:text-[#f8fafc] [&_h3]:mt-5 [&_h3]:text-[1.08em] [&_h3]:font-semibold [&_h3]:text-[#f1f5f9] [&_p]:text-[#cbd5e1] [&_a]:text-[#fca5a5] [&_a]:underline [&_a]:decoration-[#dc2626]/60 [&_blockquote]:border-l-2 [&_blockquote]:border-[#dc2626] [&_blockquote]:bg-[#12141a] [&_blockquote]:px-4 [&_blockquote]:py-2.5 [&_blockquote]:italic [&_blockquote]:text-[#e2e8f0] [&_code]:rounded [&_code]:bg-[#12141a] [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.88em] [&_code]:text-[#e2e8f0] [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:border [&_pre]:border-[#cbd5e1]/12 [&_pre]:bg-[#12141a] [&_pre]:p-3.5 [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:list-decimal [&_ol]:pl-6 [&_li]:my-1 [&_img]:my-4 [&_img]:max-w-full [&_img]:rounded-lg [&_img]:border [&_img]:border-[#cbd5e1]/12 [&_table]:w-full [&_table]:border-collapse [&_th]:border [&_th]:border-[#cbd5e1]/15 [&_th]:bg-[#12141a] [&_th]:px-3 [&_th]:py-1.5 [&_th]:text-left [&_td]:border [&_td]:border-[#cbd5e1]/12 [&_td]:px-3 [&_td]:py-1.5"
          >
            {sanitizedHtml ? (
              <div dangerouslySetInnerHTML={{ __html: sanitizedHtml }} />
            ) : readerMarkdown !== undefined ? (
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{readerMarkdown}</ReactMarkdown>
            ) : null}
          </div>
        </article>
      </div>
    </div>
  );
}
