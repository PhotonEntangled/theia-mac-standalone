/**
 * Scoped filesystem jail and workspace path helpers for THEIA durable-pi Kanban workers.
 *
 * Mirrors the durable-pi `aletheia-scoped-fs` extension policy so path-jail rules are
 * enforced consistently on both the dispatcher side (worktree / artifact path resolution)
 * and the durable-pi worker tool side (`read_file`, `write_file`, `list_dir`, `exec`).
 */

import fs from 'node:fs';
import path from 'node:path';

/** Live nerve checkout. Readable from the jail so a worker can cite the server contract. Writes are rejected. */
export const NERVE_CONTRACT_ROOT = '/srv/aletheia/stack/theia-nerve';

export const VAULT_READ_ONLY_ROOT = process.env.ALETHEIA_VAULT_DIR?.trim() || '/srv/aletheia/vault/ALETHEIORAMA';

export const READ_ONLY_WORKER_FS_ROOTS = [NERVE_CONTRACT_ROOT, VAULT_READ_ONLY_ROOT] as const;

export const DEFAULT_WORKER_FS_ROOTS = [
  '/srv/aletheia/worktrees',
  '/srv/aletheia/data/kanban-artifacts',
  NERVE_CONTRACT_ROOT,
  VAULT_READ_ONLY_ROOT,
] as const;

export const SCOPED_WORKER_FS_TOOLS = ['read_file', 'write_file', 'list_dir', 'exec', 'web_search', 'fetch_url'] as const;

const FORBIDDEN_SYSTEM_PREFIXES = ['/etc', '/proc', '/sys', '/dev', '/root'] as const;

const FORBIDDEN_SEGMENT_RE =
  /^(?:\.env(?:\..+)?|.*\.env(?:\..+)?|\.ssh|id_rsa(?:\.pub)?|id_ed25519(?:\.pub)?|.*\.(?:pem|key|p12|pfx)|archive-secrets|vapid-keys\.json|push-subscriptions\.json|dpi-backend\.env)$/i;

export class WorkerFsJailError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'WorkerFsJailError';
    this.code = code;
  }
}

export interface WorkerFsJailOptions {
  allowedRoots?: readonly string[];
  readOnlyRoots?: readonly string[];
  defaultRoot?: string;
}

export interface ResolvedWorkerPath {
  canonicalPath: string;
  matchedRoot: string;
  readOnly: boolean;
}

function canonicalizeRoot(rootPath: string): string {
  const abs = path.resolve(rootPath);
  if (fs.existsSync(abs)) {
    try {
      return fs.realpathSync(abs);
    } catch {
      return abs;
    }
  }
  return abs;
}

function isWithinRoot(candidate: string, canonicalRoot: string): boolean {
  if (candidate === canonicalRoot) return true;
  const prefix = canonicalRoot.endsWith(path.sep) ? canonicalRoot : `${canonicalRoot}${path.sep}`;
  return candidate.startsWith(prefix);
}

function assertNotForbiddenPath(targetPath: string): void {
  const normalized = targetPath.replace(/\\/g, '/');
  for (const prefix of FORBIDDEN_SYSTEM_PREFIXES) {
    if (normalized === prefix || normalized.startsWith(`${prefix}/`)) {
      throw new WorkerFsJailError('FORBIDDEN_PATH', `Access denied to system path: ${targetPath}`);
    }
  }
  const segments = normalized.split('/').filter(Boolean);
  for (const seg of segments) {
    if (FORBIDDEN_SEGMENT_RE.test(seg)) {
      throw new WorkerFsJailError('FORBIDDEN_SECRET_PATH', `Access denied to secret/env path segment: ${seg}`);
    }
  }
}

/**
 * Canonicalizes and validates a path against the allowed Kanban worker workspace roots.
 * Hard-denies `..` traversal, symlinks escaping the jail, `.env`, `/etc`, and secret files.
 * The nerve contract root is allowed and marked read-only.
 */
export function resolveScopedWorkerPath(
  inputPath: string,
  options: WorkerFsJailOptions = {},
): ResolvedWorkerPath {
  if (typeof inputPath !== 'string' || !inputPath.trim()) {
    throw new WorkerFsJailError('INVALID_PATH', 'Path must be a non-empty string.');
  }
  if (inputPath.includes('\0')) {
    throw new WorkerFsJailError('INVALID_PATH', 'Path must not contain null bytes.');
  }

  const raw = inputPath.trim();
  const rawSegments = raw.split(/[\\/]+/);
  if (rawSegments.includes('..')) {
    throw new WorkerFsJailError('PATH_TRAVERSAL_DENIED', `Path traversal ('..') is forbidden: ${raw}`);
  }

  const usingDefaultRoots = !options.allowedRoots || options.allowedRoots.length === 0;
  const rawRoots = usingDefaultRoots ? DEFAULT_WORKER_FS_ROOTS : options.allowedRoots!;
  const canonicalRoots = rawRoots.map(canonicalizeRoot);
  const readOnlySource = options.readOnlyRoots
    ?? (usingDefaultRoots ? READ_ONLY_WORKER_FS_ROOTS : []);
  const canonicalReadOnly = new Set(readOnlySource.map(canonicalizeRoot));
  const defaultRoot = canonicalizeRoot(options.defaultRoot ?? rawRoots[0]!);

  const absTarget = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(defaultRoot, raw);
  assertNotForbiddenPath(absTarget);

  const trailingSegments: string[] = [];
  let cursor = absTarget;
  while (true) {
    let exists = false;
    try {
      fs.lstatSync(cursor);
      exists = true;
    } catch {
      exists = false;
    }
    if (exists) {
      let realAncestor: string;
      try {
        realAncestor = fs.realpathSync(cursor);
      } catch {
        throw new WorkerFsJailError('SYMLINK_ESCAPE_DENIED', `Broken or unreadable symlink denied: ${cursor}`);
      }
      const canonicalPath =
        trailingSegments.length > 0 ? path.join(realAncestor, ...trailingSegments.reverse()) : realAncestor;
      assertNotForbiddenPath(canonicalPath);
      const matchedRoot = canonicalRoots.find((r) => isWithinRoot(canonicalPath, r));
      if (!matchedRoot) {
        throw new WorkerFsJailError(
          'OUTSIDE_WORKSPACE_JAIL',
          `Path '${raw}' resolves outside allowed workspaces (${canonicalRoots.join(', ')}).`,
        );
      }
      return { canonicalPath, matchedRoot, readOnly: canonicalReadOnly.has(matchedRoot) };
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      throw new WorkerFsJailError(
        'OUTSIDE_WORKSPACE_JAIL',
        `Path '${raw}' has no existing ancestor inside allowed workspaces.`,
      );
    }
    trailingSegments.push(cursor.slice(parent.endsWith(path.sep) ? parent.length : parent.length + 1));
    cursor = parent;
  }
}

export function sanitizeWorkspaceSlug(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || 'task'
  );
}

export function buildTaskWorkspaceDirs(
  taskId: string,
  podId?: string,
  roots: readonly string[] = DEFAULT_WORKER_FS_ROOTS,
): { worktreeDir: string; artifactDir: string } {
  const worktreeRoot = roots[0] ?? DEFAULT_WORKER_FS_ROOTS[0];
  const artifactRoot = roots[1] ?? DEFAULT_WORKER_FS_ROOTS[1];
  const scopeSlug = sanitizeWorkspaceSlug(podId || taskId);
  const taskSlug = sanitizeWorkspaceSlug(taskId);
  return {
    worktreeDir: path.posix.join(worktreeRoot.replace(/\\/g, '/'), scopeSlug),
    artifactDir: path.posix.join(artifactRoot.replace(/\\/g, '/'), scopeSlug, taskSlug),
  };
}
