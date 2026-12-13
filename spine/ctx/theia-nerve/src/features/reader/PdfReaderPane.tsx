/**
 * PdfReaderPane — pdfjs-dist v5/v6 HiDPI Canvas + TextLayer Renderer
 *
 * Features:
 *  - Obsidian dark-paper canvas inversion toggle (uninverted crimson highlight overlay)
 *  - Smooth zoom controls + programmatic zoom_to_region (scale + page/rect focal scroll)
 *  - Programmatic highlight_passage via TextQuoteSelector on TextLayer or normalized rects
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getDocument, GlobalWorkerOptions, TextLayer } from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist/types/src/display/api';
import { Contrast } from 'lucide-react';
import { ReaderZoom } from './ReaderZoom';
import { applyCrimsonHighlight, clearReaderHighlights } from './textAnchor';
import type {
  HighlightPassageDirective,
  NormalizedRect,
  ZoomToRegionDirective,
} from './types';

GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString();

interface PdfPageViewProps {
  pdf: PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  darkPaper: boolean;
  highlightRects?: NormalizedRect[];
  highlightLabel?: string;
  onRegisterPageEl: (pageNumber: number, el: HTMLDivElement | null) => void;
  onRegisterTextLayerEl: (pageNumber: number, el: HTMLDivElement | null) => void;
}

function PdfPageView({
  pdf,
  pageNumber,
  scale,
  darkPaper,
  highlightRects,
  highlightLabel,
  onRegisterPageEl,
  onRegisterTextLayerEl,
}: PdfPageViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const [dims, setDims] = useState<{ width: number; height: number }>({ width: 720, height: 960 });

  useEffect(() => {
    onRegisterPageEl(pageNumber, containerRef.current);
    onRegisterTextLayerEl(pageNumber, textLayerRef.current);
    return () => {
      onRegisterPageEl(pageNumber, null);
      onRegisterTextLayerEl(pageNumber, null);
    };
  }, [pageNumber, onRegisterPageEl, onRegisterTextLayerEl]);

  useEffect(() => {
    let cancelled = false;
    let renderTask: { cancel?: () => void; promise: Promise<void> } | null = null;
    let textLayerInstance: TextLayer | null = null;

    const renderPage = async () => {
      let page: PDFPageProxy;
      try {
        page = await pdf.getPage(pageNumber);
      } catch {
        return;
      }
      if (cancelled) return;

      const viewport = page.getViewport({ scale });
      setDims({ width: viewport.width, height: viewport.height });

      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.style.width = `${viewport.width}px`;
      canvas.style.height = `${viewport.height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      renderTask = page.render({
        canvas,
        canvasContext: ctx,
        viewport,
      });

      try {
        await renderTask.promise;
      } catch {
        return;
      }
      if (cancelled) return;

      const textLayerDiv = textLayerRef.current;
      if (textLayerDiv) {
        textLayerDiv.innerHTML = '';
        textLayerDiv.style.width = `${viewport.width}px`;
        textLayerDiv.style.height = `${viewport.height}px`;
        textLayerDiv.style.setProperty('--scale-factor', String(scale));
        try {
          const textContent = await page.getTextContent();
          if (cancelled) return;
          textLayerInstance = new TextLayer({
            textContentSource: textContent,
            container: textLayerDiv,
            viewport,
          });
          await textLayerInstance.render();
        } catch {
          // ignore text layer abort during rapid zoom
        }
      }
    };

    void renderPage();

    return () => {
      cancelled = true;
      try {
        renderTask?.cancel?.();
      } catch {
        // ignore
      }
      try {
        textLayerInstance?.cancel();
      } catch {
        // ignore
      }
    };
  }, [pdf, pageNumber, scale]);

  return (
    <div
      ref={containerRef}
      data-pdf-page={pageNumber}
      style={{ width: dims.width, height: dims.height }}
      className="relative mx-auto mb-5 shrink-0 overflow-hidden rounded-md border border-[#cbd5e1]/12 bg-[#0b0c10] shadow-[0_12px_36px_rgba(0,0,0,0.55)] transition-transform duration-300"
    >
      <canvas
        ref={canvasRef}
        className="block"
        style={
          darkPaper
            ? { filter: 'invert(0.92) hue-rotate(180deg) contrast(1.04)' }
            : undefined
        }
      />

      {/* Selectable PDF.js TextLayer (sits uninverted above canvas) */}
      <div
        ref={textLayerRef}
        className="theia-pdf-text-layer absolute inset-0 overflow-hidden leading-none opacity-90 [&_span]:absolute [&_span]:origin-top-left [&_span]:whitespace-pre [&_span]:text-transparent [&_span]:selection:bg-[#dc2626]/35"
      />

      {/* Normalized Rect Highlight Overlay (uninverted crimson) */}
      {highlightRects && highlightRects.length > 0 && (
        <div className="pointer-events-none absolute inset-0">
          {highlightRects.map((rect, idx) => (
            <div
              key={idx}
              title={highlightLabel}
              style={{
                left: `${rect.x1 * 100}%`,
                top: `${rect.y1 * 100}%`,
                width: `${Math.max(0.02, rect.x2 - rect.x1) * 100}%`,
                height: `${Math.max(0.015, rect.y2 - rect.y1) * 100}%`,
              }}
              className="absolute rounded-[3px] border-l-2 border-[#dc2626] bg-[#dc2626]/24 shadow-[0_0_16px_rgba(220,38,38,0.3)] animate-[pulse_1.2s_ease-in-out_2]"
            />
          ))}
        </div>
      )}

      <div className="pointer-events-none absolute bottom-2 right-2.5 rounded bg-[#0b0c10]/80 px-1.5 py-0.5 font-mono text-[0.65rem] text-[#94a3b8]">
        p. {pageNumber}
      </div>
    </div>
  );
}

export interface PdfReaderPaneProps {
  url: string;
  title: string;
  initialPage?: number;
  darkPaperDefault?: boolean;
  highlightDirective?: HighlightPassageDirective | null;
  zoomDirective?: ZoomToRegionDirective | null;
  zoomSlot?: HTMLElement | null;
  onViewportPageChange?: (page: number, totalPages: number) => void;
}

export function PdfReaderPane({
  url,
  title,
  initialPage,
  darkPaperDefault = true,
  highlightDirective,
  zoomDirective,
  zoomSlot,
  onViewportPageChange,
}: PdfReaderPaneProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pageElsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const textLayerElsRef = useRef<Map<number, HTMLDivElement>>(new Map());

  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(initialPage || 1);
  const fitPageWidth = useRef(612);
  const [scale, setScale] = useState(1.15);
  const [darkPaper, setDarkPaper] = useState(darkPaperDefault);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeRects, setActiveRects] = useState<{
    page: number;
    rects: NormalizedRect[];
    label?: string;
  } | null>(null);

  const registerPageEl = useCallback((pageNumber: number, el: HTMLDivElement | null) => {
    if (el) pageElsRef.current.set(pageNumber, el);
    else pageElsRef.current.delete(pageNumber);
  }, []);

  const registerTextLayerEl = useCallback((pageNumber: number, el: HTMLDivElement | null) => {
    if (el) textLayerElsRef.current.set(pageNumber, el);
    else textLayerElsRef.current.delete(pageNumber);
  }, []);

  const fitWidth = useCallback(() => {
    const scroller = scrollRef.current;
    if (!scroller?.clientWidth) return;
    const style = window.getComputedStyle(scroller);
    const available = scroller.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    // Reserve room for the page border and round down so fit never introduces side scrolling.
    setScale(Math.max(0.1, Math.min(1.6, Math.floor(((available - 2) / fitPageWidth.current) * 100) / 100)));
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setActiveRects(null);

    const loadingTask = getDocument({ url, withCredentials: false });
    loadingTask.promise
      .then(async (doc) => {
        if (cancelled) return;
        const page = initialPage && initialPage <= doc.numPages ? initialPage : 1;
        const pageWidth = (await doc.getPage(page)).getViewport({ scale: 1 }).width;
        if (cancelled) return;
        fitPageWidth.current = pageWidth;
        setPdf(doc);
        setNumPages(doc.numPages);
        setCurrentPage(page);
        setLoading(false);
        onViewportPageChange?.(page, doc.numPages);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Failed to load PDF document');
        setLoading(false);
      });

    return () => {
      cancelled = true;
      void loadingTask.destroy();
    };
  }, [url, initialPage, onViewportPageChange]);

  useLayoutEffect(() => {
    if (pdf && !loading) fitWidth();
  }, [pdf, loading, fitWidth]);

  const scrollToPage = useCallback((pageNumber: number, region?: NormalizedRect) => {
    const scroller = scrollRef.current;
    const pageEl = pageElsRef.current.get(pageNumber);
    if (!scroller || !pageEl) return;

    const scrollerRect = scroller.getBoundingClientRect();
    const pageRect = pageEl.getBoundingClientRect();
    const regionOffsetY = region ? pageRect.height * region.y1 : 0;
    const targetTop =
      scroller.scrollTop +
      (pageRect.top - scrollerRect.top) +
      regionOffsetY -
      scrollerRect.height * 0.25;
    scroller.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
    setCurrentPage(pageNumber);
    onViewportPageChange?.(pageNumber, numPages);
  }, [numPages, onViewportPageChange]);

  // Execute zoom_to_region directives
  useEffect(() => {
    if (!zoomDirective || !pdf) return;
    if (zoomDirective.reset) {
      fitWidth();
      return;
    }
    if (typeof zoomDirective.scale === 'number') {
      setScale(Math.max(0.6, Math.min(3.5, zoomDirective.scale)));
    } else if (zoomDirective.region) {
      const boxWidth = Math.max(0.2, zoomDirective.region.x2 - zoomDirective.region.x1);
      setScale((prev) => Math.max(1.35, Math.min(2.6, Number((prev / boxWidth).toFixed(2)))));
    } else {
      setScale((prev) => Math.min(2.2, Number((prev * 1.25).toFixed(2))));
    }

    const targetPage = zoomDirective.page || currentPage;
    const timer = window.setTimeout(() => {
      scrollToPage(targetPage, zoomDirective.region);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [zoomDirective, pdf, currentPage, fitWidth, scrollToPage]);

  // Execute highlight_passage directives
  useEffect(() => {
    if (!highlightDirective || !pdf) return;
    const { locator, clearPreviousActive, pulse, style, label, scrollBehavior } = highlightDirective;
    const targetPage = locator.page || currentPage;

    if (locator.rects && locator.rects.length > 0) {
      setActiveRects({ page: targetPage, rects: locator.rects, label });
      scrollToPage(targetPage, locator.rects[0]);
      return;
    }

    if (locator.page) {
      scrollToPage(targetPage);
    }

    if (locator.quote) {
      // Allow TextLayer render tick if page just scrolled/zoomed
      const timer = window.setTimeout(() => {
        if (clearPreviousActive !== false) {
          for (const el of textLayerElsRef.current.values()) {
            clearReaderHighlights(el);
          }
        }
        const candidates = locator.page
          ? [locator.page]
          : Array.from(textLayerElsRef.current.keys()).sort((a, b) => a - b);

        for (const p of candidates) {
          const textEl = textLayerElsRef.current.get(p);
          if (!textEl) continue;
          const res = applyCrimsonHighlight(textEl, locator.quote!, {
            clearPrevious: false,
            scrollContainer: scrollRef.current,
            scrollBehavior: scrollBehavior === 'instant' ? 'instant' : 'smooth',
            pulse,
            style,
            label,
          });
          if (res.matched) {
            setCurrentPage(p);
            onViewportPageChange?.(p, numPages);
            break;
          }
        }
      }, 220);
      return () => window.clearTimeout(timer);
    }
  }, [highlightDirective, pdf, currentPage, numPages, scrollToPage, onViewportPageChange]);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-[#0b0c10]">
      <ReaderZoom
        slot={zoomSlot}
        percent={Math.round(scale * 100)}
        onDecrease={() => setScale(s => Math.max(0.1, Number((s - 0.15).toFixed(2))))}
        onIncrease={() => setScale(s => Math.min(3.5, Number((s + 0.15).toFixed(2))))}
        onReset={fitWidth}
      >
        <button
          type="button"
          onClick={() => setDarkPaper(d => !d)}
          aria-label="Dark paper"
          aria-pressed={darkPaper}
          className={`grid min-h-9 min-w-7 place-items-center rounded ${darkPaper ? 'bg-[#dc2626]/20 text-[#fca5a5]' : 'text-[#94a3b8] hover:bg-[#1e222d]'}`}
        ><Contrast aria-hidden="true" className="size-3.5" /></button>
      </ReaderZoom>

      {/* Scrollable PDF canvas */}
      <div
        ref={scrollRef}
        aria-label={`PDF Reader: ${title}`}
        className="min-h-0 flex-1 overflow-auto px-3 pb-16 pt-3"
      >
        {loading && (
          <div className="flex h-full items-center justify-center text-[0.85rem] text-[#94a3b8]">
            Rendering PDF pages…
          </div>
        )}
        {error && (
          <div className="mx-auto mt-16 max-w-md rounded-xl border border-[#dc2626]/40 bg-[#1a0f12] p-4 text-[0.84rem] text-[#fca5a5]">
            {error}
          </div>
        )}
        {pdf &&
          !loading &&
          !error &&
          Array.from({ length: numPages }, (_, idx) => idx + 1).map((pageNum) => (
            <PdfPageView
              key={pageNum}
              pdf={pdf}
              pageNumber={pageNum}
              scale={scale}
              darkPaper={darkPaper}
              highlightRects={activeRects?.page === pageNum ? activeRects.rects : undefined}
              highlightLabel={activeRects?.page === pageNum ? activeRects.label : undefined}
              onRegisterPageEl={registerPageEl}
              onRegisterTextLayerEl={registerTextLayerEl}
            />
          ))}
      </div>
    </div>
  );
}
