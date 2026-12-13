/**
 * ReaderView — Unified Primary Source & Paper Zoom Canvas
 *
 * Embedded directly inside TalkView (Desktop Split View / Mobile full-bleed Source stage)
 * so Live Voice, text chat, and reading share a single uninterrupted session.
 *
 * Visual-first Obsidian (#0b0c10) / Brushed Silver (#cbd5e1) / Crimson (#dc2626) layout.
 */

import { useState } from 'react';
import {
  BookMarked,
  BookOpen,
  FileText,
  FolderOpen,
  Globe,
  PanelRightClose,
  Sparkles,
  Upload,
} from 'lucide-react';
import { ArticleReaderPane } from './ArticleReaderPane';
import { PdfReaderPane } from './PdfReaderPane';
import type {
  ActiveReaderSource,
  HighlightPassageDirective,
  InquiryChip,
  ZoomToRegionDirective,
} from './types';

export interface ReaderViewProps {
  source: ActiveReaderSource | null;
  loadingSource?: boolean;
  sourceError?: string | null;
  highlightDirective?: HighlightPassageDirective | null;
  zoomDirective?: ZoomToRegionDirective | null;
  inquiries?: InquiryChip[];
  currentPage?: number;
  totalPages?: number;
  onOpenSourcePicker: () => void;
  onSelectInquiry?: (chip: InquiryChip) => void;
  onViewportPageChange?: (page: number, totalPages: number) => void;
  mobileChrome?: boolean;
  zoomSlot?: HTMLElement | null;
  onCollapsePane?: () => void;
}

function sourceTypeBadge(source: ActiveReaderSource): string {
  switch (source.sourceType) {
    case 'pdf':
      return 'PDF';
    case 'web_article':
      return 'WEB';
    case 'obsidian_note':
      return 'VAULT';
    case 'markdown':
      return 'MD';
  }
}

export function ReaderView({
  source,
  loadingSource = false,
  sourceError = null,
  highlightDirective = null,
  zoomDirective = null,
  inquiries = [],
  currentPage = 1,
  totalPages = 0,
  onOpenSourcePicker,
  onSelectInquiry,
  onViewportPageChange,
  mobileChrome = false,
  zoomSlot,
  onCollapsePane,
}: ReaderViewProps) {
  const [desktopZoomSlot, setDesktopZoomSlot] = useState<HTMLDivElement | null>(null);
  const toolbarSlot = mobileChrome ? zoomSlot : desktopZoomSlot;

  return (
    <div
      data-testid="reader-view"
      className="relative flex min-h-0 w-full flex-1 flex-col overflow-hidden bg-[#0b0c10] text-[#f1f5f9]"
    >
      {/* Slim Source Header Bar */}
      {!mobileChrome && <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[#cbd5e1]/12 bg-[#0d0f15]/95 px-2.5 py-1.5 sm:px-3.5">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            {source?.sourceType === 'pdf' ? (
              <FileText className="hidden h-3.5 w-3.5 shrink-0 text-[#dc2626] sm:block" />
            ) : (
              <BookOpen className="hidden h-3.5 w-3.5 shrink-0 text-[#dc2626] sm:block" />
            )}
            <span
              data-testid="reader-source-title"
              className="truncate text-[0.8rem] font-medium text-[#f8fafc]"
              title={source?.title || 'Primary Source Reader'}
            >
              {source?.title || 'Primary Source Reader'}
            </span>
            {source && (
              <span className="hidden shrink-0 rounded border border-[#cbd5e1]/18 bg-[#12141a] px-1.5 py-0.5 font-mono text-[0.62rem] tracking-wider text-[#cbd5e1] sm:inline-block">
                {sourceTypeBadge(source)}
                {source.sourceType === 'pdf' && totalPages > 0 ? ` · ${currentPage}/${totalPages}` : ''}
              </span>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <div ref={setDesktopZoomSlot} />
          <button
            type="button"
            onClick={onOpenSourcePicker}
            data-testid="reader-open-source-btn"
            className="inline-flex min-h-[44px] lg:min-h-[30px] cursor-pointer items-center gap-1.5 rounded-lg border border-[#cbd5e1]/18 bg-[#12141a] px-2.5 text-[0.74rem] font-medium text-[#cbd5e1] transition-colors hover:border-[#dc2626]/60 hover:text-[#f8fafc]"
          >
            <FolderOpen className="h-3.5 w-3.5 text-[#dc2626]" />
            <span>{source ? 'Switch Source' : 'Open Source'}</span>
          </button>

          {onCollapsePane && (
            <button
              type="button"
              onClick={onCollapsePane}
              data-testid="reader-collapse-pane-btn"
              title="Collapse Reader pane"
              aria-label="Collapse Reader pane"
              className="hidden h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[#cbd5e1]/15 bg-[#12141a] text-[#94a3b8] transition-colors hover:border-[#dc2626]/55 hover:text-[#f8fafc] lg:inline-flex"
            >
              <PanelRightClose className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>}

      {/* Main Reading Canvas */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {loadingSource ? (
          <div className="flex flex-1 items-center justify-center text-[0.88rem] text-[#94a3b8]">
            Loading reading source…
          </div>
        ) : sourceError ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 text-center">
            <div className="max-w-md rounded-xl border border-[#dc2626]/45 bg-[#1b0f13] px-4 py-3 text-[0.84rem] text-[#fca5a5]">
              {sourceError}
            </div>
            <button
              type="button"
              onClick={onOpenSourcePicker}
              className="min-h-[44px] cursor-pointer rounded-lg border border-[#cbd5e1]/20 bg-[#12141a] px-4 py-2 text-[0.8rem] text-[#f1f5f9] hover:border-[#dc2626]"
            >
              Choose another source
            </button>
          </div>
        ) : !source ? (
          /* Clean Visual-First Obsidian Empty Stage */
          <div className="flex flex-1 flex-col items-center justify-center overflow-y-auto px-4 py-8">
            <div className="w-full max-w-2xl space-y-6 text-center">
              <div className="space-y-2">
                <div className="mx-auto inline-flex items-center gap-2 rounded-full border border-[#dc2626]/35 bg-[#dc2626]/10 px-3 py-1 font-mono text-[0.68rem] uppercase tracking-[0.14em] text-[#fca5a5]">
                  THEIA Primary Source Reader
                </div>
                <h2 className="text-[1.35rem] font-semibold tracking-tight text-[#f8fafc] sm:text-[1.6rem]">
                  Read, Zoom &amp; Dialogue with Primary Sources
                </h2>
                <p className="mx-auto max-w-lg text-[0.84rem] leading-relaxed text-[#94a3b8]">
                  Open a PDF paper, web article, or read-only{' '}
                  <span className="font-mono text-[#cbd5e1]">ALETHEIORAMA</span> note right inside Talk.
                  THEIA highlights passages, zooms to figures, and surfaces insight cards while Live Voice stays connected.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <button
                  type="button"
                  onClick={onOpenSourcePicker}
                  className="group flex min-h-[44px] cursor-pointer flex-col items-start gap-2 rounded-xl border border-[#cbd5e1]/15 bg-[#12141a] p-4 text-left transition-all hover:border-[#dc2626]/65 hover:bg-[#171216]"
                >
                  <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#dc2626]/35 bg-[#dc2626]/12 text-[#dc2626]">
                    <Upload className="h-4 w-4" />
                  </div>
                  <div className="text-[0.86rem] font-semibold text-[#f8fafc]">Upload PDF / MD</div>
                  <div className="text-[0.74rem] text-[#94a3b8]">
                    HiDPI canvas, dark paper mode &amp; region zoom
                  </div>
                </button>

                <button
                  type="button"
                  onClick={onOpenSourcePicker}
                  className="group flex min-h-[44px] cursor-pointer flex-col items-start gap-2 rounded-xl border border-[#cbd5e1]/15 bg-[#12141a] p-4 text-left transition-all hover:border-[#dc2626]/65 hover:bg-[#171216]"
                >
                  <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#cbd5e1]/20 bg-[#0b0c10] text-[#cbd5e1] group-hover:text-[#dc2626]">
                    <Globe className="h-4 w-4" />
                  </div>
                  <div className="text-[0.86rem] font-semibold text-[#f8fafc]">Paste Article URL</div>
                  <div className="text-[0.74rem] text-[#94a3b8]">
                    Clean Readability extraction in Obsidian prose
                  </div>
                </button>

                <button
                  type="button"
                  onClick={onOpenSourcePicker}
                  className="group flex min-h-[44px] cursor-pointer flex-col items-start gap-2 rounded-xl border border-[#cbd5e1]/15 bg-[#12141a] p-4 text-left transition-all hover:border-[#dc2626]/65 hover:bg-[#171216]"
                >
                  <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#cbd5e1]/20 bg-[#0b0c10] text-[#cbd5e1] group-hover:text-[#dc2626]">
                    <BookMarked className="h-4 w-4" />
                  </div>
                  <div className="text-[0.86rem] font-semibold text-[#f8fafc]">Obsidian Vault</div>
                  <div className="text-[0.74rem] text-[#94a3b8]">
                    Read-only ALETHEIORAMA notes with fuzzy anchoring
                  </div>
                </button>
              </div>
            </div>
          </div>
        ) : source.sourceType === 'pdf' ? (
          <PdfReaderPane
            zoomSlot={toolbarSlot}
            url={source.url}
            title={source.title}
            highlightDirective={highlightDirective}
            zoomDirective={zoomDirective}
            onViewportPageChange={onViewportPageChange}
          />
        ) : (
          <ArticleReaderPane
            zoomSlot={toolbarSlot}
            title={source.title}
            author={source.author}
            siteName={source.article?.siteName}
            sourceUrl={source.sourceType === 'web_article' ? source.url : undefined}
            vaultPath={source.vaultPath}
            contentHtml={source.article?.contentHtml}
            markdownContent={source.markdownContent}
            highlightDirective={highlightDirective}
            zoomDirective={zoomDirective}
          />
        )}

        {/* Floating Next-Inquiry Chips */}
        {inquiries.length > 0 && onSelectInquiry && (
          <div
            data-testid="reader-inquiry-chips"
            className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center px-3"
          >
            <div className="pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1.5">
              {inquiries.slice(0, 4).map((chip) => (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => onSelectInquiry(chip)}
                  className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-full border border-[#cbd5e1]/20 bg-[#12141a]/92 px-3 py-1 text-[0.74rem] text-[#cbd5e1] shadow-lg backdrop-blur-md transition-all hover:border-[#dc2626]/70 hover:bg-[#1a1013] hover:text-[#f8fafc]"
                >
                  <Sparkles className="h-3 w-3 shrink-0 text-[#dc2626]" />
                  <span className="max-w-[220px] truncate">{chip.label}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
