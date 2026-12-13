/**
 * Aletheia Self-Compacting Context Gauge (C-01 / C-02) and Boot Snapshot Receipt (C-05).
 *
 * Implements:
 * - 3-stage context gauge (`normal` -> `notice` -> `warning` -> `forced`) tuned below provider price cliffs.
 * - Forced-stage tool blocking (blocks all tools except `self_compact` until compacted).
 * - Clean compaction using `/srv/aletheia/prompts/compaction-prompt.md` + byte-verbatim `note_to_self` handoff.
 * - Boot-time SHA-256 prompt & harness config receipt (`boot_snapshot`) with zero secret leakage.
 *
 * @module
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { THEIA_DEV_LOG_PATH } from './aletheia-harness.js';

export type CompactionStage = 'normal' | 'notice' | 'warning' | 'forced';

export interface CompactionThresholds {
  maxTokens: number;
  softPct: number;
  warningPct: number;
  forcedPct: number;
}

export interface ContextGaugeState {
  usedTokens: number;
  maxTokens: number;
  pct: number;
  stage: CompactionStage;
  cycle: number;
  lastCompactedAt: number | null;
  thresholds: {
    softPct: number;
    warningPct: number;
    forcedPct: number;
  };
}

export interface CompactableMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: number;
  [key: string]: unknown;
}

export interface CompactionExecutionResult {
  sessionKey: string;
  cycle: number;
  lastCompactedAt: number;
  trimmedMessages: number;
  beforeTokens: number;
  afterTokens: number;
  noteToSelf: string;
  summary: string;
  handoffContent: string;
  compactedMessages: CompactableMessage[];
  gauge: ContextGaugeState;
}

export interface BootReceiptFile {
  path: string;
  bytes: number;
  sha256: string;
}

export interface BootSnapshotReceipt {
  timestamp: string;
  fileCount: number;
  combinedSha256: string;
  combinedSha256Prefix: string;
  harnessConfigSha256: string;
  files: BootReceiptFile[];
}

export const DEFAULT_TALK_CONTEXT_CEILING = 120_000;
export const DEFAULT_SOFT_PCT = 0.60;
export const DEFAULT_WARNING_PCT = 0.75;
export const DEFAULT_FORCED_PCT = 0.85;
export const NOTE_TO_SELF_MIN_CHARS = 1;
export const NOTE_TO_SELF_MAX_CHARS = 12_000;

export const COMPACTION_PROMPT_PATH =
  process.env.ALETHEIA_COMPACTION_PROMPT_PATH || '/srv/aletheia/prompts/compaction-prompt.md';

const FALLBACK_COMPACTION_PROMPT = [
  'Summarize the conversation turns being compacted into a concise factual handoff.',
  'Preserve exact goal, verified file paths, open F/D/O/R/Q/A codes, test status, and next action.',
  'Never invent completed work or promote AI_PROPOSED to HUMAN_REVIEWED.',
].join('\n');

// Tracks 1x transient notice injection per sessionKey -> cycle
const noticeShownForCycle = new Map<string, number>();

// Cached boot snapshot receipt from startup
let cachedBootReceipt: BootSnapshotReceipt | null = null;

function parseEnvNumber(key: string, fallback: number, min: number, max: number): number {
  const raw = process.env[key];
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) return fallback;
  return n;
}

export function getCompactionThresholds(overrides?: Partial<CompactionThresholds>): CompactionThresholds {
  const maxTokens = Math.round(
    overrides?.maxTokens ??
      parseEnvNumber(
        'ALETHEIA_TALK_CONTEXT_CEILING',
        parseEnvNumber('ALETHEIA_COMPACT_MAX_TOKENS', DEFAULT_TALK_CONTEXT_CEILING, 1000, 2_000_000),
        1000,
        2_000_000,
      ),
  );
  const softPct = overrides?.softPct ?? parseEnvNumber('ALETHEIA_COMPACT_SOFT_PCT', DEFAULT_SOFT_PCT, 0.05, 0.95);
  const warningPct =
    overrides?.warningPct ?? parseEnvNumber('ALETHEIA_COMPACT_WARNING_PCT', DEFAULT_WARNING_PCT, softPct, 0.98);
  const forcedPct =
    overrides?.forcedPct ?? parseEnvNumber('ALETHEIA_COMPACT_FORCED_PCT', DEFAULT_FORCED_PCT, warningPct, 0.99);
  return { maxTokens, softPct, warningPct, forcedPct };
}

export function estimateMessageTokens(
  messages: Array<{ role: string; content: string }>,
  basePromptTokens = 0,
): number {
  if (!messages || messages.length === 0) return 0;
  let total = Math.max(0, Math.round(basePromptTokens));
  for (const m of messages) {
    const content = typeof m.content === 'string' ? m.content : '';
    total += Math.ceil(content.length / 4) + 6;
  }
  return total;
}

export function computeContextGauge(params: {
  usedTokens: number;
  cycle?: number;
  lastCompactedAt?: number | null;
  thresholds?: Partial<CompactionThresholds>;
}): ContextGaugeState {
  const thresholds = getCompactionThresholds(params.thresholds);
  const usedTokens = Math.max(0, Math.round(params.usedTokens));
  const ratio = thresholds.maxTokens > 0 ? usedTokens / thresholds.maxTokens : 0;
  const pct = Math.min(100, Number((ratio * 100).toFixed(1)));

  let stage: CompactionStage = 'normal';
  if (ratio >= thresholds.forcedPct) {
    stage = 'forced';
  } else if (ratio >= thresholds.warningPct) {
    stage = 'warning';
  } else if (ratio >= thresholds.softPct) {
    stage = 'notice';
  }

  return {
    usedTokens,
    maxTokens: thresholds.maxTokens,
    pct,
    stage,
    cycle: Math.max(0, Math.round(params.cycle ?? 0)),
    lastCompactedAt: typeof params.lastCompactedAt === 'number' ? params.lastCompactedAt : null,
    thresholds: {
      softPct: thresholds.softPct,
      warningPct: thresholds.warningPct,
      forcedPct: thresholds.forcedPct,
    },
  };
}

export function computeSessionContextGauge(
  messages: Array<{ role: string; content: string }>,
  meta?: {
    cycle?: number;
    lastCompactedAt?: number | null;
    basePromptTokens?: number;
    thresholds?: Partial<CompactionThresholds>;
  },
): ContextGaugeState {
  const usedTokens = estimateMessageTokens(messages, meta?.basePromptTokens ?? 0);
  return computeContextGauge({
    usedTokens,
    cycle: meta?.cycle ?? 0,
    lastCompactedAt: meta?.lastCompactedAt ?? null,
    thresholds: meta?.thresholds,
  });
}

export function resetCompactionNoticeState(sessionKey?: string): void {
  if (sessionKey) {
    noticeShownForCycle.delete(sessionKey);
  } else {
    noticeShownForCycle.clear();
  }
}

export function consumeCompactionStagePrompt(sessionKey: string, gauge: ContextGaugeState): string | null {
  if (gauge.stage === 'normal') return null;

  if (gauge.stage === 'notice') {
    if (noticeShownForCycle.get(sessionKey) === gauge.cycle) {
      return null;
    }
    noticeShownForCycle.set(sessionKey, gauge.cycle);
    return `[CONTEXT GAUGE NOTICE (${gauge.pct}% of ${gauge.maxTokens}t budget, cycle ${gauge.cycle})]: Context crossed the soft threshold (${Math.round(gauge.thresholds.softPct * 100)}%). At the next natural breakpoint, consider calling self_compact({ note_to_self }) to keep context sharp.`;
  }

  if (gauge.stage === 'warning') {
    return `[CONTEXT GAUGE WARNING (${gauge.pct}% of ${gauge.maxTokens}t budget, cycle ${gauge.cycle})]: Finish your current unit of work cleanly and call self_compact({ note_to_self }) with your exact goal, verified file paths, open F/D/O/R/Q/A codes, test status, and immediate next action.`;
  }

  return `[CONTEXT GAUGE FORCED COMPACTION (${gauge.pct}% of ${gauge.maxTokens}t budget, cycle ${gauge.cycle})]: Context reached the forced cutoff (${Math.round(gauge.thresholds.forcedPct * 100)}%). ALL tools except self_compact are BLOCKED until you call self_compact({ note_to_self }). Call self_compact now.`;
}

export function isToolAllowedInStage(toolName: string, stage: CompactionStage): boolean {
  if (stage !== 'forced') return true;
  return toolName === 'self_compact';
}

export function validateNoteToSelf(
  raw: unknown,
): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'note_to_self must be a string (1..12000 characters).' };
  }
  if (raw.length < NOTE_TO_SELF_MIN_CHARS || raw.trim().length === 0) {
    return { ok: false, error: 'note_to_self must be non-empty (1..12000 characters).' };
  }
  if (raw.length > NOTE_TO_SELF_MAX_CHARS) {
    return {
      ok: false,
      error: `note_to_self exceeds maximum length of ${NOTE_TO_SELF_MAX_CHARS} characters (got ${raw.length}).`,
    };
  }
  return { ok: true, value: raw };
}

export async function loadCompactionPrompt(promptPath = COMPACTION_PROMPT_PATH): Promise<string> {
  try {
    const content = await fsp.readFile(promptPath, 'utf-8');
    if (content.trim()) return content.trim();
  } catch {
    // fallback below
  }
  return FALLBACK_COMPACTION_PROMPT;
}

export function buildDeterministicFallbackSummary(
  messages: Array<{ role: string; content: string }>,
): string {
  const firstUser = messages.find((m) => m.role === 'user' && m.content.trim().length > 0);
  const goalSnippet = firstUser
    ? firstUser.content.trim().replace(/\s+/g, ' ').slice(0, 220)
    : 'Active session compaction (no prior user turns).';

  const fullText = messages.map((m) => m.content || '').join('\n');
  const pathMatches = Array.from(
    new Set(fullText.match(/(?:\/srv\/aletheia\/[^\s`'"<>),]+|ALETHEIORAMA\/[^\s`'"<>),]+)/g) || []),
  ).slice(0, 10);

  const codeMatches = Array.from(new Set(fullText.match(/\b[FDORQA]\d+\b/g) || [])).slice(0, 16);

  return [
    '### Goal',
    goalSnippet,
    '',
    '### Verified Paths & State',
    pathMatches.length > 0
      ? pathMatches.map((p) => `- \`${p}\``).join('\n')
      : `- Compacted ${messages.length} prior message(s); no explicit file paths observed.`,
    '',
    '### Open F/D/O/R/Q/A Codes',
    codeMatches.length > 0 ? codeMatches.join(', ') : 'None recorded in compacted turns.',
    '',
    '### Verification Status',
    'Unverified beyond explicit outputs in compacted turns; do not assume unverified work is complete.',
    '',
    '### Next Action',
    'Continue directly from the verbatim note_to_self below.',
  ].join('\n');
}

export function appendJsonlEvent(record: Record<string, unknown>, logPath = THEIA_DEV_LOG_PATH): void {
  try {
    const dir = path.dirname(logPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.appendFileSync(logPath, `${JSON.stringify(record)}\n`, 'utf-8');
  } catch (err) {
    console.warn('[aletheia-compaction] Failed to append JSONL telemetry:', (err as Error).message);
  }
}

export async function executeSessionCompaction(params: {
  sessionKey: string;
  messages: CompactableMessage[];
  currentCycle: number;
  lastCompactedAt?: number | null;
  noteToSelf: string;
  trigger: 'tool' | 'manual';
  thresholds?: Partial<CompactionThresholds>;
  compactionPromptPath?: string;
  logPath?: string;
  summarizer?: (compactionPrompt: string, transcript: string) => Promise<string>;
}): Promise<CompactionExecutionResult> {
  const validated = validateNoteToSelf(params.noteToSelf);
  if (!validated.ok) {
    throw new Error(validated.error);
  }
  const verbatimNote = validated.value;

  const beforeTokens = estimateMessageTokens(params.messages);
  const beforeGauge = computeContextGauge({
    usedTokens: beforeTokens,
    cycle: params.currentCycle,
    lastCompactedAt: params.lastCompactedAt ?? null,
    thresholds: params.thresholds,
  });

  const compactionPrompt = await loadCompactionPrompt(params.compactionPromptPath);
  const compactionPromptSha256 = crypto.createHash('sha256').update(compactionPrompt, 'utf-8').digest('hex');

  const trimmedMessages = params.messages.length;
  const transcript = params.messages
    .map((m) => `[${m.role.toUpperCase()}]: ${m.content}`)
    .join('\n\n')
    .slice(-48_000);

  let summary = '';
  if (params.summarizer && trimmedMessages > 0) {
    try {
      const llmSummary = await params.summarizer(compactionPrompt, transcript);
      summary = llmSummary.trim();
    } catch {
      summary = '';
    }
  }
  if (!summary) {
    summary = buildDeterministicFallbackSummary(params.messages);
  }

  const nextCycle = Math.max(0, Math.round(params.currentCycle)) + 1;
  const compactedAt = Date.now();
  const handoffContent = [
    `=== COMPACTION HANDOFF (Cycle ${nextCycle}) ===`,
    summary,
    '',
    '=== NOTE TO SELF (VERBATIM) ===',
    verbatimNote,
  ].join('\n');

  const handoffMessage: CompactableMessage = {
    id: `compact-${nextCycle}-${compactedAt}`,
    role: 'assistant',
    content: handoffContent,
    timestamp: compactedAt,
    compactionCycle: nextCycle,
  };

  const compactedMessages: CompactableMessage[] = [handoffMessage];
  resetCompactionNoticeState(params.sessionKey);

  const afterTokens = estimateMessageTokens(compactedMessages);
  const gauge = computeContextGauge({
    usedTokens: afterTokens,
    cycle: nextCycle,
    lastCompactedAt: compactedAt,
    thresholds: params.thresholds,
  });

  appendJsonlEvent(
    {
      event: 'compaction',
      timestamp: new Date(compactedAt).toISOString(),
      sessionKey: params.sessionKey,
      trigger: params.trigger,
      cycle: nextCycle,
      trimmedMessages,
      beforeTokens,
      afterTokens,
      noteToSelfChars: verbatimNote.length,
      gaugeStageBefore: beforeGauge.stage,
      gaugeStageAfter: gauge.stage,
      compactionPromptSha256: compactionPromptSha256.slice(0, 16),
    },
    params.logPath,
  );

  return {
    sessionKey: params.sessionKey,
    cycle: nextCycle,
    lastCompactedAt: compactedAt,
    trimmedMessages,
    beforeTokens,
    afterTokens,
    noteToSelf: verbatimNote,
    summary,
    handoffContent,
    compactedMessages,
    gauge,
  };
}

// ── Boot Snapshot Receipt (C-05) ─────────────────────────────────────

const SECRET_KEY_RE = /(?:api[_-]?key|secret|token|password|passwd|auth|credential|private[_-]?key|cookie|bearer)/i;

function sanitizeForReceipt(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeForReceipt(item));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      if (SECRET_KEY_RE.test(key)) continue;
      out[key] = sanitizeForReceipt((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function collectMarkdownFilesSync(rootDir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(rootDir)) return results;

  function walk(dir: string): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        results.push(fullPath);
      }
    }
  }

  walk(rootDir);
  results.sort((a, b) => a.localeCompare(b));
  return results;
}

export function generateBootSnapshotReceipt(options?: {
  promptsDir?: string;
  harnessConfig?: Record<string, unknown>;
  logPath?: string;
  writeLog?: boolean;
}): BootSnapshotReceipt {
  const promptsDir = options?.promptsDir || process.env.ALETHEIA_PROMPTS_DIR || '/srv/aletheia/prompts';
  const filePaths = collectMarkdownFilesSync(promptsDir);
  const files: BootReceiptFile[] = [];

  for (const filePath of filePaths) {
    try {
      const buf = fs.readFileSync(filePath);
      const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
      files.push({
        path: filePath,
        bytes: buf.byteLength,
        sha256,
      });
    } catch {
      // skip unreadable file
    }
  }

  const sanitizedConfig = sanitizeForReceipt(options?.harnessConfig || {});
  const harnessConfigSha256 = crypto
    .createHash('sha256')
    .update(JSON.stringify(sanitizedConfig), 'utf-8')
    .digest('hex');

  const combinedHash = crypto.createHash('sha256');
  for (const f of files) {
    combinedHash.update(`${f.path}:${f.bytes}:${f.sha256}\n`, 'utf-8');
  }
  combinedHash.update(`harnessConfig:${harnessConfigSha256}\n`, 'utf-8');
  const combinedSha256 = combinedHash.digest('hex');

  const receipt: BootSnapshotReceipt = {
    timestamp: new Date().toISOString(),
    fileCount: files.length,
    combinedSha256,
    combinedSha256Prefix: combinedSha256.slice(0, 16),
    harnessConfigSha256,
    files,
  };

  cachedBootReceipt = receipt;

  if (options?.writeLog !== false) {
    appendJsonlEvent(
      {
        event: 'boot_snapshot',
        timestamp: receipt.timestamp,
        fileCount: receipt.fileCount,
        combinedSha256: receipt.combinedSha256,
        combinedSha256Prefix: receipt.combinedSha256Prefix,
        harnessConfigSha256: receipt.harnessConfigSha256,
        files: receipt.files,
      },
      options?.logPath,
    );
  }

  return receipt;
}

export function getCachedBootSnapshotReceipt(): BootSnapshotReceipt | null {
  return cachedBootReceipt;
}
