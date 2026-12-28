import fs from 'fs';
import os from 'os';
import path from 'path';
import { resolveDesktopDir } from '@/app/lib/server/agent/policy';
import { scratchFolder } from '@/app/lib/server/claude/runs';
import { projectsRoot } from '@/app/lib/server/projects';

/**
 * Finding the folder someone means when they name it out loud.
 *
 * People say "it's called Open Chess Web, in my projects folder"; on disk it is
 * openchess-web, OpenChessWeb or open_chess_web, and speech recognition may
 * have heard "Open Jest Web". Asking for an exact path every time is the
 * wrong answer. This looks through the places code usually lives, compares
 * names with spacing, case and punctuation removed, and tolerates a misheard
 * word. Only folder names are read; nothing is opened or changed.
 */

export interface FolderMatch {
  path: string;
  name: string;
  /** 1 is the same name give or take spacing and punctuation; lower is a looser likeness. */
  score: number;
  /** Looks like source code: a repository, a package file, a src folder. */
  code: boolean;
}

const FILLER = new Set(['the', 'my', 'a', 'project', 'projects', 'folder', 'directory', 'code', 'repo', 'repository', 'called', 'named', 'in', 'on', 'for', 'source']);
const SKIP = new Set(['node_modules', 'Library', 'Applications', 'Music', 'Movies', 'Pictures', 'Public', 'dist', 'build', 'out', 'target', 'venv', '__pycache__']);
const CODE_MARKS = ['.git', 'package.json', 'pyproject.toml', 'requirements.txt', 'Cargo.toml', 'go.mod', 'platformio.ini', 'CMakeLists.txt', 'Makefile', 'index.html', 'src', 'app', 'pubspec.yaml', 'Gemfile'];
const MAX_DIRS = 6_000;

/** "Open Chess Web", "openchess-web" and "OpenChessWeb" all become "openchessweb". */
export function squash(s: string): string {
  return s
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !FILLER.has(w))
    .join('');
}

/** How alike two names are, by shared letter pairs. Forgiving of one wrong word. */
function likeness(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const pairs = (s: string) => {
    const m = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) m.set(s.slice(i, i + 2), (m.get(s.slice(i, i + 2)) ?? 0) + 1);
    return m;
  };
  const pa = pairs(a);
  const pb = pairs(b);
  let shared = 0;
  for (const [k, n] of pa) shared += Math.min(n, pb.get(k) ?? 0);
  return Math.min(0.97, (2 * shared) / (a.length - 1 + b.length - 1));
}

function looksLikeCode(dir: string): boolean {
  return CODE_MARKS.some((m) => fs.existsSync(path.join(dir, m)));
}

/** Where code tends to live, and how far down to look in each. */
function roots(extra: string[]): Array<{ dir: string; depth: number }> {
  const home = os.homedir();
  const list: Array<{ dir: string; depth: number }> = [
    ...extra.map((dir) => ({ dir, depth: 2 })),
    ...(process.platform === 'win32'
      ? [
          { dir: 'C:\\Projects', depth: 2 },
          { dir: 'C:\\Projects\\Aletheia Nexus', depth: 2 },
        ]
      : []),
    { dir: scratchFolder(), depth: 2 },
    { dir: projectsRoot(), depth: 2 },
    { dir: path.join(home, '.gemini', 'antigravity', 'scratch'), depth: 2 },
    { dir: resolveDesktopDir(), depth: 3 },
    { dir: path.join(home, 'Documents'), depth: 3 },
    ...['Projects', 'projects', 'Developer', 'Code', 'code', 'dev', 'src', 'repos', 'GitHub', 'git', 'workspace', 'Sites', 'Downloads'].map((n) => ({ dir: path.join(home, n), depth: 2 })),
    { dir: home, depth: 1 },
  ];
  const seen = new Set<string>();
  return list.filter(({ dir }) => {
    const normalized = path.resolve(dir).toLowerCase();
    if (seen.has(normalized)) return false;
    seen.add(normalized);
    try { return fs.statSync(dir).isDirectory(); } catch { return false; }
  });
}

/**
 * Folders whose name is, or sounds like, `wanted`. Best first. `near` are
 * extra places to look, such as the parent of a path that turned out wrong.
 */
export function locateFolders(wanted: string, near: string[] = []): FolderMatch[] {
  const want = squash(wanted);
  if (want.length < 2) return [];
  const found = new Map<string, FolderMatch>();
  let scanned = 0;

  const walk = (dir: string, depth: number) => {
    if (depth <= 0 || scanned > MAX_DIRS) return;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || SKIP.has(entry.name)) continue;
      scanned++;
      const full = path.join(dir, entry.name);
      const score = likeness(want, squash(entry.name));
      if (score >= 0.5 && !found.has(full)) found.set(full, { path: full, name: entry.name, score, code: looksLikeCode(full) });
      // No need to look inside a project for another project of the same name.
      if (score < 0.999) walk(full, depth - 1);
    }
  };
  for (const { dir, depth } of roots(near)) walk(dir, depth);

  return [...found.values()]
    .sort((a, b) => (b.score + (b.code ? 0.05 : 0)) - (a.score + (a.code ? 0.05 : 0)) || a.path.length - b.path.length)
    .slice(0, 6);
}

/** The one folder that is clearly meant, when there is one. */
export function pickFolder(matches: FolderMatch[]): FolderMatch | null {
  const [best, next] = matches;
  if (!best) return null;
  const exact = matches.filter((m) => m.score >= 0.999);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) {
    const code = exact.filter((m) => m.code);
    if (code.length === 1) return code[0];
    const pool = code.length > 1 ? code : exact;
    const priorityPrefixes = [
      ...(process.platform === 'win32' ? ['c:\\projects\\'] : []),
      path.resolve(scratchFolder()).toLowerCase(),
      path.resolve(projectsRoot()).toLowerCase(),
    ];
    for (const prefix of priorityPrefixes) {
      const hit = pool.find((m) => path.resolve(m.path).toLowerCase().startsWith(prefix));
      if (hit) return hit;
    }
    return [...pool].sort((a, b) => a.path.length - b.path.length)[0] ?? null;
  }
  // A near miss (one misheard word) is taken only when it is code and nothing else comes close.
  if (best.score >= 0.7 && best.code && (!next || best.score - next.score >= 0.12)) return best;
  return null;
}
