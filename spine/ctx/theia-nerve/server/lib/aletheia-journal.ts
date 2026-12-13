/**
 * Shared Aletheia Voice Journal / Diary Store + Strictly Additive Obsidian Writer.
 *
 * - Index: /srv/aletheia/data/journal-index.json
 * - Canonical Markdown notes: /srv/aletheia/vault/ALETHEIORAMA/Journal/YYYY-MM-DD.md
 * - Strictly additive: ONLY creates Journal/ if absent and creates or appends to Journal/YYYY-MM-DD.md.
 *   Never modifies, renames, or deletes any existing vault notes outside Journal/YYYY-MM-DD.md.
 * - All dates/times formatted in Pacific/Auckland (NZDT/NZST).
 * - Raw dictated speech structured via deepseek/deepseek-v4.1-flash-1017 over OpenRouter (zero Grok/Claude).
 * @module
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  assertModelAllowed,
  getOpenRouterApiKey,
  getOpenRouterBaseUrl,
} from './openrouter-pricing.js';
import { ALETHEIA_VAULT_DIR } from './vault-memory.js';

export const JOURNAL_TIMEZONE = 'Pacific/Auckland';
export const JOURNAL_STRUCTURING_MODEL = 'deepseek/deepseek-v4.1-flash-1017';

export const DEFAULT_JOURNAL_INDEX_PATH =
  process.env.ALETHEIA_JOURNAL_INDEX_PATH?.trim() || '/srv/aletheia/data/journal-index.json';

export interface JournalEntry {
  id: string;
  dateKey: string; // YYYY-MM-DD in Pacific/Auckland
  timeLabel: string; // e.g. "9:35 PM NZDT"
  title: string;
  content: string;
  tags: string[];
  mood?: string;
  actionItems: string[];
  rawText?: string;
  structuredByModel?: string;
  vaultRelativePath: string; // e.g. "Journal/2026-12-05.md"
  vaultAbsolutePath: string;
  createdAt: string;
}

interface JournalIndexFile {
  version: 1;
  updatedAt: string;
  entries: JournalEntry[];
}

export interface StructuredJournalDraft {
  title: string;
  content: string;
  tags: string[];
  mood?: string;
  actionItems: string[];
  modelUsed: string;
}

export function formatAucklandDateParts(date: Date = new Date()): {
  dateKey: string;
  timeLabel: string;
  fullDateHeading: string;
} {
  const ymdParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: JOURNAL_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);

  const year = ymdParts.find((p) => p.type === 'year')?.value ?? '2026';
  const month = ymdParts.find((p) => p.type === 'month')?.value ?? '01';
  const day = ymdParts.find((p) => p.type === 'day')?.value ?? '01';
  const dateKey = `${year}-${month}-${day}`;

  const timeParts = new Intl.DateTimeFormat('en-NZ', {
    timeZone: JOURNAL_TIMEZONE,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZoneName: 'short',
  }).formatToParts(date);

  const hour = timeParts.find((p) => p.type === 'hour')?.value ?? '12';
  const minute = timeParts.find((p) => p.type === 'minute')?.value ?? '00';
  const dayPeriod = (timeParts.find((p) => p.type === 'dayPeriod')?.value ?? 'AM').toUpperCase();
  const tzRaw = timeParts.find((p) => p.type === 'timeZoneName')?.value ?? 'NZDT';
  const tzLabel = /GMT\+13/i.test(tzRaw)
    ? 'NZDT'
    : /GMT\+12/i.test(tzRaw)
      ? 'NZST'
      : tzRaw.toUpperCase();

  const timeLabel = `${hour}:${minute} ${dayPeriod} ${tzLabel}`;

  const fullDateHeading = new Intl.DateTimeFormat('en-NZ', {
    timeZone: JOURNAL_TIMEZONE,
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(date);

  return { dateKey, timeLabel, fullDateHeading };
}

function sanitizeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const cleaned = item
      .trim()
      .replace(/^#+/, '')
      .toLowerCase()
      .replace(/[^a-z0-9/_-]+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
    }
    if (out.length >= 10) break;
  }
  return out;
}

function sanitizeActionItems(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const cleaned = item.replace(/^[-*]\s*(?:\[[ xX]\]\s*)?/, '').trim();
    if (cleaned) out.push(cleaned.slice(0, 300));
    if (out.length >= 15) break;
  }
  return out;
}

function deterministicFallbackStructure(rawText: string): StructuredJournalDraft {
  const cleaned = rawText.replace(/\s+/g, ' ').trim();
  const firstSentence = cleaned.split(/(?<=[.!?])\s+/)[0] || cleaned;
  const words = firstSentence.split(/\s+/).filter(Boolean).slice(0, 8);
  const title = words.join(' ').replace(/[.!?,;:]+$/, '') || 'Journal Reflection';
  return {
    title: title.slice(0, 90),
    content: rawText.trim(),
    tags: ['journal'],
    actionItems: [],
    modelUsed: 'deterministic-fallback',
  };
}

export async function structureJournalRawText(
  rawText: string,
  opts?: { fetchImpl?: typeof fetch; apiKey?: string },
): Promise<StructuredJournalDraft> {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error('rawText is required for journal structuring');
  }

  assertModelAllowed(JOURNAL_STRUCTURING_MODEL);
  const apiKey = opts?.apiKey ?? getOpenRouterApiKey();
  if (!apiKey) {
    return deterministicFallbackStructure(trimmed);
  }

  const baseUrl = getOpenRouterBaseUrl().replace(/\/+$/, '');
  const fetchFn = opts?.fetchImpl ?? fetch;

  const systemPrompt = [
    'You are an expert personal journal editor for Aletheia.',
    'Transform raw spoken/dictated journal thoughts into a clean, faithful diary entry WITHOUT losing the speaker\'s authentic voice, tone, or details.',
    'Organize rambling speech into clear short paragraphs or concise bullet points where helpful.',
    'Do NOT invent facts, do NOT preach, do NOT add sycophantic commentary.',
    'Return ONLY valid JSON with exact keys:',
    '{',
    '  "title": "Concise 3-8 word title capturing the core theme",',
    '  "content": "Cleanly structured Markdown prose/bullets preserving the speaker\'s voice",',
    '  "tags": ["2-5 short lowercase tags without #"],',
    '  "mood": "1-3 word mood/energy label (optional, omit or empty string if unclear)",',
    '  "actionItems": ["Concrete follow-up action items explicitly mentioned, or empty array []"]',
    '}',
  ].join('\n');

  try {
    const res = await fetchFn(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'https://aletheia.local',
        'X-Title': 'Aletheia Voice Journal',
      },
      body: JSON.stringify({
        model: JOURNAL_STRUCTURING_MODEL,
        temperature: 0.3,
        max_tokens: 1000,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: trimmed },
        ],
      }),
      signal: AbortSignal.timeout(25_000),
    });

    if (!res.ok) {
      return deterministicFallbackStructure(trimmed);
    }

    const payload = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const rawContent = payload?.choices?.[0]?.message?.content?.trim() || '';
    const jsonText = rawContent.replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
    const parsed = JSON.parse(jsonText) as Record<string, unknown>;

    const title =
      typeof parsed.title === 'string' && parsed.title.trim()
        ? parsed.title.trim().slice(0, 120)
        : deterministicFallbackStructure(trimmed).title;
    const content =
      typeof parsed.content === 'string' && parsed.content.trim()
        ? parsed.content.trim()
        : trimmed;
    const tags = sanitizeTags(parsed.tags);
    const mood =
      typeof parsed.mood === 'string' && parsed.mood.trim()
        ? parsed.mood.trim().slice(0, 48)
        : undefined;
    const actionItems = sanitizeActionItems(parsed.actionItems);

    return {
      title,
      content,
      tags: tags.length > 0 ? tags : ['journal'],
      ...(mood ? { mood } : {}),
      actionItems,
      modelUsed: JOURNAL_STRUCTURING_MODEL,
    };
  } catch {
    return deterministicFallbackStructure(trimmed);
  }
}

export function renderJournalEntryMarkdown(entry: {
  timeLabel: string;
  title: string;
  content: string;
  tags: string[];
  mood?: string;
  actionItems: string[];
}): string {
  const lines: string[] = [];
  lines.push(`## ${entry.timeLabel} - ${entry.title}`);
  const metaParts: string[] = [];
  if (entry.mood) metaParts.push(`**Mood:** ${entry.mood}`);
  if (entry.tags.length > 0) {
    metaParts.push(`**Tags:** ${entry.tags.map((t) => `#${t}`).join(' ')}`);
  }
  if (metaParts.length > 0) {
    lines.push(metaParts.join(' · '));
  }
  lines.push('');
  lines.push(entry.content.trim());

  if (entry.actionItems.length > 0) {
    lines.push('');
    lines.push('### Action Items');
    for (const item of entry.actionItems) {
      lines.push(`- [ ] ${item}`);
    }
  }
  lines.push('');
  return lines.join('\n');
}

function readJournalIndex(indexPath = DEFAULT_JOURNAL_INDEX_PATH): JournalIndexFile {
  try {
    if (!fs.existsSync(indexPath)) {
      return { version: 1, updatedAt: new Date().toISOString(), entries: [] };
    }
    const raw = fs.readFileSync(indexPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<JournalIndexFile>;
    const entries = Array.isArray(parsed?.entries) ? (parsed.entries as JournalEntry[]) : [];
    return {
      version: 1,
      updatedAt: typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
      entries,
    };
  } catch {
    return { version: 1, updatedAt: new Date().toISOString(), entries: [] };
  }
}

function writeJournalIndexAtomic(data: JournalIndexFile, indexPath = DEFAULT_JOURNAL_INDEX_PATH): void {
  const dir = path.dirname(indexPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${indexPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, indexPath);
}

/**
 * Strictly additive Obsidian write: ONLY creates `<vaultDir>/Journal/` if absent and
 * creates or appends to `<vaultDir>/Journal/YYYY-MM-DD.md`.
 */
function appendJournalNoteAdditive(params: {
  vaultDir: string;
  dateKey: string;
  fullDateHeading: string;
  entryMarkdown: string;
}): { relativePath: string; absolutePath: string } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(params.dateKey)) {
    throw new Error(`Invalid journal dateKey: ${params.dateKey}`);
  }
  const journalDir = path.resolve(params.vaultDir, 'Journal');
  const vaultRoot = path.resolve(params.vaultDir);
  if (!journalDir.startsWith(vaultRoot + path.sep)) {
    throw new Error('Journal directory escapes vault root');
  }
  if (!fs.existsSync(journalDir)) {
    fs.mkdirSync(journalDir, { recursive: true });
  }

  const fileName = `${params.dateKey}.md`;
  const absolutePath = path.join(journalDir, fileName);
  const relativePath = `Journal/${fileName}`;

  if (!fs.existsSync(absolutePath)) {
    const header = [
      '---',
      `date: ${params.dateKey}`,
      `timezone: ${JOURNAL_TIMEZONE}`,
      'type: voice-journal',
      '---',
      '',
      `# Journal — ${params.fullDateHeading}`,
      '',
    ].join('\n');
    fs.writeFileSync(absolutePath, header + params.entryMarkdown, 'utf8');
  } else {
    const prefix = '\n---\n\n';
    fs.appendFileSync(absolutePath, prefix + params.entryMarkdown, 'utf8');
  }

  return { relativePath, absolutePath };
}

export function listJournalEntries(opts?: {
  limit?: number;
  dateKey?: string;
  indexPath?: string;
}): { entries: JournalEntry[]; total: number } {
  const index = readJournalIndex(opts?.indexPath);
  let entries = [...index.entries].sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
  );
  if (opts?.dateKey) {
    entries = entries.filter((e) => e.dateKey === opts.dateKey);
  }
  const total = entries.length;
  const limit =
    typeof opts?.limit === 'number' && Number.isFinite(opts.limit) && opts.limit > 0
      ? Math.min(100, Math.floor(opts.limit))
      : 20;
  return {
    entries: entries.slice(0, limit),
    total,
  };
}

export async function createJournalEntry(
  input: {
    rawText?: string;
    title?: string;
    content?: string;
    tags?: string[];
    mood?: string;
    actionItems?: string[];
  },
  opts?: {
    now?: Date;
    indexPath?: string;
    vaultDir?: string;
    fetchImpl?: typeof fetch;
    apiKey?: string;
  },
): Promise<JournalEntry> {
  const rawText = typeof input.rawText === 'string' ? input.rawText.trim() : '';
  const hasExplicitBody = typeof input.content === 'string' && input.content.trim().length > 0;

  if (!rawText && !hasExplicitBody) {
    throw new Error('Either rawText or content is required to log a journal entry');
  }

  let title = typeof input.title === 'string' ? input.title.trim() : '';
  let content = hasExplicitBody ? input.content!.trim() : '';
  let tags = sanitizeTags(input.tags);
  let mood = typeof input.mood === 'string' && input.mood.trim() ? input.mood.trim().slice(0, 48) : undefined;
  let actionItems = sanitizeActionItems(input.actionItems);
  let structuredByModel: string | undefined;

  if (rawText && (!title || !content)) {
    const draft = await structureJournalRawText(rawText, {
      fetchImpl: opts?.fetchImpl,
      apiKey: opts?.apiKey,
    });
    title = title || draft.title;
    content = content || draft.content;
    if (tags.length === 0) tags = draft.tags;
    if (!mood && draft.mood) mood = draft.mood;
    if (actionItems.length === 0) actionItems = draft.actionItems;
    structuredByModel = draft.modelUsed;
  }

  if (!title) {
    title = 'Journal Entry';
  }
  if (tags.length === 0) {
    tags = ['journal'];
  }

  const now = opts?.now ?? new Date();
  const { dateKey, timeLabel, fullDateHeading } = formatAucklandDateParts(now);

  const entryMarkdown = renderJournalEntryMarkdown({
    timeLabel,
    title,
    content,
    tags,
    mood,
    actionItems,
  });

  const vaultDir = opts?.vaultDir ?? ALETHEIA_VAULT_DIR;
  const { relativePath, absolutePath } = appendJournalNoteAdditive({
    vaultDir,
    dateKey,
    fullDateHeading,
    entryMarkdown,
  });

  const entry: JournalEntry = {
    id: `jrnl_${crypto.randomBytes(5).toString('hex')}`,
    dateKey,
    timeLabel,
    title,
    content,
    tags,
    ...(mood ? { mood } : {}),
    actionItems,
    ...(rawText ? { rawText } : {}),
    ...(structuredByModel ? { structuredByModel } : {}),
    vaultRelativePath: relativePath,
    vaultAbsolutePath: absolutePath,
    createdAt: now.toISOString(),
  };

  const indexPath = opts?.indexPath ?? DEFAULT_JOURNAL_INDEX_PATH;
  const index = readJournalIndex(indexPath);
  index.entries.unshift(entry);
  index.updatedAt = now.toISOString();
  writeJournalIndexAtomic(index, indexPath);

  return entry;
}
