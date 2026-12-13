import fs from 'fs';
import os from 'os';
import path from 'path';

const EXTS = new Set(['.nc', '.gcode', '.tap', '.ngc']);
const IGNORE = new Set([
  'nc', 'file', 'files', 'gcode', 'tap', 'ngc', 'the', 'my', 'in', 'on', 'a', 'an',
  'from', 'downloads', 'download', 'desktop', 'documents', 'folder',
]);

function tokensOf(query: string): string[] {
  return query
    .toLowerCase()
    .replace(/\.(nc|gcode|tap|ngc)$/i, '')
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 1 && !IGNORE.has(token));
}

function walk(dir: string, depth: number, out: string[]) {
  if (depth < 0 || out.length > 500) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, depth - 1, out);
    else if (EXTS.has(path.extname(entry.name).toLowerCase())) out.push(full);
  }
}

/** An NC program under the user's home folder, matched by the words they said. */
export function findNcFile(query: string): string | null {
  const home = os.homedir();
  const trimmed = query.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('/') || /^[A-Za-z]:[\\/]/.test(trimmed)) {
    const abs = path.resolve(trimmed);
    const ext = path.extname(abs).toLowerCase();
    if (
      (abs === home || abs.startsWith(home + path.sep)) &&
      EXTS.has(ext) &&
      fs.existsSync(abs) &&
      fs.statSync(abs).isFile()
    ) {
      return abs;
    }
    return null;
  }

  const tokens = tokensOf(trimmed);
  if (tokens.length === 0) return null;
  const want = tokens.join('');

  const files: string[] = [];
  for (const folder of ['Downloads', 'Desktop', 'Documents']) {
    walk(path.join(home, folder), 2, files);
  }

  let best: { file: string; score: number } | null = null;
  for (const file of files) {
    const stem = path.basename(file, path.extname(file)).toLowerCase().replace(/[^a-z0-9]/g, '');
    let score = 0;
    if (stem === want) score += 100;
    else if (stem.includes(want)) score += 40;
    else {
      for (const token of tokens) if (stem.includes(token)) score += 10;
    }
    if (score === 0) continue;
    if (file.includes(`${path.sep}Downloads${path.sep}`)) score += 2;
    if (!best || score > best.score) best = { file, score };
  }
  return best && best.score >= 10 ? best.file : null;
}
