/**
 * Dream Factory ZTE — Subsystem-Scoped Self-Improvement Memory (SIM) Ledger.
 *
 * Implements arXiv:2611.18856 (SIM) + arXiv:2609.24972 (RRSI negative evidence & 14-day pruner):
 * - Stored in node:sqlite WAL at /srv/aletheia/data/dream-sim.sqlite (NEVER inside ALETHEIORAMA).
 * - Always pairs problem_summary + mechanism_attempted + predicted_fixes_json + outcome + eval_evidence
 *   (prevents Problem-Only Memory failure mode).
 * - Records accepted, rejected, and reverted attempts.
 * - Subsystem-scoped retrieval for Coordinator & Builders ONLY (strictly withheld from Blind Evaluators).
 * - 14-day pruner removes stale entries and flags accepted entries that recurred or inflated tokens.
 *
 * @module
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { DatabaseSync as NodeDatabaseSync } from 'node:sqlite';
import {
  assertDreamFactoryModelAllowed,
  assertSqliteOutsideVault,
} from './dream-factory-constitution.js';

const _require = createRequire(import.meta.url);
const { DatabaseSync } = _require('node:sqlite') as typeof import('node:sqlite');

export const DEFAULT_DREAM_SIM_DB_PATH = '/srv/aletheia/data/dream-sim.sqlite';
export const DEFAULT_SIM_RETENTION_DAYS = 14;
export const PRUNE_TOKEN_DELTA_THRESHOLD_PCT = 15;

export type SimOutcome = 'accepted' | 'rejected' | 'reverted';

export interface DreamSimEntryInput {
  run_id?: string;
  anomaly_fingerprint?: string;
  subsystem: string;
  model_id: string;
  problem_summary: string;
  mechanism_attempted: string;
  predicted_fixes: string[];
  observed_fixed?: string[];
  observed_missed?: string[];
  outcome: SimOutcome;
  eval_evidence: string;
  recurred_14d?: boolean;
  median_token_delta_pct?: number;
  created_at?: string;
}

export interface DreamSimEntryRow {
  id: number;
  run_id: string;
  anomaly_fingerprint: string;
  subsystem: string;
  model_id: string;
  problem_summary: string;
  mechanism_attempted: string;
  predicted_fixes_json: string;
  observed_fixed_json: string;
  observed_missed_json: string;
  outcome: SimOutcome;
  eval_evidence: string;
  recurred_14d: number;
  median_token_delta_pct: number;
  created_at: string;
}

export interface DreamSimStats {
  db_path: string;
  total_entries: number;
  accepted: number;
  rejected: number;
  reverted: number;
  prune_candidates: number;
  active_subsystems: string[];
  last_entry_at: string | null;
}

export interface SimPruneResult {
  deleted_count: number;
  retention_days: number;
  cutoff_iso: string;
  prune_candidates: DreamSimEntryRow[];
}

export function resolveDreamSimDbPath(overridePath?: string): string {
  const target =
    overridePath || process.env.ALETHEIA_DREAM_SIM_DB_PATH || DEFAULT_DREAM_SIM_DB_PATH;
  assertSqliteOutsideVault(target);
  return target;
}

export function openDreamSimDb(dbPath?: string): NodeDatabaseSync {
  const resolved = resolveDreamSimDbPath(dbPath);
  const parentDir = path.dirname(resolved);
  if (!fs.existsSync(parentDir)) {
    fs.mkdirSync(parentDir, { recursive: true });
  }
  const db = new DatabaseSync(resolved);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS dream_sim_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL DEFAULT '',
      anomaly_fingerprint TEXT NOT NULL DEFAULT '',
      subsystem TEXT NOT NULL,
      model_id TEXT NOT NULL,
      problem_summary TEXT NOT NULL,
      mechanism_attempted TEXT NOT NULL,
      predicted_fixes_json TEXT NOT NULL,
      observed_fixed_json TEXT NOT NULL DEFAULT '[]',
      observed_missed_json TEXT NOT NULL DEFAULT '[]',
      outcome TEXT NOT NULL CHECK(outcome IN ('accepted', 'rejected', 'reverted')),
      eval_evidence TEXT NOT NULL,
      recurred_14d INTEGER NOT NULL DEFAULT 0,
      median_token_delta_pct REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_dream_sim_subsystem_created
      ON dream_sim_entries (subsystem, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_dream_sim_fp_created
      ON dream_sim_entries (anomaly_fingerprint, created_at DESC);
  `);
  return db;
}

export function recordDreamSimEntry(
  input: DreamSimEntryInput,
  dbPath?: string,
): DreamSimEntryRow {
  const subsystem = String(input.subsystem || '').trim();
  const problemSummary = String(input.problem_summary || '').trim();
  const mechanismAttempted = String(input.mechanism_attempted || '').trim();
  const evalEvidence = String(input.eval_evidence || '').trim();

  if (!subsystem) throw new Error('SIM_INVALID: subsystem is required.');
  if (!problemSummary) throw new Error('SIM_INVALID: problem_summary is required.');
  if (!mechanismAttempted) {
    throw new Error(
      'SIM_PROBLEM_ONLY_REJECTED: mechanism_attempted is required (prevents Problem-Only Memory).',
    );
  }
  if (!evalEvidence) throw new Error('SIM_INVALID: eval_evidence is required.');
  if (
    input.outcome !== 'accepted' &&
    input.outcome !== 'rejected' &&
    input.outcome !== 'reverted'
  ) {
    throw new Error(`SIM_INVALID: outcome must be accepted | rejected | reverted (got '${String(input.outcome)}').`);
  }

  assertDreamFactoryModelAllowed(input.model_id);

  const predictedFixes = Array.isArray(input.predicted_fixes)
    ? input.predicted_fixes.map((s) => String(s).trim()).filter(Boolean)
    : [];
  const observedFixed = Array.isArray(input.observed_fixed)
    ? input.observed_fixed.map((s) => String(s).trim()).filter(Boolean)
    : [];
  const observedMissed = Array.isArray(input.observed_missed)
    ? input.observed_missed.map((s) => String(s).trim()).filter(Boolean)
    : [];
  const createdAt = input.created_at || new Date().toISOString();

  const db = openDreamSimDb(dbPath);
  try {
    const stmt = db.prepare(`
      INSERT INTO dream_sim_entries (
        run_id, anomaly_fingerprint, subsystem, model_id,
        problem_summary, mechanism_attempted,
        predicted_fixes_json, observed_fixed_json, observed_missed_json,
        outcome, eval_evidence, recurred_14d, median_token_delta_pct, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const info = stmt.run(
      String(input.run_id || ''),
      String(input.anomaly_fingerprint || ''),
      subsystem,
      input.model_id.trim(),
      problemSummary,
      mechanismAttempted,
      JSON.stringify(predictedFixes),
      JSON.stringify(observedFixed),
      JSON.stringify(observedMissed),
      input.outcome,
      evalEvidence,
      input.recurred_14d ? 1 : 0,
      Number.isFinite(input.median_token_delta_pct) ? Number(input.median_token_delta_pct) : 0,
      createdAt,
    );
    const id = Number(info.lastInsertRowid);
    const row = db
      .prepare('SELECT * FROM dream_sim_entries WHERE id = ?')
      .get(id) as unknown as DreamSimEntryRow;
    return row;
  } finally {
    db.close();
  }
}

export function listSubsystemSimEntries(
  subsystem: string,
  limit = 10,
  dbPath?: string,
): DreamSimEntryRow[] {
  const db = openDreamSimDb(dbPath);
  try {
    return db
      .prepare(
        'SELECT * FROM dream_sim_entries WHERE subsystem = ? ORDER BY created_at DESC, id DESC LIMIT ?',
      )
      .all(subsystem, Math.max(1, Math.min(limit, 50))) as unknown as DreamSimEntryRow[];
  } finally {
    db.close();
  }
}

export function hasRecentFailedMechanism(
  anomalyFingerprint: string,
  withinDays = 7,
  nowMs = Date.now(),
  dbPath?: string,
): boolean {
  if (!anomalyFingerprint) return false;
  const cutoffIso = new Date(nowMs - withinDays * 24 * 60 * 60 * 1000).toISOString();
  const db = openDreamSimDb(dbPath);
  try {
    const row = db
      .prepare(
        `SELECT COUNT(*) as cnt FROM dream_sim_entries
         WHERE anomaly_fingerprint = ? AND outcome IN ('rejected', 'reverted') AND created_at >= ?`,
      )
      .get(anomalyFingerprint, cutoffIso) as { cnt?: number } | undefined;
    return Number(row?.cnt ?? 0) > 0;
  } finally {
    db.close();
  }
}

export function pruneDreamSimEntries(
  options?: {
    retentionDays?: number;
    nowMs?: number;
    dbPath?: string;
  },
): SimPruneResult {
  const retentionDays = options?.retentionDays ?? DEFAULT_SIM_RETENTION_DAYS;
  const nowMs = options?.nowMs ?? Date.now();
  const cutoffIso = new Date(nowMs - retentionDays * 24 * 60 * 60 * 1000).toISOString();

  const db = openDreamSimDb(options?.dbPath);
  try {
    const del = db
      .prepare('DELETE FROM dream_sim_entries WHERE created_at < ?')
      .run(cutoffIso);
    const pruneCandidates = db
      .prepare(
        `SELECT * FROM dream_sim_entries
         WHERE outcome = 'accepted' AND (recurred_14d = 1 OR median_token_delta_pct > ?)
         ORDER BY created_at DESC, id DESC`,
      )
      .all(PRUNE_TOKEN_DELTA_THRESHOLD_PCT) as unknown as DreamSimEntryRow[];

    return {
      deleted_count: Number(del.changes ?? 0),
      retention_days: retentionDays,
      cutoff_iso: cutoffIso,
      prune_candidates: pruneCandidates,
    };
  } finally {
    db.close();
  }
}

export function getDreamSimStats(dbPath?: string): DreamSimStats {
  const resolved = resolveDreamSimDbPath(dbPath);
  const db = openDreamSimDb(resolved);
  try {
    const totals = db
      .prepare(
        `SELECT
          COUNT(*) as total,
          SUM(CASE WHEN outcome = 'accepted' THEN 1 ELSE 0 END) as accepted,
          SUM(CASE WHEN outcome = 'rejected' THEN 1 ELSE 0 END) as rejected,
          SUM(CASE WHEN outcome = 'reverted' THEN 1 ELSE 0 END) as reverted,
          SUM(CASE WHEN outcome = 'accepted' AND (recurred_14d = 1 OR median_token_delta_pct > ?) THEN 1 ELSE 0 END) as prune_candidates,
          MAX(created_at) as last_entry_at
        FROM dream_sim_entries`,
      )
      .get(PRUNE_TOKEN_DELTA_THRESHOLD_PCT) as {
      total?: number;
      accepted?: number;
      rejected?: number;
      reverted?: number;
      prune_candidates?: number;
      last_entry_at?: string | null;
    };

    const subs = db
      .prepare('SELECT DISTINCT subsystem FROM dream_sim_entries ORDER BY subsystem ASC')
      .all() as Array<{ subsystem: string }>;

    return {
      db_path: resolved,
      total_entries: Number(totals?.total ?? 0),
      accepted: Number(totals?.accepted ?? 0),
      rejected: Number(totals?.rejected ?? 0),
      reverted: Number(totals?.reverted ?? 0),
      prune_candidates: Number(totals?.prune_candidates ?? 0),
      active_subsystems: subs.map((s) => s.subsystem),
      last_entry_at: totals?.last_entry_at ?? null,
    };
  } finally {
    db.close();
  }
}
