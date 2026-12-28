import path from 'path';

export function normalizeMemoryFileRef(ref: string): string {
  return ref.trim().replace(/^memory-files[\\/]/i, '').toLowerCase();
}

export function resolveStoredMemoryPath(rootDir: string, stored: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(stored) || stored.includes('..')) {
    throw new Error('bad stored name');
  }
  const base = path.resolve(rootDir);
  const resolved = path.resolve(base, stored);
  if (!resolved.startsWith(base + path.sep)) {
    throw new Error('bad stored name');
  }
  return resolved;
}
