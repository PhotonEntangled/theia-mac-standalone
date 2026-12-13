/**
 * Morning Wake-Up Brief reader & refresher for THEIA Nerve.
 * Reads /srv/aletheia/data/morning-brief-latest.json (or dated archives under
 * /srv/aletheia/briefings/morning-YYYY-MM-DD.json) and can invoke
 * /srv/aletheia/ingest/morning_brief.py on demand.
 * @module
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const DEFAULT_MORNING_BRIEF_LATEST_PATH =
  process.env.ALETHEIA_MORNING_BRIEF_PATH || '/srv/aletheia/data/morning-brief-latest.json';
export const DEFAULT_MORNING_BRIEF_ARCHIVE_DIR =
  process.env.ALETHEIA_BRIEFINGS_DIR || '/srv/aletheia/briefings';
export const DEFAULT_MORNING_BRIEF_SCRIPT =
  process.env.ALETHEIA_MORNING_BRIEF_SCRIPT || '/srv/aletheia/ingest/morning_brief.py';
export const DEFAULT_INGEST_PYTHON_BIN =
  process.env.ALETHEIA_INGEST_PYTHON || '/srv/aletheia/ingest/.venv/bin/python';

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface MorningBriefLead {
  id: number;
  businessName: string;
  trade: string;
  suburb: string;
  website: string;
  phone: string;
  email: string;
  contactName: string;
  score: number;
  painSignal: string;
  opener: string;
  status: string;
  stagedForDate?: string | null;
}

export interface MorningBriefPayload {
  version: number;
  dateKey: string;
  dateLabel: string;
  isSunday: boolean;
  generatedAt: string;
  synthesizedBy: string;
  usage?: Record<string, unknown> | null;
  synthesis: {
    headline: string;
    executiveSummary: string;
    topPriorities: string[];
    tradiesFocus: string;
    journalCarryover: string;
    opsHealthLine: string;
    spokenBrief: string;
  };
  todos: {
    openCount: number;
    completedCount: number;
    topOpen: Array<{
      id: string;
      title: string;
      priority: string;
      dueDate?: string | null;
      notes?: string;
    }>;
  };
  journal: {
    yesterdayDate: string;
    yesterdayCount: number;
    totalEntries: number;
    recentEntries: Array<{
      id: string;
      dateKey: string;
      timeLabel: string;
      title: string;
      mood?: string | null;
      tags?: string[];
      excerpt?: string;
    }>;
    unresolvedActionItems: string[];
  };
  tradieLeads: {
    available: boolean;
    totalCount: number;
    uncalledCount: number;
    topLeads: MorningBriefLead[];
  };
  opsQueue: {
    pendingStopBriefingsCount: number;
    totalStopBriefingsCount: number;
    dreamConsolidationsCount: number;
    pendingDreamConsolidationsCount: number;
    dreamUpdatedAt?: string | null;
    dreamAuditSummary?: string;
  };
  health: {
    kurzgesagt: {
      available: boolean;
      pipelineReady: boolean;
      outArtifactsCount: number;
    };
    server: {
      loadAvg1m: number;
      loadAvg5m: number;
      memoryUsedPct: number;
      memoryAvailableGb: number;
      diskUsedPct: number;
      diskFreeGb: number;
      uptimeHours: number;
      services: Record<string, string>;
    };
    spend: {
      date?: string | null;
      dailySpentUsd: number;
      dailyCapUsd: number;
      callCount: number;
    };
  };
  artifacts?: {
    latestJson?: string;
    archiveJson?: string;
    obsidianNote?: string;
    vaultRelativePath?: string;
  };
  ntfy?: {
    sent?: boolean;
    skipped?: boolean;
    reason?: string;
    statusCode?: number;
    error?: string;
  };
}

export interface ReadMorningBriefOptions {
  date?: string;
  latestPath?: string;
  archiveDir?: string;
}

export interface ReadMorningBriefResult {
  available: boolean;
  sourcePath: string;
  brief: MorningBriefPayload | null;
}

export function validateMorningBriefDate(dateKey: string): string {
  const cleaned = dateKey.trim();
  if (!DATE_KEY_RE.test(cleaned)) {
    throw new Error('date must be in YYYY-MM-DD format');
  }
  return cleaned;
}

export function readMorningBrief(options: ReadMorningBriefOptions = {}): ReadMorningBriefResult {
  const latestPath = options.latestPath || DEFAULT_MORNING_BRIEF_LATEST_PATH;
  const archiveDir = options.archiveDir || DEFAULT_MORNING_BRIEF_ARCHIVE_DIR;
  let targetPath = latestPath;

  if (options.date && options.date.trim()) {
    const validDate = validateMorningBriefDate(options.date);
    targetPath = path.join(archiveDir, `morning-${validDate}.json`);
  }

  try {
    if (!fs.existsSync(targetPath)) {
      return { available: false, sourcePath: targetPath, brief: null };
    }
    const raw = fs.readFileSync(targetPath, 'utf-8');
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { available: false, sourcePath: targetPath, brief: null };
    }
    return {
      available: true,
      sourcePath: targetPath,
      brief: parsed as MorningBriefPayload,
    };
  } catch {
    return { available: false, sourcePath: targetPath, brief: null };
  }
}

export interface RefreshMorningBriefOptions {
  notify?: boolean;
  date?: string;
  pythonBin?: string;
  scriptPath?: string;
  latestPath?: string;
  archiveDir?: string;
  timeoutMs?: number;
}

export async function refreshMorningBrief(
  options: RefreshMorningBriefOptions = {},
): Promise<ReadMorningBriefResult> {
  const pythonBin = options.pythonBin || DEFAULT_INGEST_PYTHON_BIN;
  const scriptPath = options.scriptPath || DEFAULT_MORNING_BRIEF_SCRIPT;
  const args = [scriptPath];
  if (!options.notify) {
    args.push('--no-ntfy');
  }
  if (options.date && options.date.trim()) {
    args.push('--date', validateMorningBriefDate(options.date));
  }

  await execFileAsync(pythonBin, args, {
    timeout: options.timeoutMs ?? 60_000,
    maxBuffer: 2 * 1024 * 1024,
  });

  return readMorningBrief({
    date: options.date,
    latestPath: options.latestPath,
    archiveDir: options.archiveDir,
  });
}