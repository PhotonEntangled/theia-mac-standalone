import { useState } from 'react';
import {
  BookOpen,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Quote,
  Scale,
  User,
  X,
} from 'lucide-react';
import type { ShowWidgetCardDirective, SourceLocator, WidgetCardPayload } from './types';

export interface WidgetCardItemProps {
  card: ShowWidgetCardDirective;
  inline?: boolean;
  onDismiss?: (cardId: string) => void;
  onOpenVaultNote?: (qmdPath: string, title?: string) => void;
  onJumpToLocator?: (sourceId: string | undefined, locator: SourceLocator) => void;
}

export function WidgetCardItem({
  card,
  inline = false,
  onDismiss,
  onOpenVaultNote,
  onJumpToLocator,
}: WidgetCardItemProps) {
  const { payload } = card;

  const badgeMeta = (() => {
    switch (payload.cardType) {
      case 'term_definition':
        return { label: 'TERM DEFINITION', icon: BookOpen };
      case 'primary_source_quote':
        return { label: 'PRIMARY SOURCE', icon: Quote };
      case 'thinker_bio':
        return { label: 'THINKER PROFILE', icon: User };
      case 'argument_comparison':
        return { label: 'ARGUMENT COMPARISON', icon: Scale };
    }
  })();

  const Icon = badgeMeta.icon;

  return (
    <article
      data-testid={`widget-card-${payload.cardType}`}
      className={`relative overflow-hidden rounded-xl border border-[#cbd5e1]/18 bg-[#12141a]/95 text-[#f1f5f9] shadow-[0_12px_36px_rgba(0,0,0,0.55)] backdrop-blur-md ${
        inline ? 'my-2 w-full max-w-xl' : 'w-full'
      }`}
    >
      {/* Crimson top accent hairline */}
      <div className="h-[2px] w-full bg-gradient-to-r from-[#dc2626] via-[#dc2626]/65 to-transparent" />

      <div className="p-3.5 sm:p-4">
        {/* Header */}
        <div className="mb-2.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Icon className="h-3.5 w-3.5 text-[#dc2626]" />
            <span className="font-mono text-[0.65rem] font-semibold tracking-[0.14em] text-[#94a3b8]">
              {badgeMeta.label}
            </span>
          </div>
          {onDismiss && (
            <button
              type="button"
              onClick={() => onDismiss(card.cardId)}
              aria-label="Dismiss card"
              className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[#94a3b8] transition-colors hover:bg-[#1e222d] hover:text-[#f8fafc]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* Body by cardType */}
        {renderCardBody(payload, onOpenVaultNote, onJumpToLocator)}
      </div>
    </article>
  );
}

function renderCardBody(
  payload: WidgetCardPayload,
  onOpenVaultNote?: (qmdPath: string, title?: string) => void,
  onJumpToLocator?: (sourceId: string | undefined, locator: SourceLocator) => void,
) {
  switch (payload.cardType) {
    case 'term_definition':
      return (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-baseline gap-2">
            <h4 className="text-[1rem] font-semibold tracking-tight text-[#f8fafc]">
              {payload.term}
            </h4>
            {payload.originalScript && (
              <span className="rounded border border-[#cbd5e1]/15 bg-[#0b0c10] px-1.5 py-0.5 font-mono text-[0.72rem] text-[#cbd5e1]">
                {payload.originalScript}
              </span>
            )}
          </div>
          <p className="text-[0.84rem] leading-relaxed text-[#cbd5e1]">{payload.summary}</p>
          {payload.nuance && (
            <div className="rounded-lg border-l-2 border-[#dc2626] bg-[#0b0c10]/80 px-3 py-2 text-[0.78rem] leading-relaxed text-[#94a3b8]">
              {payload.nuance}
            </div>
          )}
          {payload.vaultLinks && payload.vaultLinks.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {payload.vaultLinks.map((vl) => (
                <button
                  key={vl.qmdPath}
                  type="button"
                  onClick={() => onOpenVaultNote?.(vl.qmdPath, vl.title)}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#cbd5e1]/20 bg-[#0b0c10] px-2 py-1 text-[0.72rem] text-[#cbd5e1] transition-colors hover:border-[#dc2626]/60 hover:text-[#f8fafc]"
                >
                  <ExternalLink className="h-3 w-3 text-[#dc2626]" />
                  <span>{vl.title}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      );

    case 'primary_source_quote':
      return (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div>
              <h4 className="text-[0.9rem] font-semibold text-[#f8fafc]">{payload.work}</h4>
              <p className="text-[0.74rem] text-[#94a3b8]">{payload.author}</p>
            </div>
            <span className="rounded-md border border-[#dc2626]/40 bg-[#dc2626]/12 px-2 py-0.5 font-mono text-[0.68rem] text-[#fca5a5]">
              {payload.citation}
            </span>
          </div>
          <blockquote className="rounded-lg border-l-2 border-[#dc2626] bg-[#0b0c10]/85 px-3 py-2.5 font-serif text-[0.86rem] italic leading-relaxed text-[#e2e8f0]">
            &ldquo;{payload.quote}&rdquo;
          </blockquote>
          {payload.locator && onJumpToLocator && (
            <button
              type="button"
              onClick={() => onJumpToLocator(payload.sourceId, payload.locator!)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[#dc2626]/45 bg-[#dc2626]/15 px-2.5 py-1 text-[0.74rem] font-medium text-[#fca5a5] transition-colors hover:bg-[#dc2626]/25"
            >
              <Quote className="h-3 w-3" />
              <span>Jump &amp; highlight passage</span>
            </button>
          )}
        </div>
      );

    case 'thinker_bio':
      return (
        <div className="space-y-2.5">
          <div>
            <h4 className="text-[0.98rem] font-semibold text-[#f8fafc]">{payload.name}</h4>
            <div className="mt-1 flex flex-wrap gap-1.5">
              <span className="rounded border border-[#cbd5e1]/15 bg-[#0b0c10] px-2 py-0.5 font-mono text-[0.68rem] text-[#cbd5e1]">
                {payload.era}
              </span>
              <span className="rounded border border-[#dc2626]/35 bg-[#dc2626]/10 px-2 py-0.5 text-[0.68rem] text-[#fca5a5]">
                {payload.tradition}
              </span>
            </div>
          </div>
          <p className="text-[0.83rem] leading-relaxed text-[#cbd5e1]">{payload.coreThesis}</p>
          {payload.keyWorks.length > 0 && (
            <div className="space-y-1">
              <div className="font-mono text-[0.62rem] uppercase tracking-[0.12em] text-[#64748b]">
                Key Works
              </div>
              <div className="flex flex-wrap gap-1.5">
                {payload.keyWorks.map((w) => (
                  <span
                    key={w}
                    className="rounded-md border border-[#cbd5e1]/12 bg-[#0b0c10] px-2 py-0.5 text-[0.72rem] text-[#cbd5e1]"
                  >
                    {w}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      );

    case 'argument_comparison':
      return (
        <div className="space-y-2.5">
          <h4 className="text-[0.92rem] font-semibold text-[#f8fafc]">{payload.topic}</h4>
          <div className="space-y-2">
            {payload.positions.map((pos, idx) => (
              <div
                key={`${pos.thinker}-${idx}`}
                className="rounded-lg border border-[#cbd5e1]/12 bg-[#0b0c10]/85 p-2.5"
              >
                <div className="mb-1 flex items-center gap-1.5">
                  <span className="inline-block h-1.5 w-1.5 rounded-full bg-[#dc2626]" />
                  <span className="text-[0.78rem] font-semibold text-[#f8fafc]">
                    {pos.thinker}
                  </span>
                </div>
                <p className="text-[0.78rem] leading-snug text-[#cbd5e1]">{pos.claim}</p>
                <p className="mt-1 text-[0.72rem] text-[#94a3b8]">
                  <span className="font-mono text-[0.66rem] uppercase text-[#64748b]">Premise: </span>
                  {pos.keyPremise}
                </p>
              </div>
            ))}
          </div>
          <div className="rounded-lg border border-[#dc2626]/35 bg-[#dc2626]/10 px-3 py-2 text-[0.78rem] leading-relaxed text-[#f1f5f9]">
            <span className="font-mono text-[0.66rem] font-semibold uppercase tracking-[0.1em] text-[#fca5a5]">
              Crux:{' '}
            </span>
            {payload.crux}
          </div>
        </div>
      );
  }
}

export interface WidgetCardOverlayProps {
  cards: ShowWidgetCardDirective[];
  onDismiss: (cardId: string) => void;
  onDismissAll: () => void;
  onOpenVaultNote?: (qmdPath: string, title?: string) => void;
  onJumpToLocator?: (sourceId: string | undefined, locator: SourceLocator) => void;
}

export function WidgetCardOverlay({
  cards,
  onDismiss,
  onDismissAll,
  onOpenVaultNote,
  onJumpToLocator,
}: WidgetCardOverlayProps) {
  const [mobileExpanded, setMobileExpanded] = useState(false);

  if (cards.length === 0) return null;

  return (
    <>
      {/* Desktop: Floating translucent obsidian rail top-right */}
      <aside
        aria-label="Reader Insight Cards"
        className="pointer-events-none fixed right-4 top-16 bottom-16 z-30 hidden w-[380px] flex-col gap-2.5 overflow-y-auto pr-1 lg:flex"
      >
        {cards.length > 1 && (
          <div className="pointer-events-auto flex justify-end">
            <button
              type="button"
              onClick={onDismissAll}
              className="cursor-pointer rounded-md border border-[#cbd5e1]/15 bg-[#0b0c10]/90 px-2.5 py-1 text-[0.7rem] text-[#94a3b8] backdrop-blur-md hover:border-[#dc2626]/50 hover:text-[#f8fafc]"
            >
              Clear all ({cards.length})
            </button>
          </div>
        )}
        {cards.map((card) => (
          <div key={card.cardId} className="pointer-events-auto">
            <WidgetCardItem
              card={card}
              onDismiss={onDismiss}
              onOpenVaultNote={onOpenVaultNote}
              onJumpToLocator={onJumpToLocator}
            />
          </div>
        ))}
      </aside>

      {/* Mobile PWA (<1024px): Peekable bottom sheet above the 48px voice dock */}
      <div className="fixed inset-x-0 bottom-[52px] z-30 px-2.5 pb-1 lg:hidden">
        <div
          className={`mx-auto max-w-lg overflow-hidden rounded-t-2xl border border-[#cbd5e1]/20 bg-[#0b0c10]/95 shadow-2xl backdrop-blur-md transition-all duration-200 ${
            mobileExpanded ? 'max-h-[76vh]' : 'max-h-[34vh]'
          } flex flex-col`}
        >
          <div className="flex shrink-0 items-center justify-between border-b border-[#cbd5e1]/10 px-3 py-1.5">
            <button
              type="button"
              onClick={() => setMobileExpanded((v) => !v)}
              className="flex cursor-pointer items-center gap-1.5 text-[0.72rem] font-medium text-[#cbd5e1]"
            >
              {mobileExpanded ? (
                <ChevronDown className="h-3.5 w-3.5 text-[#dc2626]" />
              ) : (
                <ChevronUp className="h-3.5 w-3.5 text-[#dc2626]" />
              )}
              <span>
                {cards.length} Insight {cards.length === 1 ? 'Card' : 'Cards'}
              </span>
            </button>
            <button
              type="button"
              onClick={onDismissAll}
              className="cursor-pointer text-[0.7rem] text-[#94a3b8] hover:text-[#f8fafc]"
            >
              Dismiss
            </button>
          </div>
          <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-2.5">
            {cards.map((card) => (
              <WidgetCardItem
                key={card.cardId}
                card={card}
                onDismiss={onDismiss}
                onOpenVaultNote={onOpenVaultNote}
                onJumpToLocator={onJumpToLocator}
              />
            ))}
          </div>
        </div>
      </div>
    </>
  );
}
