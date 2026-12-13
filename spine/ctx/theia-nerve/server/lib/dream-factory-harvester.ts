/**
 * Dream Factory ZTE — Stage 1: 0-Token Deterministic Harvester.
 *
 * Pure TypeScript anomaly collector with $0.00 LLM cost:
 * - Scans trailing 24h of theia-dev.jsonl, dlq.json, dream-usage.jsonl, and optional test/harness failures.
 * - Computes deterministic anomaly_fingerprint = sha256(subsystem + normalized_error + code).
 * - Deduplicates against recent git log subjects, dream-consolidations.json, and 7-day SIM cooldowns.
 * - Clean-night short-circuit: exits COMPLETED_NOOP ($0.00) when 0 qualifying anomalies survive.
 *
 * @module
 */

import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { hasRecentFailedMechanism } from './dream-factory-sim.js';

export type AnomalySeverity = 'critical' | 'high' | 'medium' | 'low';

export interface HarvestedAnomaly {
  fingerprint: string;
  subsystem: string;
  severity: AnomalySeverity;
  source: 'theia-dev' | 'dlq' | 'dream-usage' | 'harness-test';
  code: string;
  summary: string;
  evidence_refs: string[];
  suggested_files: string[];
  occurrences: number;
  last_seen_at: string;
}

export interface HarvestOptions {
  devLogPath?: string;
  dlqPath?: string;
  dreamUsageLogPath?: string;
  consolidationsPath?: string;
  simDbPath?: string;
  repoDir?: string;
  windowHours?: number;
  maxCandidates?: number;
  nowMs?: number;
  skipGitDedupe?: boolean;
  extraFailures?: Array<{
    subsystem: string;
    severity?: AnomalySeverity;
    code: string;
    summary: string;
    evidence_ref?: string;
    suggested_files?: string[];
    timestamp?: string;
  }>;
}

export interface HarvestResult {
  status: 'COMPLETED_NOOP' | 'CANDIDATES_FOUND';
  spend_usd: 0;
  llm_calls: 0;
  scanned_events: number;
  deduped_count: number;
  anomalies: HarvestedAnomaly[];
  harvested_at: string;
}

const DEFAULT_DEV_LOG_PATH = '/srv/aletheia/logs/theia-dev.jsonl';
const DEFAULT_DLQ_PATH = '/srv/aletheia/data/dlq.json';
const DEFAULT_DREAM_USAGE_PATH = '/srv/aletheia/logs/dream-usage.jsonl';
const DEFAULT_CONSOLIDATIONS_PATH = '/srv/aletheia/data/dream-consolidations.json';

function normalizeSignature(input: string): string {
  return String(input || '')
    .toLowerCase()
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<uuid>')
    .replace(/\b\d{4}-\d{2}-\d{2}t\d{2}:\d{2}:\d{2}(\.\d+)?z\b/g, '<iso>')
    .replace(/\b\d{5,}\b/g, '<num>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
}

export function computeAnomalyFingerprint(
  subsystem: string,
  errorSignature: string,
  code: string,
): string {
  const payload = `${subsystem.trim().toLowerCase()}|${code.trim().toLowerCase()}|${normalizeSignature(errorSignature)}`;
  return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 16);
}

function inferSubsystemFromEvent(eventName: string, message: string): {
  subsystem: string;
  suggestedFiles: string[];
} {
  const hay = `${eventName} ${message}`.toLowerCase();
  if (hay.includes('vault') || hay.includes('graph') || hay.includes('wikilink')) {
    return { subsystem: 'vault-code-graph', suggestedFiles: ['server/lib/aletheia-vault-index.ts'] };
  }
  if (hay.includes('loop') || hay.includes('storm') || hay.includes('bail_out')) {
    return { subsystem: 'server-telemetry', suggestedFiles: ['server/lib/aletheia-loop-detector.ts'] };
  }
  if (hay.includes('budget') || hay.includes('dlq') || hay.includes('spend') || hay.includes('openrouter')) {
    return { subsystem: 'server-telemetry', suggestedFiles: ['server/lib/aletheia-fault-tolerance.ts'] };
  }
  if (hay.includes('ui') || hay.includes('react') || hay.includes('vite') || hay.includes('render')) {
    return { subsystem: 'ui-components', suggestedFiles: ['src/features/harness/HarnessView.tsx'] };
  }
  if (hay.includes('skill') || hay.includes('prompt')) {
    return { subsystem: 'skill-cookbooks', suggestedFiles: ['server/lib/aletheia-prompt-assembly.ts'] };
  }
  return { subsystem: 'server-routes-non-auth', suggestedFiles: ['server/routes/aletheia-api.ts'] };
}

function readRecentGitSubjects(repoDir?: string): string {
  if (!repoDir || !fs.existsSync(repoDir)) return '';
  try {
    return execFileSync('git', ['-C', repoDir, 'log', '-n', '100', '--format=%s'], {
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).toLowerCase();
  } catch {
    return '';
  }
}

function readConsolidationText(consolidationsPath: string): string {
  try {
    if (!fs.existsSync(consolidationsPath)) return '';
    const raw = JSON.parse(fs.readFileSync(consolidationsPath, 'utf8')) as {
      proposals?: Array<{ id?: string; title?: string; summary?: string; status?: string }>;
    };
    const proposals = Array.isArray(raw.proposals) ? raw.proposals : [];
    return proposals
      .filter((p) => p.status === 'AI_PROPOSED' || p.status === 'DISMISSED' || p.status === 'STAGED_BRIEFING')
      .map((p) => `${p.id || ''} ${p.title || ''} ${p.summary || ''}`)
      .join(' ')
      .toLowerCase();
  } catch {
    return '';
  }
}

function parseTimestampMs(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

export function harvestAnomalies(options: HarvestOptions = {}): HarvestResult {
  const nowMs = options.nowMs ?? Date.now();
  const windowHours = options.windowHours ?? 24;
  const maxCandidates = Math.max(1, Math.min(options.maxCandidates ?? 2, 10));
  const cutoffMs = nowMs - windowHours * 60 * 60 * 1000;

  const devLogPath = options.devLogPath ?? process.env.THEIA_DEV_LOG_PATH ?? DEFAULT_DEV_LOG_PATH;
  const dlqPath = options.dlqPath ?? process.env.ALETHEIA_DLQ_PATH ?? DEFAULT_DLQ_PATH;
  const dreamUsagePath =
    options.dreamUsageLogPath ?? process.env.ALETHEIA_DREAM_USAGE_LOG_PATH ?? DEFAULT_DREAM_USAGE_PATH;
  const consolidationsPath =
    options.consolidationsPath ?? process.env.ALETHEIA_CONSOLIDATIONS_PATH ?? DEFAULT_CONSOLIDATIONS_PATH;

  let scannedEvents = 0;
  const grouped = new Map<string, HarvestedAnomaly>();

  const addCandidate = (entry: {
    subsystem: string;
    severity: AnomalySeverity;
    source: HarvestedAnomaly['source'];
    code: string;
    summary: string;
    evidenceRef: string;
    suggestedFiles: string[];
    timestampIso: string;
  }) => {
    const fp = computeAnomalyFingerprint(entry.subsystem, entry.summary, entry.code);
    const existing = grouped.get(fp);
    if (existing) {
      existing.occurrences += 1;
      if (entry.timestampIso > existing.last_seen_at) {
        existing.last_seen_at = entry.timestampIso;
      }
      if (existing.evidence_refs.length < 5 && !existing.evidence_refs.includes(entry.evidenceRef)) {
        existing.evidence_refs.push(entry.evidenceRef);
      }
      return;
    }
    grouped.set(fp, {
      fingerprint: fp,
      subsystem: entry.subsystem,
      severity: entry.severity,
      source: entry.source,
      code: entry.code,
      summary: entry.summary.slice(0, 240),
      evidence_refs: [entry.evidenceRef],
      suggested_files: entry.suggestedFiles.slice(0, 4),
      occurrences: 1,
      last_seen_at: entry.timestampIso,
    });
  };

  // 1. Scan theia-dev.jsonl for runtime/harness anomalies
  if (fs.existsSync(devLogPath)) {
    const lines = fs.readFileSync(devLogPath, 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]?.trim();
      if (!line) continue;
      scannedEvents += 1;
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      const tsMs = parseTimestampMs(parsed.timestamp ?? parsed.ts ?? parsed.createdAt);
      if (tsMs !== null && tsMs < cutoffMs) continue;

      const eventName = String(parsed.event ?? parsed.type ?? '');
      const level = String(parsed.level ?? '').toLowerCase();
      const statusCode = Number(parsed.status ?? parsed.statusCode ?? 0);
      const errMsg = String(parsed.error ?? parsed.message ?? parsed.reason ?? '');
      const isFailure =
        level === 'error' ||
        level === 'fatal' ||
        statusCode >= 500 ||
        /uncaught|fatal|storm_breaker|loop_escalat|bail_out|budget_cap_exceeded|empty_turn|error/i.test(
          eventName,
        );
      if (!isFailure) continue;

      const inferred = inferSubsystemFromEvent(eventName, errMsg);
      const code = statusCode >= 500 ? `HTTP_${statusCode}` : eventName || 'RUNTIME_ERROR';
      const summary = errMsg || eventName || 'Unhandled runtime anomaly';
      addCandidate({
        subsystem: inferred.subsystem,
        severity: statusCode >= 500 || level === 'fatal' ? 'high' : 'medium',
        source: 'theia-dev',
        code,
        summary,
        evidenceRef: `${devLogPath}:L${i + 1}`,
        suggestedFiles: inferred.suggestedFiles,
        timestampIso: new Date(tsMs ?? nowMs).toISOString(),
      });
    }
  }

  // 2. Scan dlq.json for active dead-letter items
  if (fs.existsSync(dlqPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(dlqPath, 'utf8')) as {
        items?: Array<{
          id?: string;
          stepId?: string;
          workerLabel?: string;
          error?: string;
          status?: string;
          updatedAt?: string;
          createdAt?: string;
        }>;
      };
      const items = Array.isArray(raw.items) ? raw.items : [];
      for (const item of items) {
        scannedEvents += 1;
        if (item.status !== 'dead_letter') continue;
        const tsMs = parseTimestampMs(item.updatedAt ?? item.createdAt);
        if (tsMs !== null && tsMs < cutoffMs) continue;
        const msg = String(item.error || 'Dead-letter task failure');
        const inferred = inferSubsystemFromEvent(String(item.workerLabel || ''), msg);
        addCandidate({
          subsystem: inferred.subsystem,
          severity: 'high',
          source: 'dlq',
          code: 'DEAD_LETTER',
          summary: `[${item.workerLabel || 'worker'}] ${msg}`,
          evidenceRef: `dlq:${item.id || item.stepId || 'unknown'}`,
          suggestedFiles: inferred.suggestedFiles,
          timestampIso: new Date(tsMs ?? nowMs).toISOString(),
        });
      }
    } catch {
      // ignore malformed dlq
    }
  }

  // 3. Scan dream-usage.jsonl for failed dream runs
  if (fs.existsSync(dreamUsagePath)) {
    const lines = fs.readFileSync(dreamUsagePath, 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]?.trim();
      if (!line) continue;
      scannedEvents += 1;
      try {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        const tsMs = parseTimestampMs(parsed.timestamp);
        if (tsMs !== null && tsMs < cutoffMs) continue;
        if (parsed.ok === false || typeof parsed.error === 'string') {
          addCandidate({
            subsystem: 'server-telemetry',
            severity: 'medium',
            source: 'dream-usage',
            code: 'DREAM_RUN_ERROR',
            summary: String(parsed.error || 'Dream usage run failed'),
            evidenceRef: `${dreamUsagePath}:L${i + 1}`,
            suggestedFiles: ['server/lib/dream-consolidations.ts'],
            timestampIso: new Date(tsMs ?? nowMs).toISOString(),
          });
        }
      } catch {
        continue;
      }
    }
  }

  // 4. Optional injected harness/test failures
  for (let i = 0; i < (options.extraFailures ?? []).length; i += 1) {
    const f = options.extraFailures![i];
    scannedEvents += 1;
    addCandidate({
      subsystem: f.subsystem,
      severity: f.severity ?? 'high',
      source: 'harness-test',
      code: f.code,
      summary: f.summary,
      evidenceRef: f.evidence_ref ?? `harness-test:#${i + 1}`,
      suggestedFiles: f.suggested_files ?? ['server/lib/aletheia-harness.ts'],
      timestampIso: f.timestamp ?? new Date(nowMs).toISOString(),
    });
  }

  // 5. Deduplicate against git log, consolidations, and SIM cooldowns
  const gitSubjects = options.skipGitDedupe ? '' : readRecentGitSubjects(options.repoDir);
  const consolidationText = readConsolidationText(consolidationsPath);

  const severityRank: Record<AnomalySeverity, number> = {
    critical: 4,
    high: 3,
    medium: 2,
    low: 1,
  };

  let dedupedCount = 0;
  const surviving: HarvestedAnomaly[] = [];
  for (const anomaly of grouped.values()) {
    const fpLower = anomaly.fingerprint.toLowerCase();
    if (gitSubjects && gitSubjects.includes(fpLower)) {
      dedupedCount += 1;
      continue;
    }
    if (consolidationText && consolidationText.includes(fpLower)) {
      dedupedCount += 1;
      continue;
    }
    if (hasRecentFailedMechanism(anomaly.fingerprint, 7, nowMs, options.simDbPath)) {
      dedupedCount += 1;
      continue;
    }
    surviving.push(anomaly);
  }

  surviving.sort((a, b) => {
    const sevDiff = severityRank[b.severity] - severityRank[a.severity];
    if (sevDiff !== 0) return sevDiff;
    return b.occurrences - a.occurrences;
  });

  const selected = surviving.slice(0, maxCandidates);
  return {
    status: selected.length === 0 ? 'COMPLETED_NOOP' : 'CANDIDATES_FOUND',
    spend_usd: 0,
    llm_calls: 0,
    scanned_events: scannedEvents,
    deduped_count: dedupedCount,
    anomalies: selected,
    harvested_at: new Date(nowMs).toISOString(),
  };
}
