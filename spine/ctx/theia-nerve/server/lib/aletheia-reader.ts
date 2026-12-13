/**
 * Aletheia Interactive Voice & Paper Zoom Reader — Core Backend Library
 *
 * Provides:
 *  - Zod 4 schemas for the 5 structured reader directives & 4 generative widget cards
 *  - Local document storage for uploaded PDF / Markdown papers (/srv/aletheia/data/reader-docs)
 *  - SSRF-guarded URL validation + @mozilla/readability + linkedom + DOMPurify extraction
 *  - Read-only path-jailed reader for ALETHEIORAMA Obsidian Markdown notes
 */

import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import { z } from 'zod';
import { ALETHEIA_VAULT_DIR, searchVaultWithQmd } from './vault-memory.js';

// ── Constants ────────────────────────────────────────────────────────

export const DEFAULT_READER_DOCS_DIR = '/srv/aletheia/data/reader-docs';
export const MAX_READER_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB
export const MAX_ARTICLE_HTML_BYTES = 5 * 1024 * 1024; // 5 MB
export const ARTICLE_FETCH_TIMEOUT_MS = 15_000;
export const MAX_ARTICLE_REDIRECTS = 5;

const ALLOWED_READER_EXTENSIONS = new Set(['.pdf', '.md', '.markdown', '.txt']);
const SAFE_DOC_ID_RE = /^[a-zA-Z0-9_-]{4,80}$/;

export function getReaderDocsDir(): string {
  return process.env.ALETHEIA_READER_DOCS_DIR || DEFAULT_READER_DOCS_DIR;
}

export function getReaderVaultDir(): string {
  return process.env.ALETHEIA_VAULT_DIR || ALETHEIA_VAULT_DIR;
}

// ── Zod 4 Reader Protocol Schemas ────────────────────────────────────

export const TextQuoteSelectorSchema = z.object({
  type: z.literal('TextQuoteSelector').default('TextQuoteSelector'),
  exact: z.string().min(1).max(2000),
  prefix: z.string().max(120).optional(),
  suffix: z.string().max(120).optional(),
});

export const NormalizedRectSchema = z.object({
  x1: z.number().min(0).max(1),
  y1: z.number().min(0).max(1),
  x2: z.number().min(0).max(1),
  y2: z.number().min(0).max(1),
});

export const SourceLocatorSchema = z.object({
  page: z.number().int().min(1).optional(),
  cfi: z.string().optional(),
  sectionIndex: z.number().int().min(0).optional(),
  section: z.string().max(200).optional(),
  quote: TextQuoteSelectorSchema.optional(),
  rects: z.array(NormalizedRectSchema).optional(),
});

export const ReaderSourceTypeSchema = z.enum([
  'pdf',
  'markdown',
  'web_article',
  'obsidian_note',
]);

export const OpenSourceDirectiveSchema = z.object({
  type: z.literal('reader.open_source'),
  directiveId: z.string().min(1),
  turnId: z.string().min(1),
  sourceId: z.string().min(1),
  sourceType: ReaderSourceTypeSchema,
  title: z.string().min(1),
  author: z.string().optional(),
  url: z.string().min(1),
  vaultPath: z.string().optional(),
  initialLocator: SourceLocatorSchema.optional(),
  darkPaperFilter: z.boolean().default(true),
  createdAt: z.number().int().optional(),
});

export const HighlightPassageDirectiveSchema = z.object({
  type: z.literal('reader.highlight_passage'),
  directiveId: z.string().min(1),
  turnId: z.string().min(1),
  sourceId: z.string().optional(),
  highlightId: z.string().min(1),
  locator: SourceLocatorSchema,
  style: z.enum(['active_speech', 'citation_pin', 'contrast_claim']).default('active_speech'),
  scrollBehavior: z.enum(['smooth', 'instant', 'none']).default('smooth'),
  pulse: z.boolean().default(true),
  clearPreviousActive: z.boolean().default(true),
  label: z.string().max(100).optional(),
  createdAt: z.number().int().optional(),
});

export const ZoomToRegionDirectiveSchema = z.object({
  type: z.literal('reader.zoom_to_region'),
  directiveId: z.string().min(1),
  turnId: z.string().min(1),
  sourceId: z.string().optional(),
  page: z.number().int().min(1).optional(),
  region: NormalizedRectSchema.optional(),
  anchorQuote: z.string().max(500).optional(),
  scale: z.number().min(0.6).max(3.5).optional(),
  paddingPx: z.number().int().min(0).max(160).default(32),
  durationMs: z.number().int().min(150).max(1200).default(550),
  reset: z.boolean().default(false),
  createdAt: z.number().int().optional(),
});

export const TermDefinitionCardSchema = z.object({
  cardType: z.literal('term_definition'),
  term: z.string().min(1).max(160),
  originalScript: z.string().max(200).optional(),
  summary: z.string().min(1).max(1200),
  nuance: z.string().max(800).optional(),
  vaultLinks: z
    .array(
      z.object({
        title: z.string().min(1).max(160),
        qmdPath: z.string().min(1).max(400),
      }),
    )
    .max(6)
    .default([]),
});

export const PrimarySourceQuoteCardSchema = z.object({
  cardType: z.literal('primary_source_quote'),
  work: z.string().min(1).max(200),
  author: z.string().min(1).max(160),
  citation: z.string().min(1).max(160),
  quote: z.string().min(1).max(2000),
  sourceId: z.string().optional(),
  locator: SourceLocatorSchema.optional(),
});

export const ThinkerBioCardSchema = z.object({
  cardType: z.literal('thinker_bio'),
  name: z.string().min(1).max(160),
  era: z.string().min(1).max(120),
  tradition: z.string().min(1).max(160),
  coreThesis: z.string().min(1).max(1200),
  keyWorks: z.array(z.string().min(1).max(200)).min(1).max(4),
});

export const ArgumentComparisonCardSchema = z.object({
  cardType: z.literal('argument_comparison'),
  topic: z.string().min(1).max(200),
  positions: z
    .array(
      z.object({
        thinker: z.string().min(1).max(160),
        claim: z.string().min(1).max(600),
        keyPremise: z.string().min(1).max(600),
      }),
    )
    .min(2)
    .max(3),
  crux: z.string().min(1).max(800),
});

export const WidgetCardPayloadSchema = z.discriminatedUnion('cardType', [
  TermDefinitionCardSchema,
  PrimarySourceQuoteCardSchema,
  ThinkerBioCardSchema,
  ArgumentComparisonCardSchema,
]);

export const ShowWidgetCardDirectiveSchema = z.object({
  type: z.literal('reader.show_widget_card'),
  directiveId: z.string().min(1),
  turnId: z.string().min(1),
  cardId: z.string().min(1),
  priority: z.enum(['immediate', 'prefetched_ready']).default('immediate'),
  pinned: z.boolean().default(false),
  payload: WidgetCardPayloadSchema,
  createdAt: z.number().int().optional(),
});

export const InquiryChipSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1).max(72),
  intent: z
    .enum(['define_term', 'compare_thinker', 'jump_vault_note', 'challenge_claim'])
    .default('define_term'),
  prompt: z.string().min(1).max(500),
  prefetchedCardId: z.string().optional(),
});

export const SuggestNextInquiriesDirectiveSchema = z.object({
  type: z.literal('reader.suggest_next_inquiries'),
  directiveId: z.string().min(1),
  turnId: z.string().min(1),
  sourceId: z.string().optional(),
  inquiries: z.array(InquiryChipSchema).min(2).max(4),
  createdAt: z.number().int().optional(),
});

export const ReaderDirectiveSchema = z.discriminatedUnion('type', [
  OpenSourceDirectiveSchema,
  HighlightPassageDirectiveSchema,
  ZoomToRegionDirectiveSchema,
  ShowWidgetCardDirectiveSchema,
  SuggestNextInquiriesDirectiveSchema,
]);

export type TextQuoteSelector = z.infer<typeof TextQuoteSelectorSchema>;
export type NormalizedRect = z.infer<typeof NormalizedRectSchema>;
export type SourceLocator = z.infer<typeof SourceLocatorSchema>;
export type ReaderSourceType = z.infer<typeof ReaderSourceTypeSchema>;
export type WidgetCardPayload = z.infer<typeof WidgetCardPayloadSchema>;
export type OpenSourceDirective = z.infer<typeof OpenSourceDirectiveSchema>;
export type HighlightPassageDirective = z.infer<typeof HighlightPassageDirectiveSchema>;
export type ZoomToRegionDirective = z.infer<typeof ZoomToRegionDirectiveSchema>;
export type ShowWidgetCardDirective = z.infer<typeof ShowWidgetCardDirectiveSchema>;
export type SuggestNextInquiriesDirective = z.infer<typeof SuggestNextInquiriesDirectiveSchema>;
export type ReaderDirective = z.infer<typeof ReaderDirectiveSchema>;

// ── Directive Builders for Structured LLM Tools ──────────────────────

function makeId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID().slice(0, 12)}`;
}

export function buildOpenSourceDirective(
  rawArgs: Record<string, unknown>,
  turnId: string,
): { ok: true; directive: OpenSourceDirective } | { ok: false; error: string } {
  const sourceTypeRaw = String(rawArgs.source_type ?? rawArgs.sourceType ?? '').trim().toLowerCase();
  const fileId = typeof rawArgs.file_id === 'string'
    ? rawArgs.file_id.trim()
    : typeof rawArgs.fileId === 'string'
      ? rawArgs.fileId.trim()
      : '';
  const articleUrl = typeof rawArgs.url === 'string' ? rawArgs.url.trim() : '';
  const vaultPath = typeof rawArgs.vault_path === 'string'
    ? rawArgs.vault_path.trim()
    : typeof rawArgs.vaultPath === 'string'
      ? rawArgs.vaultPath.trim()
      : '';

  let sourceType: ReaderSourceType;
  let sourceId: string;
  let url: string;
  let defaultTitle: string;

  if (sourceTypeRaw === 'pdf' || sourceTypeRaw === 'markdown' || fileId) {
    if (!fileId) {
      return { ok: false, error: 'open_source for pdf/markdown requires file_id' };
    }
    const stored = getReaderDocumentSync(fileId);
    sourceType =
      sourceTypeRaw === 'markdown' || stored?.kind === 'markdown' ? 'markdown' : 'pdf';
    sourceId = fileId;
    url = `/api/aletheia/reader/files/${encodeURIComponent(fileId)}`;
    defaultTitle = stored?.title || fileId;
  } else if (sourceTypeRaw === 'obsidian_note' || vaultPath) {
    if (!vaultPath) {
      return { ok: false, error: 'open_source for obsidian_note requires vault_path' };
    }
    sourceType = 'obsidian_note';
    sourceId = `vault:${vaultPath}`;
    url = `/api/aletheia/reader/vault?path=${encodeURIComponent(vaultPath)}`;
    defaultTitle = path.basename(vaultPath, '.md');
  } else if (sourceTypeRaw === 'web_article' || articleUrl) {
    if (!articleUrl) {
      return { ok: false, error: 'open_source for web_article requires url' };
    }
    sourceType = 'web_article';
    sourceId = `web:${crypto.createHash('sha256').update(articleUrl).digest('hex').slice(0, 12)}`;
    url = `/api/aletheia/reader/article?url=${encodeURIComponent(articleUrl)}`;
    defaultTitle = articleUrl;
  } else {
    return {
      ok: false,
      error: 'open_source requires one of file_id, url, or vault_path',
    };
  }

  const page = typeof rawArgs.page === 'number' && Number.isFinite(rawArgs.page)
    ? Math.max(1, Math.floor(rawArgs.page))
    : undefined;
  const quoteText = typeof rawArgs.quote === 'string' ? rawArgs.quote.trim() : '';
  const initialLocator: SourceLocator | undefined =
    page || quoteText
      ? {
          ...(page ? { page } : {}),
          ...(quoteText ? { quote: { type: 'TextQuoteSelector', exact: quoteText } } : {}),
        }
      : undefined;

  const parsed = OpenSourceDirectiveSchema.safeParse({
    type: 'reader.open_source',
    directiveId: makeId('dir'),
    turnId,
    sourceId,
    sourceType,
    title: typeof rawArgs.title === 'string' && rawArgs.title.trim() ? rawArgs.title.trim() : defaultTitle,
    author: typeof rawArgs.author === 'string' && rawArgs.author.trim() ? rawArgs.author.trim() : undefined,
    url,
    vaultPath: vaultPath || undefined,
    initialLocator,
    darkPaperFilter: rawArgs.dark_paper_filter === false ? false : true,
    createdAt: Date.now(),
  });

  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') };
  }
  return { ok: true, directive: parsed.data };
}

export function buildHighlightPassageDirective(
  rawArgs: Record<string, unknown>,
  turnId: string,
): { ok: true; directive: HighlightPassageDirective } | { ok: false; error: string } {
  const quoteExact = typeof rawArgs.quote === 'string' ? rawArgs.quote.trim() : '';
  const prefix = typeof rawArgs.prefix === 'string' ? rawArgs.prefix.trim() : undefined;
  const suffix = typeof rawArgs.suffix === 'string' ? rawArgs.suffix.trim() : undefined;
  const page = typeof rawArgs.page === 'number' && Number.isFinite(rawArgs.page)
    ? Math.max(1, Math.floor(rawArgs.page))
    : undefined;
  const section = typeof rawArgs.section === 'string' && rawArgs.section.trim()
    ? rawArgs.section.trim()
    : undefined;

  if (!quoteExact && !page && !section) {
    return { ok: false, error: 'highlight_passage requires at least quote, page, or section' };
  }

  const parsed = HighlightPassageDirectiveSchema.safeParse({
    type: 'reader.highlight_passage',
    directiveId: makeId('dir'),
    turnId,
    sourceId: typeof rawArgs.source_id === 'string' ? rawArgs.source_id.trim() : undefined,
    highlightId: makeId('hl'),
    locator: {
      ...(page ? { page } : {}),
      ...(section ? { section } : {}),
      ...(quoteExact
        ? {
            quote: {
              type: 'TextQuoteSelector',
              exact: quoteExact,
              ...(prefix ? { prefix } : {}),
              ...(suffix ? { suffix } : {}),
            },
          }
        : {}),
    },
    style:
      rawArgs.style === 'citation_pin' || rawArgs.style === 'contrast_claim'
        ? rawArgs.style
        : 'active_speech',
    scrollBehavior:
      rawArgs.scroll_behavior === 'instant' || rawArgs.scroll_behavior === 'none'
        ? rawArgs.scroll_behavior
        : 'smooth',
    pulse: rawArgs.pulse === false ? false : true,
    clearPreviousActive: rawArgs.clear_previous === false ? false : true,
    label: typeof rawArgs.label === 'string' && rawArgs.label.trim() ? rawArgs.label.trim() : undefined,
    createdAt: Date.now(),
  });

  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') };
  }
  return { ok: true, directive: parsed.data };
}

export function buildZoomToRegionDirective(
  rawArgs: Record<string, unknown>,
  turnId: string,
): { ok: true; directive: ZoomToRegionDirective } | { ok: false; error: string } {
  const page = typeof rawArgs.page === 'number' && Number.isFinite(rawArgs.page)
    ? Math.max(1, Math.floor(rawArgs.page))
    : undefined;
  const scale = typeof rawArgs.scale === 'number' && Number.isFinite(rawArgs.scale)
    ? rawArgs.scale
    : undefined;
  const region =
    rawArgs.region && typeof rawArgs.region === 'object'
      ? (rawArgs.region as Record<string, unknown>)
      : undefined;

  const parsed = ZoomToRegionDirectiveSchema.safeParse({
    type: 'reader.zoom_to_region',
    directiveId: makeId('dir'),
    turnId,
    sourceId: typeof rawArgs.source_id === 'string' ? rawArgs.source_id.trim() : undefined,
    page,
    region,
    anchorQuote:
      typeof rawArgs.anchor_quote === 'string' && rawArgs.anchor_quote.trim()
        ? rawArgs.anchor_quote.trim()
        : typeof rawArgs.quote === 'string' && rawArgs.quote.trim()
          ? rawArgs.quote.trim()
          : undefined,
    scale,
    reset: rawArgs.reset === true,
    createdAt: Date.now(),
  });

  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') };
  }
  return { ok: true, directive: parsed.data };
}

export function buildShowWidgetCardDirective(
  rawArgs: Record<string, unknown>,
  turnId: string,
): { ok: true; directive: ShowWidgetCardDirective } | { ok: false; error: string } {
  const rawPayload =
    rawArgs.payload && typeof rawArgs.payload === 'object'
      ? { ...(rawArgs.payload as Record<string, unknown>) }
      : { ...rawArgs };

  if (!rawPayload.cardType && typeof rawPayload.card_type === 'string') {
    rawPayload.cardType = rawPayload.card_type;
  }
  if (!rawPayload.originalScript && typeof rawPayload.original_script === 'string') {
    rawPayload.originalScript = rawPayload.original_script;
  }
  if (!rawPayload.vaultLinks && Array.isArray(rawPayload.vault_links)) {
    rawPayload.vaultLinks = rawPayload.vault_links;
  }
  if (!rawPayload.coreThesis && typeof rawPayload.core_thesis === 'string') {
    rawPayload.coreThesis = rawPayload.core_thesis;
  }
  if (!rawPayload.keyWorks && Array.isArray(rawPayload.key_works)) {
    rawPayload.keyWorks = rawPayload.key_works;
  }
  if (!rawPayload.sourceId && typeof rawPayload.source_id === 'string') {
    rawPayload.sourceId = rawPayload.source_id;
  }
  if (Array.isArray(rawPayload.positions)) {
    rawPayload.positions = rawPayload.positions.map((pos: unknown) => {
      if (!pos || typeof pos !== 'object') return pos;
      const p = pos as Record<string, unknown>;
      return {
        thinker: p.thinker,
        claim: p.claim,
        keyPremise: p.keyPremise ?? p.key_premise,
      };
    });
  }

  const parsed = ShowWidgetCardDirectiveSchema.safeParse({
    type: 'reader.show_widget_card',
    directiveId: makeId('dir'),
    turnId,
    cardId:
      typeof rawArgs.card_id === 'string' && rawArgs.card_id.trim()
        ? rawArgs.card_id.trim()
        : makeId('card'),
    priority: rawArgs.priority === 'prefetched_ready' ? 'prefetched_ready' : 'immediate',
    pinned: rawArgs.pinned === true,
    payload: rawPayload,
    createdAt: Date.now(),
  });

  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') };
  }
  return { ok: true, directive: parsed.data };
}

export function buildSuggestNextInquiriesDirective(
  rawArgs: Record<string, unknown>,
  turnId: string,
): { ok: true; directive: SuggestNextInquiriesDirective } | { ok: false; error: string } {
  const rawList = Array.isArray(rawArgs.inquiries) ? rawArgs.inquiries : [];
  const normalized = rawList.map((item: unknown, idx: number) => {
    if (typeof item === 'string') {
      const clean = item.trim();
      return {
        id: makeId(`inq${idx}`),
        label: clean.slice(0, 72),
        intent: 'define_term' as const,
        prompt: clean,
      };
    }
    if (!item || typeof item !== 'object') return item;
    const obj = item as Record<string, unknown>;
    return {
      id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : makeId(`inq${idx}`),
      label: typeof obj.label === 'string' ? obj.label.trim().slice(0, 72) : '',
      intent: obj.intent ?? 'define_term',
      prompt:
        typeof obj.prompt === 'string' && obj.prompt.trim()
          ? obj.prompt.trim()
          : typeof obj.label === 'string'
            ? obj.label.trim()
            : '',
      prefetchedCardId:
        typeof obj.prefetched_card_id === 'string'
          ? obj.prefetched_card_id
          : typeof obj.prefetchedCardId === 'string'
            ? obj.prefetchedCardId
            : undefined,
    };
  });

  const parsed = SuggestNextInquiriesDirectiveSchema.safeParse({
    type: 'reader.suggest_next_inquiries',
    directiveId: makeId('dir'),
    turnId,
    sourceId: typeof rawArgs.source_id === 'string' ? rawArgs.source_id.trim() : undefined,
    inquiries: normalized,
    createdAt: Date.now(),
  });

  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') };
  }
  return { ok: true, directive: parsed.data };
}

// ── Document Store (/srv/aletheia/data/reader-docs) ──────────────────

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

function sanitizeReaderFilename(name: string): string {
  const base = path.basename(name || 'document.pdf').replace(/[^a-zA-Z0-9._-]/g, '_');
  return base.slice(0, 120) || 'document.pdf';
}

export async function saveReaderDocument(params: {
  originalName: string;
  mimeType?: string;
  buffer: Buffer;
  title?: string;
  docsDir?: string;
}): Promise<ReaderStoredFile> {
  const docsDir = params.docsDir || getReaderDocsDir();
  const safeName = sanitizeReaderFilename(params.originalName);
  const ext = path.extname(safeName).toLowerCase();

  if (!ALLOWED_READER_EXTENSIONS.has(ext)) {
    throw new Error(`Unsupported reader file type "${ext || 'unknown'}". Allowed: .pdf, .md, .markdown, .txt`);
  }
  if (!params.buffer || params.buffer.length === 0) {
    throw new Error('Uploaded file is empty');
  }
  if (params.buffer.length > MAX_READER_UPLOAD_BYTES) {
    throw new Error(`File exceeds ${Math.round(MAX_READER_UPLOAD_BYTES / (1024 * 1024))} MB limit`);
  }

  await fsp.mkdir(docsDir, { recursive: true });

  const id = `doc-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
  const kind: 'pdf' | 'markdown' = ext === '.pdf' ? 'pdf' : 'markdown';
  const mimeType =
    kind === 'pdf'
      ? 'application/pdf'
      : ext === '.txt'
        ? 'text/plain; charset=utf-8'
        : 'text/markdown; charset=utf-8';
  const storedFileName = `${id}${ext}`;
  const title =
    params.title?.trim() ||
    path.basename(safeName, ext).replace(/[_-]+/g, ' ').trim() ||
    safeName;

  const meta: ReaderStoredFile = {
    id,
    title,
    originalName: safeName,
    storedFileName,
    kind,
    mimeType,
    sizeBytes: params.buffer.length,
    uploadedAt: Date.now(),
    url: `/api/aletheia/reader/files/${encodeURIComponent(id)}`,
  };

  await fsp.writeFile(path.join(docsDir, storedFileName), params.buffer);
  await fsp.writeFile(path.join(docsDir, `${id}.meta.json`), JSON.stringify(meta, null, 2), 'utf-8');
  return meta;
}

export async function listReaderDocuments(docsDir?: string): Promise<ReaderStoredFile[]> {
  const dir = docsDir || getReaderDocsDir();
  try {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    const metas: ReaderStoredFile[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.meta.json')) continue;
      try {
        const raw = await fsp.readFile(path.join(dir, entry.name), 'utf-8');
        const parsed = JSON.parse(raw) as ReaderStoredFile;
        if (parsed && typeof parsed.id === 'string' && SAFE_DOC_ID_RE.test(parsed.id)) {
          metas.push(parsed);
        }
      } catch {
        // skip corrupted meta files
      }
    }
    return metas.sort((a, b) => (b.uploadedAt || 0) - (a.uploadedAt || 0));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    throw err;
  }
}

export async function listReaderSources(options: {
  query?: string; oldestFirst?: boolean; limit: number;
}, docsDir?: string) {
  const terms = readerSearchTerms(options.query);
  const matches = (await listReaderDocuments(docsDir)).filter((file) => (
    terms.every((term) => `${file.title} ${file.originalName}`.toLowerCase().includes(term))
  ));
  if (options.oldestFirst) matches.reverse();
  return {
    total: matches.length,
    sources: matches.slice(0, options.limit).map((file) => ({
      source_type: file.kind,
      file_id: file.id,
      title: file.title,
      original_name: file.originalName,
      uploaded_at: file.uploadedAt,
    })),
  };
}

function readerSearchTerms(query = '') {
  return query.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

export function getReaderDocumentSync(
  id: string,
  docsDir?: string,
): (ReaderStoredFile & { filePath: string }) | null {
  if (!SAFE_DOC_ID_RE.test(id)) return null;
  const dir = path.resolve(docsDir || getReaderDocsDir());
  const metaPath = path.join(dir, `${id}.meta.json`);
  try {
    if (!fs.existsSync(metaPath)) return null;
    const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as ReaderStoredFile;
    if (!parsed?.storedFileName) return null;
    const filePath = path.resolve(dir, path.basename(parsed.storedFileName));
    if (!filePath.startsWith(dir + path.sep) || !fs.existsSync(filePath)) return null;
    return { ...parsed, filePath };
  } catch {
    return null;
  }
}

export async function getReaderDocument(
  id: string,
  docsDir?: string,
): Promise<(ReaderStoredFile & { filePath: string }) | null> {
  if (!SAFE_DOC_ID_RE.test(id)) return null;
  const dir = path.resolve(docsDir || getReaderDocsDir());
  const metaPath = path.join(dir, `${id}.meta.json`);
  try {
    const raw = await fsp.readFile(metaPath, 'utf-8');
    const parsed = JSON.parse(raw) as ReaderStoredFile;
    if (!parsed?.storedFileName) return null;
    const filePath = path.resolve(dir, path.basename(parsed.storedFileName));
    if (!filePath.startsWith(dir + path.sep)) return null;
    await fsp.access(filePath, fs.constants.R_OK);
    return { ...parsed, filePath };
  } catch {
    return null;
  }
}

// ── SSRF Guard & Readability Article Extractor ───────────────────────

export function isPrivateOrReservedIp(ipRaw: string): boolean {
  const ip = ipRaw.trim().toLowerCase();
  if (!ip) return true;

  if (ip.startsWith('::ffff:')) {
    const mapped = ip.slice('::ffff:'.length);
    if (net.isIPv4(mapped)) {
      return isPrivateOrReservedIp(mapped);
    }
  }

  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map((n) => Number(n));
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0) return true;
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true;
    return false;
  }

  if (net.isIPv6(ip)) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('fe80:') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) {
      return true;
    }
    if (ip.startsWith('fc') || ip.startsWith('fd')) {
      return true;
    }
    if (ip.startsWith('ff')) {
      return true;
    }
    return false;
  }

  return true;
}

export interface UrlValidationResult {
  ok: true;
  url: URL;
}

export interface UrlValidationError {
  ok: false;
  reason: string;
}

export async function validateReaderUrl(
  rawUrl: string,
  opts?: {
    skipDnsLookup?: boolean;
    dnsLookup?: (hostname: string) => Promise<Array<{ address: string }>>;
  },
): Promise<UrlValidationResult | UrlValidationError> {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    return { ok: false, reason: 'URL is required' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: 'Invalid URL syntax' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: `Blocked protocol "${parsed.protocol}" (only http/https allowed)` };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'Embedded URL credentials are not allowed' };
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) {
    return { ok: false, reason: 'URL hostname is empty' };
  }

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.lan') ||
    host.endsWith('.ts.net')
  ) {
    return { ok: false, reason: `Blocked local/internal host "${host}"` };
  }

  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      return { ok: false, reason: `Blocked private or reserved IP "${host}"` };
    }
    return { ok: true, url: parsed };
  }

  if (!opts?.skipDnsLookup) {
    try {
      const lookupFn =
        opts?.dnsLookup ??
        ((h: string) => dns.lookup(h, { all: true }));
      const records = await lookupFn(host);
      if (!records || records.length === 0) {
        return { ok: false, reason: `Hostname "${host}" did not resolve` };
      }
      for (const rec of records) {
        if (isPrivateOrReservedIp(rec.address)) {
          return {
            ok: false,
            reason: `Blocked SSRF target: "${host}" resolved to private IP ${rec.address}`,
          };
        }
      }
    } catch (err) {
      return { ok: false, reason: `DNS resolution failed for "${host}": ${(err as Error).message}` };
    }
  }

  return { ok: true, url: parsed };
}

export interface ExtractedReaderArticle {
  url: string;
  title: string;
  byline: string | null;
  siteName: string | null;
  excerpt: string | null;
  contentHtml: string;
  textContent: string;
  length: number;
}

const FORBIDDEN_HTML_TAGS = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'form', 'input',
  'button', 'textarea', 'select', 'svg', 'math', 'meta', 'link', 'base', 'noscript',
]);

export function sanitizeExtractedHtml(rawHtml: string): string {
  const { document: doc } = parseHTML(`<div id="__aletheia_root__">${rawHtml}</div>`);
  const root = doc.getElementById('__aletheia_root__');
  if (!root) return '';

  type WalkNode = {
    tagName?: string;
    attributes?: Array<{ name: string; value: string }>;
    removeAttribute?: (name: string) => void;
    remove?: () => void;
  };

  for (const tag of FORBIDDEN_HTML_TAGS) {
    for (const bad of Array.from(root.querySelectorAll(tag)) as unknown as WalkNode[]) {
      bad.remove?.();
    }
  }

  for (const el of Array.from(root.querySelectorAll('*')) as unknown as WalkNode[]) {
    const attrs = el.attributes ? Array.from(el.attributes) : [];
    for (const attr of attrs) {
      const name = attr.name.toLowerCase();
      const val = (attr.value || '').trim();
      if (name.startsWith('on') || name === 'style' || name === 'srcdoc') {
        el.removeAttribute?.(attr.name);
        continue;
      }
      if (
        (name === 'href' || name === 'src' || name === 'xlink:href' || name === 'action') &&
        /^(javascript:|vbscript:|data:text\/html)/i.test(val.replace(/[\s\u0000-\u001f]+/g, ''))
      ) {
        el.removeAttribute?.(attr.name);
      }
    }
  }

  return root.innerHTML;
}

export function extractReadableArticle(html: string, url: string): ExtractedReaderArticle {
  const { window, document } = parseHTML(html);

  type AttrElement = { getAttribute(name: string): string | null; setAttribute(name: string, val: string): void };
  try {
    const baseUrl = new URL(url);
    for (const el of Array.from(document.querySelectorAll('a[href]')) as unknown as AttrElement[]) {
      const href = el.getAttribute('href');
      if (href && !href.startsWith('#') && !/^(mailto:|tel:|javascript:)/i.test(href)) {
        try {
          el.setAttribute('href', new URL(href, baseUrl).toString());
        } catch {
          // ignore malformed href
        }
      }
    }
    for (const img of Array.from(document.querySelectorAll('img[src]')) as unknown as AttrElement[]) {
      const src = img.getAttribute('src');
      if (src && !src.startsWith('data:')) {
        try {
          img.setAttribute('src', new URL(src, baseUrl).toString());
        } catch {
          // ignore malformed src
        }
      }
    }
  } catch {
    // ignore URL base resolution failure
  }

  const reader = new Readability(document as unknown as ConstructorParameters<typeof Readability>[0]);
  const parsed = reader.parse();

  const rawHtml = parsed?.content || document.body?.innerHTML || '';
  const contentHtml = sanitizeExtractedHtml(rawHtml);

  const textContent = (parsed?.textContent || document.body?.textContent || '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const title =
    (parsed?.title || document.title || '').trim() ||
    (() => {
      try {
        return new URL(url).hostname;
      } catch {
        return 'Untitled Article';
      }
    })();

  return {
    url,
    title,
    byline: parsed?.byline?.trim() || null,
    siteName: parsed?.siteName?.trim() || null,
    excerpt: parsed?.excerpt?.trim() || textContent.slice(0, 240) || null,
    contentHtml,
    textContent,
    length: textContent.length,
  };
}

export async function fetchReadableArticle(
  rawUrl: string,
  opts?: {
    fetchImpl?: typeof fetch;
    skipDnsLookup?: boolean;
    dnsLookup?: (hostname: string) => Promise<Array<{ address: string }>>;
  },
): Promise<ExtractedReaderArticle> {
  const fetchFn = opts?.fetchImpl ?? fetch;
  let currentUrl = rawUrl;

  for (let hop = 0; hop <= MAX_ARTICLE_REDIRECTS; hop++) {
    const check = await validateReaderUrl(currentUrl, {
      skipDnsLookup: opts?.skipDnsLookup,
      dnsLookup: opts?.dnsLookup,
    });
    if (!check.ok) {
      throw new Error(check.reason);
    }

    const res = await fetchFn(check.url.toString(), {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; AletheiaReader/1.0; +https://aletheia.local)',
        Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
      },
      signal: AbortSignal.timeout(ARTICLE_FETCH_TIMEOUT_MS),
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) {
        throw new Error(`Redirect (${res.status}) missing Location header`);
      }
      currentUrl = new URL(location, check.url).toString();
      continue;
    }

    if (!res.ok) {
      throw new Error(`Failed to fetch article (HTTP ${res.status})`);
    }

    const contentLengthHeader = res.headers.get('content-length');
    if (contentLengthHeader && Number(contentLengthHeader) > MAX_ARTICLE_HTML_BYTES) {
      throw new Error('Article HTML exceeds 5 MB limit');
    }

    const html = await res.text();
    if (Buffer.byteLength(html, 'utf-8') > MAX_ARTICLE_HTML_BYTES) {
      throw new Error('Article HTML exceeds 5 MB limit');
    }

    return extractReadableArticle(html, check.url.toString());
  }

  throw new Error(`Too many redirects (>${MAX_ARTICLE_REDIRECTS})`);
}

// ── Read-Only Path-Jailed Vault Reader (ALETHEIORAMA) ────────────────

export interface ReaderVaultNote {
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

export async function resolveReaderVaultPath(
  relPath: string,
  vaultRootOverride?: string,
): Promise<{ absPath: string; relPosix: string }> {
  const cleaned = String(relPath || '').trim().replace(/\\/g, '/');
  if (!cleaned) {
    throw new Error('Vault note path is required');
  }
  if (cleaned.includes('\0')) {
    throw new Error('Invalid vault path: null byte rejected');
  }
  if (cleaned.startsWith('/') || /^[a-zA-Z]:/.test(cleaned)) {
    throw new Error('Absolute vault paths are forbidden');
  }
  const segments = cleaned.split('/');
  if (segments.some((seg) => seg.startsWith('.'))) {
    throw new Error('Path traversal is forbidden');
  }

  const normalizedRel = /\.md$/i.test(cleaned) ? cleaned : `${cleaned}.md`;
  const vaultRoot = path.resolve(vaultRootOverride || getReaderVaultDir());
  const rootReal = await fsp.realpath(vaultRoot);
  const candidate = path.resolve(rootReal, normalizedRel);

  if (candidate !== rootReal && !candidate.startsWith(rootReal + path.sep)) {
    throw new Error('Path escapes vault root');
  }

  let targetReal: string;
  try {
    targetReal = await fsp.realpath(candidate);
  } catch {
    throw new Error(`Vault note not found: ${normalizedRel}`);
  }

  if (!targetReal.startsWith(rootReal + path.sep)) {
    throw new Error('Symlink escape outside vault root is forbidden');
  }

  const stat = await fsp.stat(targetReal);
  if (!stat.isFile()) {
    throw new Error('Target vault path is not a file');
  }
  if (path.extname(targetReal).toLowerCase() !== '.md') {
    throw new Error('Only Markdown (.md) vault notes can be read');
  }

  const relPosix = path.relative(rootReal, targetReal).split(path.sep).join('/');
  return { absPath: targetReal, relPosix };
}

/** Return only Markdown notes that can actually be opened by the Reader. */
export async function searchReaderVault(query: string, limit: number, vaultDir = getReaderVaultDir()) {
  const terms = readerSearchTerms(query);
  if (!terms.length) return [];
  const matches: Array<{ source_type: 'obsidian_note'; title: string; vault_path: string; excerpt?: string }> = [];
  const seen = new Set<string>();
  const add = async (relative: string, title: string, excerpt?: string) => {
    try {
      const { relPosix } = await resolveReaderVaultPath(relative, vaultDir);
      if (seen.has(relPosix)) return;
      seen.add(relPosix);
      matches.push({ source_type: 'obsidian_note', title, vault_path: relPosix, ...(excerpt ? { excerpt } : {}) });
    } catch { /* an index hit may be stale or outside the Reader vault */ }
  };

  const filenameHits: Array<{ relative: string; title: string }> = [];
  async function walk(relative = '') {
    const entries = await fsp.readdir(path.join(vaultDir, relative), { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const next = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(next);
      else if (entry.isFile() && /\.md$/i.test(entry.name)) {
        const title = entry.name.slice(0, -3);
        const haystack = next.slice(0, -3).normalize('NFKC').toLowerCase();
        if (terms.every((term) => haystack.includes(term))) filenameHits.push({ relative: next, title });
      }
    }
  }
  await walk();
  filenameHits.sort((a, b) => {
    const score = (title: string) => terms.every((term) => title.toLowerCase().includes(term)) ? 0 : 1;
    return score(a.title) - score(b.title) || a.relative.localeCompare(b.relative);
  });
  for (const { relative, title } of filenameHits) {
    await add(relative, title);
    if (matches.length >= limit) return matches;
  }

  // Keep the index scoped to the production vault; fixtures and alternate vaults
  // can still use the same path-safe title lookup without relying on QMD.
  if (vaultDir === ALETHEIA_VAULT_DIR) {
    for (const hit of await searchVaultWithQmd(query, limit)) {
      const relative = hit.file.replace(/^qmd:\/\/aletheiorama\//, '');
      await add(relative, hit.title, hit.snippet);
      if (matches.length >= limit) break;
    }
  }
  return matches;
}

function extractMarkdownHeadings(content: string): Array<{ level: number; text: string }> {
  const headings: Array<{ level: number; text: string }> = [];
  for (const line of content.split(/\r?\n/)) {
    const m = /^(#{1,6})\s+(.+)$/.exec(line.trim());
    if (m) {
      headings.push({ level: m[1].length, text: m[2].trim() });
    }
  }
  return headings;
}

export async function readReaderVaultNote(
  relPath: string,
  vaultRootOverride?: string,
): Promise<ReaderVaultNote> {
  const { absPath, relPosix } = await resolveReaderVaultPath(relPath, vaultRootOverride);
  const [content, st] = await Promise.all([
    fsp.readFile(absPath, 'utf-8'),
    fsp.stat(absPath),
  ]);
  const folder = relPosix.includes('/') ? relPosix.slice(0, relPosix.lastIndexOf('/')) : '';
  const headings = extractMarkdownHeadings(content);
  const title = headings.find((h) => h.level === 1)?.text || path.basename(relPosix, '.md');
  const textContent = content
    .replace(/^---[\s\S]*?---\n?/, '')
    .replace(/[#*_`>~]/g, '')
    .trim();

  return {
    title,
    path: relPosix,
    folder,
    content,
    textContent,
    headings,
    size: st.size,
    updatedAt: Math.round(st.mtimeMs),
    readOnly: true,
  };
}

export interface BoundedVaultNoteOptions {
  vaultPath: string;
  section?: string;
  offset?: number;
  maxChars?: number;
  readRoots?: ReadonlyArray<string>;
  blockDoNotProject?: boolean;
  vaultRootOverride?: string;
}

export interface BoundedVaultNoteResult {
  title: string;
  vault_path: string;
  folder: string;
  headings: Array<{ level: number; text: string }>;
  section_requested?: string;
  section_matched?: boolean;
  matched_heading?: string;
  offset: number;
  returned_chars: number;
  total_chars: number;
  note_total_chars: number;
  has_more: boolean;
  truncated: boolean;
  truncation_warning?: string;
  next_offset: number | null;
  excerpt: string;
  read_only: true;
}

function matchesVaultReadRoots(relPosix: string, readRoots?: ReadonlyArray<string>): boolean {
  if (readRoots === undefined) return true;
  if (readRoots.length === 0) return false;
  const norm = relPosix.replace(/\\/g, "/").replace(/^\/+/, "");
  return readRoots.some((root) => {
    const cleanRoot = root.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (!cleanRoot || cleanRoot === "*") return true;
    return norm === cleanRoot || norm.startsWith(`${cleanRoot}/`);
  });
}

function hasDoNotProjectFrontmatter(content: string): boolean {
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  const head = fmMatch ? fmMatch[1] : content.slice(0, 1200);
  return /^doNotProject:\s*true\b/im.test(head) || /^do_not_project:\s*true\b/im.test(head);
}

function stripYamlFrontmatter(content: string): string {
  return content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").trimStart();
}

function extractMarkdownSection(
  body: string,
  sectionQuery: string,
): { matched: true; heading: string; text: string } | { matched: false } {
  const queryNorm = sectionQuery.trim().toLowerCase();
  if (!queryNorm) return { matched: false };

  const lines = body.split(/\r?\n/);
  const headingLines: Array<{ lineIdx: number; level: number; text: string }> = [];
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^(#{1,6})\s+(.+)$/.exec(lines[i].trim());
    if (m) {
      headingLines.push({ lineIdx: i, level: m[1].length, text: m[2].trim() });
    }
  }

  const target =
    headingLines.find((h) => h.text.toLowerCase() === queryNorm) ??
    headingLines.find((h) => h.text.toLowerCase().includes(queryNorm));
  if (!target) return { matched: false };

  let endLine = lines.length;
  for (const h of headingLines) {
    if (h.lineIdx > target.lineIdx && h.level <= target.level) {
      endLine = h.lineIdx;
      break;
    }
  }

  return {
    matched: true,
    heading: target.text,
    text: lines.slice(target.lineIdx, endLine).join("\n").trim(),
  };
}

export async function readBoundedVaultNote(
  options: BoundedVaultNoteOptions,
): Promise<BoundedVaultNoteResult> {
  const { absPath, relPosix } = await resolveReaderVaultPath(options.vaultPath, options.vaultRootOverride);

  if (!matchesVaultReadRoots(relPosix, options.readRoots)) {
    throw new Error(`Vault note outside allowed project readRoots: ${relPosix}`);
  }

  const rawContent = await fsp.readFile(absPath, "utf-8");
  if (options.blockDoNotProject && hasDoNotProjectFrontmatter(rawContent)) {
    throw new Error(`Vault note is marked doNotProject and cannot be read in this mode: ${relPosix}`);
  }

  const body = stripYamlFrontmatter(rawContent);
  const headings = extractMarkdownHeadings(body).slice(0, 80);
  const title = headings.find((h) => h.level === 1)?.text || path.basename(relPosix, ".md");
  const folder = relPosix.includes("/") ? relPosix.slice(0, relPosix.lastIndexOf("/")) : "";

  const maxChars = Math.min(10_000, Math.max(200, Math.floor(Number(options.maxChars) || 10_000)));
  const requestedOffset = Math.max(0, Math.floor(Number(options.offset) || 0));
  const sectionQuery = typeof options.section === "string" ? options.section.trim() : "";

  let sourceText = body;
  let sectionMatched: boolean | undefined;
  let matchedHeading: string | undefined;

  if (sectionQuery) {
    const found = extractMarkdownSection(body, sectionQuery);
    if (found.matched) {
      sourceText = found.text;
      sectionMatched = true;
      matchedHeading = found.heading;
    } else {
      sectionMatched = false;
      sourceText = "";
    }
  }

  const totalChars = sourceText.length;
  const clampedOffset = Math.min(requestedOffset, totalChars);
  const excerpt = sourceText.slice(clampedOffset, clampedOffset + maxChars);
  const returnedChars = excerpt.length;
  const hasMore = clampedOffset + returnedChars < totalChars;
  const nextOffset = hasMore ? clampedOffset + returnedChars : null;
  const truncationWarning = hasMore
    ? `Returned ${returnedChars} of ${totalChars} chars. Call read_vault_note with offset=${nextOffset} before quoting as complete.`
    : undefined;
  const guardedExcerpt = hasMore
    ? `${excerpt}\n\n[TRUNCATED: ${truncationWarning}]`
    : excerpt;

  return {
    title,
    vault_path: relPosix,
    folder,
    headings,
    ...(sectionQuery ? { section_requested: sectionQuery, section_matched: sectionMatched } : {}),
    ...(matchedHeading ? { matched_heading: matchedHeading } : {}),
    offset: clampedOffset,
    returned_chars: returnedChars,
    total_chars: totalChars,
    note_total_chars: body.length,
    has_more: hasMore,
    truncated: hasMore,
    ...(truncationWarning ? { truncation_warning: truncationWarning } : {}),
    next_offset: nextOffset,
    excerpt: guardedExcerpt,
    read_only: true,
  };
}
