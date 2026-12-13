import fs from 'fs';

/**
 * Reading and writing the small JSON files Jarvis keeps its state in
 * (memories, settings, paired speakers, cameras).
 *
 * Two rules:
 *  - A write never leaves a half-written file. The new contents go to a
 *    temporary file beside the real one, are flushed to disk, and are then
 *    renamed over it, so a crash leaves either the old file or the new one.
 *  - A file that exists but cannot be read is not "empty". Reading it throws
 *    `DamagedStateFile`, so the caller cannot go on to save a near-empty copy
 *    over whatever is still in it.
 *
 * No path aliases, enums or JSX here: `tests/json-file.test.mjs` loads this
 * file directly.
 */

export class DamagedStateFile extends Error {
  file: string;

  constructor(file: string, reason: string) {
    super(`${file} could not be read (${reason}). It was left untouched.`);
    this.name = 'DamagedStateFile';
    this.file = file;
  }
}

function errorCode(err: unknown): string {
  return typeof err === 'object' && err !== null && 'code' in err
    ? String((err as { code?: unknown }).code)
    : '';
}

/**
 * Reads a JSON state file.
 *
 * Returns `fallback` only when there is nothing to lose: the file does not
 * exist, or it holds no characters at all. Anything else that cannot be read,
 * parsed or that fails `isValid` throws `DamagedStateFile`.
 */
export function readJsonFile<T>(
  file: string,
  fallback: T,
  isValid?: (value: unknown) => boolean,
): T {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf-8');
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return fallback;
    throw new DamagedStateFile(file, errorCode(err) || 'read failed');
  }

  if (text.trim() === '') return fallback;

  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new DamagedStateFile(file, 'not valid JSON');
  }
  if (isValid && !isValid(value)) {
    throw new DamagedStateFile(file, 'unexpected contents');
  }
  return value as T;
}

function pause(ms: number): void {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    // No shared memory here: retry at once instead.
  }
}

/** Windows refuses a rename while a scanner or another reader holds the file. */
const RENAME_RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

function renameOver(from: string, to: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      if (attempt >= 4 || !RENAME_RETRY_CODES.has(errorCode(err))) throw err;
      pause(25 * (attempt + 1));
    }
  }
}

/**
 * Writes `text` to `file` so that a crash part-way through cannot damage it.
 * Keeps the file's existing permissions unless `mode` is given.
 */
export function writeFileAtomic(file: string, text: string, mode?: number): void {
  let fileMode = mode;
  if (fileMode === undefined) {
    try {
      fileMode = fs.statSync(file).mode & 0o777;
    } catch {
      fileMode = 0o644;
    }
  }

  const tmp = `${file}.${process.pid}.${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}.tmp`;
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmp, 'w', fileMode);
    fs.writeFileSync(fd, text, 'utf-8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    renameOver(tmp, file);
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* already closed */ }
    }
    try { fs.unlinkSync(tmp); } catch { /* never created, or already renamed */ }
    throw err;
  }
}

export function writeJsonAtomic(
  file: string,
  value: unknown,
  options: { mode?: number; indent?: number } = {},
): void {
  writeFileAtomic(file, JSON.stringify(value, null, options.indent ?? 2), options.mode);
}

/** A plain `{...}` object: not null, not an array. */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Keys that must never be used to index a plain object taken from JSON:
 * reading them returns something from the prototype instead of stored data.
 */
export function isUnsafeKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}
