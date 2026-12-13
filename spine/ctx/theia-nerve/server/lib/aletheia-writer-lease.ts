/**
 * Aletheia Atomic Single-Writer CWD Lease (O-06)
 *
 * Enforces maxConcurrentWriteEnabledChildren = 1 per canonical target directory/repo
 * using POSIX atomic exclusive file creation (O_CREAT | O_EXCL via fs.openSync(..., "wx")).
 *
 * Read-only tasks (deep_research, audit, fast_extraction) overlap freely without a lease.
 * Write-enabled tasks (coding_factory, media_ingest) acquire the CWD writer lease before
 * starting and release it in a finally block on completion, or fail fast with HTTP 409
 * WRITER_LEASE_CONFLICT.
 *
 * @module
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const MAX_CONCURRENT_WRITE_ENABLED_CHILDREN = 1;
export const DEFAULT_WRITER_LEASE_TTL_MS = 30 * 60 * 1000;

export const WRITE_ENABLED_TASK_TYPES = new Set<string>([
  'coding_factory',
  'media_ingest',
]);

export const READ_ONLY_TASK_TYPES = new Set<string>([
  'deep_research',
  'audit',
  'fast_extraction',
]);

export function isWriteEnabledTaskType(taskType?: string | null): boolean {
  if (!taskType) return false;
  return WRITE_ENABLED_TASK_TYPES.has(taskType.trim().toLowerCase());
}

export interface WriterLeaseRecord {
  cwd: string;
  ownerId: string;
  taskTitle: string;
  acquiredAt: number;
  expiresAt: number;
  ttlMs: number;
}

export interface WriterLeaseConflict {
  cwd: string;
  ownerId: string;
  taskTitle: string;
  acquiredAt: number;
  expiresAt: number;
}

export type AcquireWriterLeaseResult =
  | { acquired: true; lease: WriterLeaseRecord; reentrant?: boolean }
  | {
      acquired: false;
      statusCode: 409;
      code: 'WRITER_LEASE_CONFLICT';
      conflict: WriterLeaseConflict;
    };

export class WriterLeaseConflictError extends Error {
  readonly statusCode = 409;
  readonly code = 'WRITER_LEASE_CONFLICT';
  readonly conflict: WriterLeaseConflict;

  constructor(conflict: WriterLeaseConflict) {
    super(
      `HTTP 409 WRITER_LEASE_CONFLICT: CWD '${conflict.cwd}' is already locked by '${conflict.ownerId}' (${conflict.taskTitle}) until ${new Date(conflict.expiresAt).toISOString()}.`,
    );
    this.name = 'WriterLeaseConflictError';
    this.conflict = conflict;
  }
}

export function getWriterLeaseDir(): string {
  return process.env.ALETHEIA_WRITER_LEASE_DIR || '/srv/aletheia/data/writer-leases';
}

export function normalizeLeaseCwd(cwd: string): string {
  return path.resolve((cwd || '').trim() || '/srv/aletheia/worktrees');
}

function lockFilePathForCwd(cwd: string, leaseDir: string): string {
  const hash = crypto.createHash('sha256').update(cwd).digest('hex').slice(0, 24);
  return path.join(leaseDir, `${hash}.lock.json`);
}

function readLeaseFile(lockPath: string): WriterLeaseRecord | null {
  try {
    const raw = JSON.parse(fs.readFileSync(lockPath, 'utf-8')) as Partial<WriterLeaseRecord>;
    if (
      typeof raw?.cwd === 'string' &&
      typeof raw?.ownerId === 'string' &&
      typeof raw?.acquiredAt === 'number' &&
      typeof raw?.expiresAt === 'number'
    ) {
      return {
        cwd: raw.cwd,
        ownerId: raw.ownerId,
        taskTitle: typeof raw.taskTitle === 'string' ? raw.taskTitle : 'Untitled task',
        acquiredAt: raw.acquiredAt,
        expiresAt: raw.expiresAt,
        ttlMs: typeof raw.ttlMs === 'number' ? raw.ttlMs : Math.max(0, raw.expiresAt - raw.acquiredAt),
      };
    }
  } catch {
    // missing or corrupt
  }
  return null;
}

function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function acquireWriterLease(params: {
  cwd: string;
  ownerId: string;
  taskTitle: string;
  ttlMs?: number;
  leaseDir?: string;
  nowMs?: number;
}): AcquireWriterLeaseResult {
  const leaseDir = params.leaseDir || getWriterLeaseDir();
  ensureDir(leaseDir);

  const cwd = normalizeLeaseCwd(params.cwd);
  const ownerId = String(params.ownerId || '').trim();
  if (!ownerId) {
    throw new Error('ownerId is required to acquire a writer lease.');
  }
  const taskTitle = String(params.taskTitle || 'Untitled write task').trim().slice(0, 160);
  const ttlMs = typeof params.ttlMs === 'number' && params.ttlMs > 0 ? params.ttlMs : DEFAULT_WRITER_LEASE_TTL_MS;
  const now = typeof params.nowMs === 'number' ? params.nowMs : Date.now();
  const lockPath = lockFilePathForCwd(cwd, leaseDir);

  const record: WriterLeaseRecord = {
    cwd,
    ownerId,
    taskTitle,
    acquiredAt: now,
    expiresAt: now + ttlMs,
    ttlMs,
  };

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      // Atomic O_CREAT | O_EXCL lock acquisition
      const fd = fs.openSync(lockPath, 'wx', 0o640);
      try {
        fs.writeFileSync(fd, `${JSON.stringify(record, null, 2)}\n`, 'utf-8');
      } finally {
        fs.closeSync(fd);
      }
      return { acquired: true, lease: record };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'EEXIST') {
        throw err;
      }

      const existing = readLeaseFile(lockPath);
      if (!existing || existing.expiresAt <= now) {
        try {
          fs.unlinkSync(lockPath);
        } catch {
          // another contender may have unlinked it
        }
        continue;
      }

      if (existing.ownerId === ownerId) {
        const refreshed: WriterLeaseRecord = {
          ...existing,
          taskTitle,
          expiresAt: now + ttlMs,
          ttlMs,
        };
        const tmpPath = `${lockPath}.tmp-${process.pid}-${now}`;
        fs.writeFileSync(tmpPath, `${JSON.stringify(refreshed, null, 2)}\n`, 'utf-8');
        fs.renameSync(tmpPath, lockPath);
        return { acquired: true, lease: refreshed, reentrant: true };
      }

      return {
        acquired: false,
        statusCode: 409,
        code: 'WRITER_LEASE_CONFLICT',
        conflict: {
          cwd: existing.cwd,
          ownerId: existing.ownerId,
          taskTitle: existing.taskTitle,
          acquiredAt: existing.acquiredAt,
          expiresAt: existing.expiresAt,
        },
      };
    }
  }

  const latest = readLeaseFile(lockPath);
  return {
    acquired: false,
    statusCode: 409,
    code: 'WRITER_LEASE_CONFLICT',
    conflict: latest
      ? {
          cwd: latest.cwd,
          ownerId: latest.ownerId,
          taskTitle: latest.taskTitle,
          acquiredAt: latest.acquiredAt,
          expiresAt: latest.expiresAt,
        }
      : {
          cwd,
          ownerId: 'unknown',
          taskTitle: 'Concurrent writer',
          acquiredAt: now,
          expiresAt: now + ttlMs,
        },
  };
}

export function releaseWriterLease(params: {
  cwd: string;
  ownerId: string;
  leaseDir?: string;
  nowMs?: number;
}): { released: boolean; reason?: string } {
  const leaseDir = params.leaseDir || getWriterLeaseDir();
  const cwd = normalizeLeaseCwd(params.cwd);
  const ownerId = String(params.ownerId || '').trim();
  const now = typeof params.nowMs === 'number' ? params.nowMs : Date.now();
  const lockPath = lockFilePathForCwd(cwd, leaseDir);

  if (!fs.existsSync(lockPath)) {
    return { released: false, reason: 'not_found' };
  }

  const existing = readLeaseFile(lockPath);
  if (existing && existing.ownerId !== ownerId && existing.expiresAt > now) {
    return { released: false, reason: 'owner_mismatch' };
  }

  try {
    fs.unlinkSync(lockPath);
    return { released: true };
  } catch {
    return { released: false, reason: 'unlink_failed' };
  }
}

export function listWriterLeases(opts?: {
  leaseDir?: string;
  nowMs?: number;
}): {
  maxConcurrentWriteEnabledChildren: number;
  activeCount: number;
  prunedCount: number;
  leases: WriterLeaseRecord[];
} {
  const leaseDir = opts?.leaseDir || getWriterLeaseDir();
  const now = typeof opts?.nowMs === 'number' ? opts.nowMs : Date.now();

  if (!fs.existsSync(leaseDir)) {
    return {
      maxConcurrentWriteEnabledChildren: MAX_CONCURRENT_WRITE_ENABLED_CHILDREN,
      activeCount: 0,
      prunedCount: 0,
      leases: [],
    };
  }

  const entries = fs.readdirSync(leaseDir);
  const leases: WriterLeaseRecord[] = [];
  let prunedCount = 0;

  for (const name of entries) {
    if (!name.endsWith('.lock.json')) continue;
    const fullPath = path.join(leaseDir, name);
    const rec = readLeaseFile(fullPath);
    if (!rec || rec.expiresAt <= now) {
      try {
        fs.unlinkSync(fullPath);
        prunedCount += 1;
      } catch {
        // ignore
      }
      continue;
    }
    leases.push(rec);
  }

  leases.sort((a, b) => a.acquiredAt - b.acquiredAt);

  return {
    maxConcurrentWriteEnabledChildren: MAX_CONCURRENT_WRITE_ENABLED_CHILDREN,
    activeCount: leases.length,
    prunedCount,
    leases,
  };
}
