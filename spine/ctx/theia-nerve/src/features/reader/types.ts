export interface TextQuoteSelector {
  type: 'TextQuoteSelector';
  exact: string;
  prefix?: string;
  suffix?: string;
}

export interface NormalizedRect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface SourceLocator {
  page?: number;
  cfi?: string;
  sectionIndex?: number;
  section?: string;
  quote?: TextQuoteSelector;
  rects?: NormalizedRect[];
}

export type ReaderSourceType = 'pdf' | 'markdown' | 'web_article' | 'obsidian_note';

export interface OpenSourceDirective {
  type: 'reader.open_source';
  directiveId: string;
  turnId: string;
  sourceId: string;
  sourceType: ReaderSourceType;
  title: string;
  author?: string;
  url: string;
  vaultPath?: string;
  initialLocator?: SourceLocator;
  darkPaperFilter?: boolean;
  createdAt?: number;
}

export interface HighlightPassageDirective {
  type: 'reader.highlight_passage';
  directiveId: string;
  turnId: string;
  sourceId?: string;
  highlightId: string;
  locator: SourceLocator;
  style?: 'active_speech' | 'citation_pin' | 'contrast_claim';
  scrollBehavior?: 'smooth' | 'instant' | 'none';
  pulse?: boolean;
  clearPreviousActive?: boolean;
  label?: string;
  createdAt?: number;
}

export interface ZoomToRegionDirective {
  type: 'reader.zoom_to_region';
  directiveId: string;
  turnId: string;
  sourceId?: string;
  page?: number;
  region?: NormalizedRect;
  anchorQuote?: string;
  scale?: number;
  paddingPx?: number;
  durationMs?: number;
  reset?: boolean;
  createdAt?: number;
}

export interface TermDefinitionCard {
  cardType: 'term_definition';
  term: string;
  originalScript?: string;
  summary: string;
  nuance?: string;
  vaultLinks?: Array<{ title: string; qmdPath: string }>;
}

export interface PrimarySourceQuoteCard {
  cardType: 'primary_source_quote';
  work: string;
  author: string;
  citation: string;
  quote: string;
  sourceId?: string;
  locator?: SourceLocator;
}

export interface ThinkerBioCard {
  cardType: 'thinker_bio';
  name: string;
  era: string;
  tradition: string;
  coreThesis: string;
  keyWorks: string[];
}

export interface ArgumentComparisonCard {
  cardType: 'argument_comparison';
  topic: string;
  positions: Array<{
    thinker: string;
    claim: string;
    keyPremise: string;
  }>;
  crux: string;
}

export type WidgetCardPayload =
  | TermDefinitionCard
  | PrimarySourceQuoteCard
  | ThinkerBioCard
  | ArgumentComparisonCard;

export interface ShowWidgetCardDirective {
  type: 'reader.show_widget_card';
  directiveId: string;
  turnId: string;
  cardId: string;
  priority?: 'immediate' | 'prefetched_ready';
  pinned?: boolean;
  payload: WidgetCardPayload;
  createdAt?: number;
}

export interface InquiryChip {
  id: string;
  label: string;
  intent: 'define_term' | 'compare_thinker' | 'jump_vault_note' | 'challenge_claim';
  prompt: string;
  prefetchedCardId?: string;
}

export interface SuggestNextInquiriesDirective {
  type: 'reader.suggest_next_inquiries';
  directiveId: string;
  turnId: string;
  sourceId?: string;
  inquiries: InquiryChip[];
  createdAt?: number;
}

export type ReaderDirective =
  | OpenSourceDirective
  | HighlightPassageDirective
  | ZoomToRegionDirective
  | ShowWidgetCardDirective
  | SuggestNextInquiriesDirective;

export interface ReaderStoredFile {
  id: string;
  title: string;
  originalName: string;
  storedFileName: string;
  kind: 'pdf' | 'markdown';
  mimeType: string;
  sizeBytes: number;
  uploadedAt: number;
  url: string;
}

export interface ReaderArticleData {
  url: string;
  title: string;
  byline: string | null;
  siteName: string | null;
  excerpt: string | null;
  contentHtml: string;
  textContent: string;
  length: number;
}

export interface ReaderVaultNoteData {
  title: string;
  path: string;
  folder: string;
  content: string;
  textContent: string;
  headings: Array<{ level: number; text: string }>;
  size: number;
  updatedAt: number;
  readOnly: true;
}

export interface ActiveReaderSource {
  sourceId: string;
  sourceType: ReaderSourceType;
  title: string;
  author?: string;
  url: string;
  vaultPath?: string;
  article?: ReaderArticleData;
  markdownContent?: string;
  textContent?: string;
}
