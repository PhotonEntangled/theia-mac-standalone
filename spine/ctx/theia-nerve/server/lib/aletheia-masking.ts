/**
 * Aletheia Observation Masking & Static Tool Prefix (Slice 1).
 *
 * Implements:
 * - Observation masking ahead of self_compact: preserves recent tool outputs and all
 *   assistant reasoning/tool-call intents while archiving older bulky tool outputs to disk
 *   with a compact, restorable pointer (`[masked_observation id=... bytes=... tool=... path=...]`).
 * - Deterministic static tool prefix ordering so OpenRouter KV-cache prefixes stay warm.
 * - Telemetry logging of `maskedObservationsCount` and `maskedBytesSaved` to `theia-dev.jsonl`.
 *
 * @module
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { DatabaseSync as NodeDatabaseSync } from 'node:sqlite';

const _require = createRequire(import.meta.url);
const { DatabaseSync } = _require('node:sqlite') as typeof import('node:sqlite');
import { THEIA_DEV_LOG_PATH } from './aletheia-harness.js';
import type { OpenRouterToolDefinition } from './aletheia-tools.js';

export const DEFAULT_MASK_ARCHIVE_DIR =
  process.env.ALETHEIA_MASK_ARCHIVE_DIR || '/srv/aletheia/data/masked-observations';
export const DEFAULT_KEEP_RECENT_TOOL_TURNS = 3;
export const DEFAULT_MAX_OUTPUT_CHARS = 600;

export interface MaskingOptions {
  keepRecentToolTurns?: number;
  maxOutputChars?: number;
  archiveDir?: string;
  persistToDisk?: boolean;
  protectFromIndex?: number;
  exemptTools?: string[];
}

export interface MaskedObservationEntry {
  id: string;
  tool: string;
  bytes: number;
  savedBytes: number;
  archivePath: string;
  pointer: string;
  messageIndex: number;
}

export interface ObservationMaskingResult {
  messages: Array<Record<string, unknown>>;
  maskedObservationsCount: number;
  maskedBytesSaved: number;
  entries: MaskedObservationEntry[];
}

const MASKED_POINTER_PREFIX = '[masked_observation ';

function resolveToolNameForMessage(
  messages: Array<Record<string, unknown>>,
  index: number,
  msg: Record<string, unknown>,
): string {
  if (typeof msg.name === 'string' && msg.name.trim()) {
    return msg.name.trim();
  }
  const callId = typeof msg.tool_call_id === 'string' ? msg.tool_call_id : '';
  if (callId) {
    for (let i = index - 1; i >= 0; i -= 1) {
      const prev = messages[i];
      if (prev?.role !== 'assistant' || !Array.isArray(prev.tool_calls)) continue;
      for (const tc of prev.tool_calls as Array<Record<string, unknown>>) {
        if (tc?.id === callId) {
          const fn = tc.function as Record<string, unknown> | undefined;
          if (typeof fn?.name === 'string' && fn.name.trim()) {
            return fn.name.trim();
          }
        }
      }
    }
  }
  return 'tool';
}

function sanitizeToolToken(tool: string): string {
  const cleaned = tool.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 48);
  return cleaned || 'tool';
}

/**
 * Masks older bulky `role: "tool"` outputs into compact restorable disk pointers
 * while keeping the most recent `keepRecentToolTurns` tool outputs and all assistant
 * reasoning/tool-call intents completely intact.
 */
export function maskOldToolObservations(
  messages: Array<Record<string, unknown>>,
  options?: MaskingOptions,
): ObservationMaskingResult {
  const keepRecentToolTurns = Math.max(0, Math.floor(options?.keepRecentToolTurns ?? DEFAULT_KEEP_RECENT_TOOL_TURNS));
  const maxOutputChars = Math.max(64, Math.floor(options?.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS));
  const archiveDir = options?.archiveDir || DEFAULT_MASK_ARCHIVE_DIR;
  const persistToDisk = options?.persistToDisk !== false;
  const protectFromIndex =
    typeof options?.protectFromIndex === 'number' && Number.isFinite(options.protectFromIndex)
      ? Math.max(0, Math.floor(options.protectFromIndex))
      : undefined;
  const exemptSet = new Set((options?.exemptTools ?? []).map((t) => sanitizeToolToken(t)));

  if (!Array.isArray(messages) || messages.length === 0) {
    return {
      messages: [],
      maskedObservationsCount: 0,
      maskedBytesSaved: 0,
      entries: [],
    };
  }

  const toolTurnGroups: number[][] = [];
  let currentGroup: number[] = [];
  for (let i = 0; i < messages.length; i += 1) {
    if (messages[i]?.role === 'tool') {
      currentGroup.push(i);
    } else if (currentGroup.length > 0) {
      toolTurnGroups.push(currentGroup);
      currentGroup = [];
    }
  }
  if (currentGroup.length > 0) {
    toolTurnGroups.push(currentGroup);
  }

  const protectedIndices = new Set<number>();
  if (keepRecentToolTurns > 0) {
    const recentGroups = toolTurnGroups.slice(-keepRecentToolTurns);
    for (const grp of recentGroups) {
      for (const idx of grp) {
        protectedIndices.add(idx);
      }
    }
  }

  let dirReady = false;
  const ensureArchiveDir = () => {
    if (!persistToDisk || dirReady) return;
    try {
      fs.mkdirSync(archiveDir, { recursive: true });
      dirReady = true;
    } catch {
      // ignore disk errors; pointer still carries logical path
    }
  };

  const entries: MaskedObservationEntry[] = [];
  let maskedBytesSaved = 0;
  let ftsDb: NodeDatabaseSync | null = null;
  const ensureFtsDb = (): NodeDatabaseSync | null => {
    if (!persistToDisk) return null;
    if (ftsDb) return ftsDb;
    try {
      ensureArchiveDir();
      ftsDb = openMaskIndexDb(archiveDir);
      return ftsDb;
    } catch {
      return null;
    }
  };

  try {
  const outMessages = messages.map((msg, idx) => {
    if (msg?.role !== 'tool' || protectedIndices.has(idx)) {
      return msg;
    }
    const content = typeof msg.content === 'string' ? msg.content : '';
    if (content.length <= maxOutputChars || content.startsWith(MASKED_POINTER_PREFIX)) {
      return msg;
    }

    const tool = sanitizeToolToken(resolveToolNameForMessage(messages, idx, msg));
    if (protectFromIndex !== undefined && idx >= protectFromIndex && (exemptSet.size === 0 || exemptSet.has(tool))) {
      return msg;
    }
    const originalBytes = Buffer.byteLength(content, 'utf8');
    const id = crypto
      .createHash('sha256')
      .update(`${tool}:${idx}:${content}`)
      .digest('hex')
      .slice(0, 12);
    const fileName = `${id}-${tool}.txt`;
    const archivePath = path.join(archiveDir, fileName);

    if (persistToDisk) {
      ensureArchiveDir();
      try {
        if (!fs.existsSync(archivePath)) {
          fs.writeFileSync(archivePath, content, 'utf8');
        }
        const db = ensureFtsDb();
        if (db) {
          upsertMaskedObservationRow(db, {
            id,
            tool,
            archivePath,
            bytes: originalBytes,
            content,
          });
        }
      } catch {
        // non-fatal; keep going
      }
    }

    const pointer = `[masked_observation id=${id} bytes=${originalBytes} tool=${tool} path=${archivePath}]`;
    const pointerBytes = Buffer.byteLength(pointer, 'utf8');
    const savedBytes = Math.max(0, originalBytes - pointerBytes);
    maskedBytesSaved += savedBytes;

    entries.push({
      id,
      tool,
      bytes: originalBytes,
      savedBytes,
      archivePath,
      pointer,
      messageIndex: idx,
    });

    return {
      ...msg,
      content: pointer,
    };
  });

  return {
    messages: outMessages,
    maskedObservationsCount: entries.length,
    maskedBytesSaved,
    entries,
  };
  } finally {
    if (ftsDb) {
      try {
        (ftsDb as NodeDatabaseSync).close();
      } catch {
        // ignore close errors
      }
    }
  }
}

const MASK_ARCHIVE_FILE_RE = /^([a-f0-9]{8,32})-([a-z0-9_-]+)\.txt$/i;

function openMaskIndexDb(archiveDir = DEFAULT_MASK_ARCHIVE_DIR): NodeDatabaseSync {
  fs.mkdirSync(archiveDir, { recursive: true });
  const dbPath = path.join(archiveDir, 'index.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS masked_obs_meta (
      id TEXT PRIMARY KEY,
      tool TEXT NOT NULL,
      archive_path TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS masked_obs_fts USING fts5(
      id UNINDEXED,
      tool,
      content,
      tokenize='porter unicode61'
    );
  `);
  return db;
}

function upsertMaskedObservationRow(
  db: NodeDatabaseSync,
  entry: { id: string; tool: string; archivePath: string; bytes: number; content: string },
): void {
  const existing = db.prepare('SELECT id FROM masked_obs_meta WHERE id = ?').get(entry.id) as { id?: string } | undefined;
  db.prepare(
    `INSERT OR REPLACE INTO masked_obs_meta (id, tool, archive_path, bytes, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(entry.id, entry.tool, entry.archivePath, entry.bytes, new Date().toISOString());
  if (existing?.id) {
    db.prepare('DELETE FROM masked_obs_fts WHERE id = ?').run(entry.id);
  }
  db.prepare('INSERT INTO masked_obs_fts (id, tool, content) VALUES (?, ?, ?)').run(
    entry.id,
    entry.tool,
    entry.content,
  );
}

export function syncMaskedObservationsIndex(archiveDir = DEFAULT_MASK_ARCHIVE_DIR): number {
  if (!fs.existsSync(archiveDir)) return 0;
  const db = openMaskIndexDb(archiveDir);
  let added = 0;
  try {
    const knownRows = db.prepare('SELECT id FROM masked_obs_meta').all() as Array<{ id: string }>;
    const known = new Set(knownRows.map((r) => r.id));
    for (const fileName of fs.readdirSync(archiveDir)) {
      const m = MASK_ARCHIVE_FILE_RE.exec(fileName);
      if (!m) continue;
      const [, id, tool] = m;
      if (known.has(id)) continue;
      const fullPath = path.join(archiveDir, fileName);
      try {
        const content = fs.readFileSync(fullPath, 'utf8');
        upsertMaskedObservationRow(db, {
          id,
          tool,
          archivePath: fullPath,
          bytes: Buffer.byteLength(content, 'utf8'),
          content,
        });
        added += 1;
      } catch {
        // skip unreadable archive file
      }
    }
  } finally {
    db.close();
  }
  return added;
}

function sanitizeFtsTokens(rawQuery: string): string[] {
  const matches = String(rawQuery || '').match(/[a-zA-Z0-9_]{2,}/g) || [];
  return [...new Set(matches.slice(0, 12))];
}

export interface MaskedSearchHit {
  id: string;
  tool: string;
  bytes: number;
  archivePath: string;
  snippet: string;
  rank: number;
}

export function searchMaskedObservations(
  query: string,
  options?: { archiveDir?: string; tool?: string; limit?: number },
): {
  ok: true;
  query: string;
  totalHits: number;
  results: MaskedSearchHit[];
} {
  const archiveDir = options?.archiveDir || DEFAULT_MASK_ARCHIVE_DIR;
  const limit = Math.max(1, Math.min(20, Number(options?.limit) || 5));
  const toolFilter = options?.tool ? sanitizeToolToken(options.tool) : '';
  const tokens = sanitizeFtsTokens(query);
  if (tokens.length === 0) {
    return { ok: true, query, totalHits: 0, results: [] };
  }

  syncMaskedObservationsIndex(archiveDir);
  const db = openMaskIndexDb(archiveDir);
  try {
    const runMatch = (matchExpr: string): MaskedSearchHit[] => {
      const sql = `
        SELECT
          m.id AS id,
          m.tool AS tool,
          m.bytes AS bytes,
          m.archive_path AS archivePath,
          snippet(masked_obs_fts, 2, '>>>', '<<<', '...', 28) AS snippet,
          bm25(masked_obs_fts) AS rank
        FROM masked_obs_fts
        JOIN masked_obs_meta m ON m.id = masked_obs_fts.id
        WHERE masked_obs_fts MATCH ?
        ${toolFilter ? 'AND m.tool = ?' : ''}
        ORDER BY rank ASC
        LIMIT ?
      `;
      const stmt = db.prepare(sql);
      const rows = (toolFilter
        ? stmt.all(matchExpr, toolFilter, limit)
        : stmt.all(matchExpr, limit)) as Array<Record<string, unknown>>;
      return rows.map((r) => ({
        id: String(r.id),
        tool: String(r.tool),
        bytes: Number(r.bytes || 0),
        archivePath: String(r.archivePath),
        snippet: String(r.snippet || ''),
        rank: Number(r.rank || 0),
      }));
    };

    const andExpr = tokens.map((t) => `"${t}"`).join(' AND ');
    let results = runMatch(andExpr);
    if (results.length === 0 && tokens.length > 1) {
      const orExpr = tokens.map((t) => `"${t}"`).join(' OR ');
      results = runMatch(orExpr);
    }
    return { ok: true, query, totalHits: results.length, results };
  } finally {
    db.close();
  }
}

/**
 * Restores a masked observation payload from disk by pointer string, archive path, or ID.
 */
export function restoreMaskedObservation(
  pointerOrPathOrId: string,
  archiveDir = DEFAULT_MASK_ARCHIVE_DIR,
): string | null {
  const raw = String(pointerOrPathOrId || '').trim();
  if (!raw) return null;

  const pathMatch = raw.match(/\bpath=([^\s\]]+)/);
  if (pathMatch?.[1] && fs.existsSync(pathMatch[1])) {
    return fs.readFileSync(pathMatch[1], 'utf8');
  }
  if (fs.existsSync(raw)) {
    return fs.readFileSync(raw, 'utf8');
  }
  const idMatch = raw.match(/\bid=([a-f0-9]{8,32})/i) || raw.match(/^([a-f0-9]{8,32})$/i);
  if (idMatch?.[1] && fs.existsSync(archiveDir)) {
    const prefix = `${idMatch[1]}-`;
    const match = fs.readdirSync(archiveDir).find((f) => f.startsWith(prefix) && f.endsWith('.txt'));
    if (match) {
      return fs.readFileSync(path.join(archiveDir, match), 'utf8');
    }
  }
  return null;
}

function canonicalizeValue(val: unknown): unknown {
  if (Array.isArray(val)) {
    return val.map(canonicalizeValue);
  }
  if (val && typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      sorted[key] = canonicalizeValue(obj[key]);
    }
    return sorted;
  }
  return val;
}

/**
 * Returns a deterministically sorted, key-canonicalized copy of advertised tool definitions
 * so the prompt's tool-schema prefix remains byte-identical across turns (KV-cache friendly).
 */
export function stabilizeToolDefinitions(
  tools: OpenRouterToolDefinition[],
): OpenRouterToolDefinition[] {
  return [...tools]
    .sort((a, b) => a.function.name.localeCompare(b.function.name))
    .map((tool) => canonicalizeValue(tool) as OpenRouterToolDefinition);
}

/**
 * Computes a short SHA-256 fingerprint of the stabilized tool prefix for telemetry & status checks.
 */
export function computeStaticToolPrefixHash(tools: OpenRouterToolDefinition[]): string {
  const stabilized = stabilizeToolDefinitions(tools);
  return crypto.createHash('sha256').update(JSON.stringify(stabilized)).digest('hex').slice(0, 16);
}

/**
 * Appends an observation-masking telemetry record to `/srv/aletheia/logs/theia-dev.jsonl`.
 */
export function logObservationMaskingEvent(params: {
  sessionKey: string;
  runId: string;
  maskedObservationsCount: number;
  maskedBytesSaved: number;
  tools: string[];
}): void {
  if (params.maskedObservationsCount <= 0) return;
  try {
    const dir = path.dirname(THEIA_DEV_LOG_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const line =
      JSON.stringify({
        event: 'observation_masking',
        timestamp: new Date().toISOString(),
        sessionKey: params.sessionKey,
        runId: params.runId,
        maskedObservationsCount: params.maskedObservationsCount,
        maskedBytesSaved: params.maskedBytesSaved,
        tools: params.tools,
      }) + '\n';
    void fsp.appendFile(THEIA_DEV_LOG_PATH, line, 'utf8').catch(() => {});
  } catch {
    // non-fatal telemetry
  }
}

export function formatSavedBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  return kb >= 10 ? `${Math.round(kb)} KB` : `${kb.toFixed(1)} KB`;
}
