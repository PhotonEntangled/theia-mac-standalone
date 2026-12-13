/**
 * Zero-Daemon SQLite Codebase Graph & Impact Analyzer
 *
 * - SQLite (node:sqlite WAL + FTS5) at /srv/aletheia/data/code-graph.sqlite
 * - Incremental SHA-256 diff scanning for TypeScript, JavaScript, and Python files
 * - Symbol extraction (exports, functions, classes, interfaces, types, Python defs)
 * - Import / re-export graph with provenance tags: EXTRACTED | INFERRED | AMBIGUOUS
 * - Explicit blind-spot detection for namespace imports (`import * as`), dynamic
 *   `import()` / `require()`, and barrel re-exports
 * - `# WHY:` / `// WHY:` / `// INVARIANT:` / `// FIXTURE:` rationale node extraction
 * - 90-day git co-change coupling miner
 * - PageRank-ranked compact repo map (budgeted in tokens) + `impactCheck()`
 *
 * @module
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import type { DatabaseSync as NodeDatabaseSync } from 'node:sqlite';

const _require = createRequire(import.meta.url);
const { DatabaseSync } = _require('node:sqlite') as typeof import('node:sqlite');
import { resolveEnvVar } from './openrouter-pricing.js';
import { estimateTokens } from './aletheia-vault-index.js';

export const DEFAULT_CODE_REPO_ROOT = resolveEnvVar(
  'ALETHEIA_CODE_REPO_ROOT',
  '/srv/aletheia/stack/theia-nerve',
);
export const DEFAULT_CODE_GRAPH_DB_PATH = resolveEnvVar(
  'ALETHEIA_CODE_GRAPH_DB',
  path.join(resolveEnvVar('ALETHEIA_DATA_DIR', '/srv/aletheia/data'), 'code-graph.sqlite'),
);

export type CodeEdgeProvenance = 'EXTRACTED' | 'INFERRED' | 'AMBIGUOUS';

export interface CodeGraphStats {
  dbPath: string;
  repoRoot: string;
  gitHead: string | null;
  fileCount: number;
  symbolCount: number;
  edgeCount: number;
  rationaleCount: number;
  cochangePairs: number;
  updatedFiles: number;
  removedFiles: number;
  indexedAtUtc: string;
}

export interface ImpactImporter {
  file: string;
  kind: string;
  symbol: string | null;
  provenance: CodeEdgeProvenance;
}

export interface ImpactCochangeNeighbor {
  file: string;
  cochangeCount: number;
  lastCommitAt: string;
}

export interface RationaleNode {
  file: string;
  line: number;
  tag: 'WHY' | 'INVARIANT' | 'FIXTURE';
  text: string;
}

export interface ImpactCheckResult {
  ok: boolean;
  targetFile: string;
  targetSymbol?: string;
  gitHead: string | null;
  directImporters: ImpactImporter[];
  outgoingDependencies: ImpactImporter[];
  cochangeNeighbors: ImpactCochangeNeighbor[];
  rationaleNodes: RationaleNode[];
  blindSpots: string[];
  symbolsInTarget: Array<{ name: string; kind: string; line: number; exported: boolean }>;
  error?: string;
}

const IGNORED_CODE_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'server-dist',
  'bin-dist',
  'coverage',
  '.venv',
  '__pycache__',
  '.next',
  '.vite',
  '.cache',
]);

const CODE_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py']);

export function openCodeGraphDb(dbPath: string = DEFAULT_CODE_GRAPH_DB_PATH): NodeDatabaseSync {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS files (
      path TEXT PRIMARY KEY,
      sha256 TEXT NOT NULL,
      mtime_ms INTEGER NOT NULL,
      lang TEXT NOT NULL,
      lines INTEGER NOT NULL DEFAULT 0,
      pagerank REAL NOT NULL DEFAULT 0.0
    );

    CREATE TABLE IF NOT EXISTS symbols (
      id TEXT PRIMARY KEY,
      file_path TEXT NOT NULL,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      line INTEGER NOT NULL,
      signature TEXT NOT NULL,
      exported INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_symbols_file ON symbols(file_path);
    CREATE INDEX IF NOT EXISTS idx_symbols_name ON symbols(name);

    CREATE TABLE IF NOT EXISTS edges (
      src_file TEXT NOT NULL,
      dst_file TEXT,
      raw_specifier TEXT NOT NULL,
      src_symbol TEXT,
      dst_symbol TEXT,
      kind TEXT NOT NULL,
      provenance TEXT NOT NULL CHECK (provenance IN ('EXTRACTED', 'INFERRED', 'AMBIGUOUS'))
    );
    CREATE INDEX IF NOT EXISTS idx_edges_src ON edges(src_file);
    CREATE INDEX IF NOT EXISTS idx_edges_dst ON edges(dst_file);

    CREATE TABLE IF NOT EXISTS rationale_nodes (
      id TEXT PRIMARY KEY,
      file_path TEXT NOT NULL,
      line INTEGER NOT NULL,
      tag TEXT NOT NULL,
      text TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_rationale_file ON rationale_nodes(file_path);

    CREATE TABLE IF NOT EXISTS cochange (
      file_a TEXT NOT NULL,
      file_b TEXT NOT NULL,
      count INTEGER NOT NULL,
      last_commit_at TEXT NOT NULL,
      PRIMARY KEY (file_a, file_b)
    );
    CREATE INDEX IF NOT EXISTS idx_cochange_a ON cochange(file_a);
    CREATE INDEX IF NOT EXISTS idx_cochange_b ON cochange(file_b);

    CREATE VIRTUAL TABLE IF NOT EXISTS symbols_fts USING fts5(
      file_path,
      name,
      kind,
      signature
    );

    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
  return db;
}

function detectLanguage(relPath: string): string {
  const ext = path.extname(relPath).toLowerCase();
  if (ext === '.ts' || ext === '.tsx') return 'typescript';
  if (ext === '.py') return 'python';
  return 'javascript';
}

function walkCodeFiles(repoRoot: string): string[] {
  if (!fs.existsSync(repoRoot)) return [];
  const results: string[] = [];
  const stack: string[] = [repoRoot];

  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (IGNORED_CODE_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
        stack.push(path.join(dir, entry.name));
      } else if (entry.isFile() && CODE_EXTS.has(path.extname(entry.name).toLowerCase())) {
        const rel = path.relative(repoRoot, path.join(dir, entry.name)).split(path.sep).join('/');
        results.push(rel);
      }
    }
  }
  return results.sort();
}

interface ExtractedSymbol {
  name: string;
  kind: string;
  line: number;
  signature: string;
  exported: boolean;
}

interface ExtractedImportEdge {
  rawSpecifier: string;
  kind: 'import' | 'namespace_import' | 'reexport' | 'dynamic_import';
  dstSymbol: string | null;
}

interface ExtractedRationale {
  line: number;
  tag: 'WHY' | 'INVARIANT' | 'FIXTURE';
  text: string;
}

export function extractSymbolsAndRationale(
  content: string,
  lang: string,
): {
  symbols: ExtractedSymbol[];
  imports: ExtractedImportEdge[];
  rationale: ExtractedRationale[];
} {
  const symbols: ExtractedSymbol[] = [];
  const imports: ExtractedImportEdge[] = [];
  const rationale: ExtractedRationale[] = [];
  const lines = content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    const rawLine = lines[i]!;
    const trimmed = rawLine.trim();

    // Rationale nodes: # WHY:, // WHY:, // INVARIANT:, // FIXTURE:, # INVARIANT:, # FIXTURE:
    const whyMatch = rawLine.match(/(?:\/\/|#)\s*(WHY|INVARIANT|FIXTURE):\s*(.+)$/i);
    if (whyMatch) {
      rationale.push({
        line: lineNum,
        tag: whyMatch[1]!.toUpperCase() as 'WHY' | 'INVARIANT' | 'FIXTURE',
        text: whyMatch[2]!.trim().slice(0, 260),
      });
    }

    if (lang === 'python') {
      const pyFn = trimmed.match(/^(?:async\s+)?def\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(([^)]*)\)/);
      if (pyFn) {
        symbols.push({
          name: pyFn[1]!,
          kind: 'function',
          line: lineNum,
          signature: `def ${pyFn[1]!}(${pyFn[2]!.slice(0, 80)})`,
          exported: !pyFn[1]!.startsWith('_'),
        });
      }
      const pyCls = trimmed.match(/^class\s+([a-zA-Z_][a-zA-Z0-9_]*)/);
      if (pyCls) {
        symbols.push({
          name: pyCls[1]!,
          kind: 'class',
          line: lineNum,
          signature: trimmed.slice(0, 120),
          exported: !pyCls[1]!.startsWith('_'),
        });
      }
      const pyFrom = trimmed.match(/^from\s+(\.[a-zA-Z0-9_.]*|[a-zA-Z0-9_.]+)\s+import\s+(.+)$/);
      if (pyFrom) {
        imports.push({
          rawSpecifier: pyFrom[1]!,
          kind: pyFrom[2]!.includes('*') ? 'namespace_import' : 'import',
          dstSymbol: pyFrom[2]!.trim().slice(0, 80),
        });
      }
      continue;
    }

    // TypeScript / JavaScript symbols
    const fnMatch = trimmed.match(
      /^(export\s+)?(?:default\s+)?(?:async\s+)?function\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*(?:<[^>]*>)?\s*\(([^)]*)\)/,
    );
    if (fnMatch) {
      symbols.push({
        name: fnMatch[2]!,
        kind: 'function',
        line: lineNum,
        signature: `${fnMatch[1] ? 'export ' : ''}function ${fnMatch[2]!}(${fnMatch[3]!.slice(0, 80)})`,
        exported: Boolean(fnMatch[1]),
      });
    }

    const clsMatch = trimmed.match(/^(export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([a-zA-Z_$][a-zA-Z0-9_$]*)/);
    if (clsMatch) {
      symbols.push({
        name: clsMatch[2]!,
        kind: 'class',
        line: lineNum,
        signature: trimmed.slice(0, 120),
        exported: Boolean(clsMatch[1]),
      });
    }

    const ifaceMatch = trimmed.match(/^(export\s+)?(interface|type)\s+([a-zA-Z_$][a-zA-Z0-9_$]*)/);
    if (ifaceMatch) {
      symbols.push({
        name: ifaceMatch[3]!,
        kind: ifaceMatch[2]!,
        line: lineNum,
        signature: trimmed.slice(0, 120),
        exported: Boolean(ifaceMatch[1]),
      });
    }

    const constExport = trimmed.match(/^export\s+(?:const|let)\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\b/);
    if (constExport) {
      symbols.push({
        name: constExport[1]!,
        kind: 'const',
        line: lineNum,
        signature: trimmed.slice(0, 120),
        exported: true,
      });
    }

    // Dynamic import() or require()
    const dynMatch = rawLine.match(/\b(?:import|require)\s*\(\s*(['"`][^'"`]+['"`]|[^)]+)\s*\)/);
    if (dynMatch && !trimmed.startsWith('import ') && !trimmed.startsWith('export ')) {
      const arg = dynMatch[1]!.trim();
      const literal = arg.match(/^['"]([^'"]+)['"]$/);
      imports.push({
        rawSpecifier: literal ? literal[1]! : arg.slice(0, 80),
        kind: 'dynamic_import',
        dstSymbol: null,
      });
    }
  }

  // Multi-line ES import / re-export statements
  const esImportRe =
    /\b(import|export)\s+(?:type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g;
  let m: RegExpExecArray | null;
  while ((m = esImportRe.exec(content)) !== null) {
    const keyword = m[1]!;
    const clause = m[2]!.replace(/\s+/g, ' ').trim();
    const spec = m[3]!.trim();
    if (!spec) continue;
    const isNamespace = /\*\s+as\s+/i.test(clause) || clause === '*';
    const kind: ExtractedImportEdge['kind'] =
      keyword === 'export'
        ? isNamespace
          ? 'reexport'
          : 'reexport'
        : isNamespace
          ? 'namespace_import'
          : 'import';
    imports.push({
      rawSpecifier: spec,
      kind,
      dstSymbol: clause.slice(0, 100) || null,
    });
  }

  return { symbols, imports, rationale };
}

function resolveRelativeImport(
  srcRelPath: string,
  specifier: string,
  allFilesSet: Set<string>,
): { dstFile: string | null; provenance: CodeEdgeProvenance } {
  if (!specifier.startsWith('.')) {
    return { dstFile: null, provenance: 'AMBIGUOUS' };
  }

  const srcDir = path.posix.dirname(srcRelPath);
  const rawJoined = path.posix.normalize(
    srcDir === '.' ? specifier : path.posix.join(srcDir, specifier),
  );

  // Direct exact match
  if (allFilesSet.has(rawJoined)) {
    return { dstFile: rawJoined, provenance: 'EXTRACTED' };
  }

  // TypeScript NodeNext `.js` -> `.ts` / `.tsx` mapping
  const baseNoExt = rawJoined.replace(/\.(?:js|mjs|cjs|jsx)$/, '');
  const candidates = [
    `${baseNoExt}.ts`,
    `${baseNoExt}.tsx`,
    `${baseNoExt}.js`,
    `${baseNoExt}.jsx`,
    `${baseNoExt}.mjs`,
    `${baseNoExt}/index.ts`,
    `${baseNoExt}/index.tsx`,
    `${baseNoExt}/index.js`,
  ];

  for (const cand of candidates) {
    if (allFilesSet.has(cand)) {
      return { dstFile: cand, provenance: 'EXTRACTED' };
    }
  }

  return { dstFile: null, provenance: 'AMBIGUOUS' };
}

function computeFilePageRank(
  files: string[],
  edges: Array<{ src: string; dst: string }>,
  iterations = 20,
  damping = 0.85,
): Map<string, number> {
  const n = files.length;
  const ranks = new Map<string, number>();
  if (n === 0) return ranks;

  const outMap = new Map<string, string[]>();
  const inMap = new Map<string, string[]>();
  for (const f of files) {
    ranks.set(f, 1 / n);
    outMap.set(f, []);
    inMap.set(f, []);
  }
  for (const e of edges) {
    if (e.src === e.dst) continue;
    if (!outMap.has(e.src) || !inMap.has(e.dst)) continue;
    outMap.get(e.src)!.push(e.dst);
    inMap.get(e.dst)!.push(e.src);
  }

  for (let iter = 0; iter < iterations; iter++) {
    let dangling = 0;
    for (const f of files) {
      if ((outMap.get(f)?.length || 0) === 0) dangling += ranks.get(f) || 0;
    }
    const base = (1 - damping) / n + (damping * dangling) / n;
    const next = new Map<string, number>();
    for (const f of files) {
      let sum = 0;
      for (const src of inMap.get(f) || []) {
        const deg = outMap.get(src)?.length || 1;
        sum += (ranks.get(src) || 0) / deg;
      }
      next.set(f, base + damping * sum);
    }
    for (const [k, v] of next) ranks.set(k, v);
  }
  return ranks;
}

export function getGitHeadSha(repoRoot: string): string | null {
  try {
    return (
      execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd: repoRoot,
        encoding: 'utf8',
        timeout: 3000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim() || null
    );
  } catch {
    return null;
  }
}

export function mineGitCochangePairs(
  repoRoot: string,
  days = 90,
  maxCommits = 400,
): Array<{ fileA: string; fileB: string; count: number; lastCommitAt: string }> {
  let raw: string;
  try {
    raw = execFileSync(
      'git',
      [
        'log',
        `--since=${days} days ago`,
        `--max-count=${maxCommits}`,
        '--name-only',
        '--pretty=format:===COMMIT===%cI',
      ],
      {
        cwd: repoRoot,
        encoding: 'utf8',
        timeout: 8000,
        maxBuffer: 4 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    );
  } catch {
    return [];
  }

  const pairCounts = new Map<string, { fileA: string; fileB: string; count: number; lastCommitAt: string }>();
  const blocks = raw.split('===COMMIT===').slice(1);

  for (const block of blocks) {
    const lines = block
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length < 2) continue;
    const commitDate = lines[0]!;
    const changed = [...new Set(lines.slice(1).map((f) => f.replace(/\\/g, '/')))]
      .filter((f) => CODE_EXTS.has(path.extname(f).toLowerCase()))
      .slice(0, 25); // skip huge bulk reformats

    if (changed.length < 2 || changed.length > 25) continue;

    for (let i = 0; i < changed.length; i++) {
      for (let j = i + 1; j < changed.length; j++) {
        const [a, b] = changed[i]! < changed[j]! ? [changed[i]!, changed[j]!] : [changed[j]!, changed[i]!];
        const key = `${a}\0${b}`;
        const prev = pairCounts.get(key);
        if (prev) {
          prev.count += 1;
          if (commitDate > prev.lastCommitAt) prev.lastCommitAt = commitDate;
        } else {
          pairCounts.set(key, { fileA: a, fileB: b, count: 1, lastCommitAt: commitDate });
        }
      }
    }
  }

  return [...pairCounts.values()].sort((x, y) => y.count - x.count);
}

export function rebuildCodeGraph(opts?: {
  repoRoot?: string;
  dbPath?: string;
  cochangeDays?: number;
}): CodeGraphStats {
  const repoRoot = opts?.repoRoot ?? DEFAULT_CODE_REPO_ROOT;
  const dbPath = opts?.dbPath ?? DEFAULT_CODE_GRAPH_DB_PATH;
  const cochangeDays = opts?.cochangeDays ?? 90;

  const db = openCodeGraphDb(dbPath);
  try {
    const files = walkCodeFiles(repoRoot);
    const fileSet = new Set(files);
    const existingRows = db
      .prepare('SELECT path, sha256 FROM files')
      .all() as Array<{ path: string; sha256: string }>;
    const existingMap = new Map(existingRows.map((r) => [r.path, r.sha256]));

    const removedFiles = existingRows
      .map((r) => r.path)
      .filter((p) => !fileSet.has(p));

    let updatedFiles = 0;
    const upsertFile = db.prepare(`
      INSERT INTO files (path, sha256, mtime_ms, lang, lines, pagerank)
      VALUES (?, ?, ?, ?, ?, 0.0)
      ON CONFLICT(path) DO UPDATE SET
        sha256 = excluded.sha256,
        mtime_ms = excluded.mtime_ms,
        lang = excluded.lang,
        lines = excluded.lines
    `);
    const deleteFile = db.prepare('DELETE FROM files WHERE path = ?');
    const deleteSymbols = db.prepare('DELETE FROM symbols WHERE file_path = ?');
    const insertSymbol = db.prepare(
      'INSERT INTO symbols (id, file_path, name, kind, line, signature, exported) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    const deleteFts = db.prepare('DELETE FROM symbols_fts WHERE file_path = ?');
    const insertFts = db.prepare(
      'INSERT INTO symbols_fts (file_path, name, kind, signature) VALUES (?, ?, ?, ?)',
    );
    const deleteRationale = db.prepare('DELETE FROM rationale_nodes WHERE file_path = ?');
    const insertRationale = db.prepare(
      'INSERT INTO rationale_nodes (id, file_path, line, tag, text) VALUES (?, ?, ?, ?, ?)',
    );
    const deleteEdgesForSrc = db.prepare('DELETE FROM edges WHERE src_file = ?');
    const insertEdge = db.prepare(
      'INSERT INTO edges (src_file, dst_file, raw_specifier, src_symbol, dst_symbol, kind, provenance) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );

    db.exec('BEGIN');
    try {
      for (const rem of removedFiles) {
        deleteFile.run(rem);
        deleteSymbols.run(rem);
        deleteFts.run(rem);
        deleteRationale.run(rem);
        deleteEdgesForSrc.run(rem);
      }

      for (const relPath of files) {
        const fullPath = path.join(repoRoot, relPath);
        let stat: fs.Stats;
        let content: string;
        try {
          stat = fs.statSync(fullPath);
          content = fs.readFileSync(fullPath, 'utf8');
        } catch {
          continue;
        }
        const sha = crypto.createHash('sha256').update(content, 'utf8').digest('hex');
        if (existingMap.get(relPath) === sha) continue;

        updatedFiles++;
        const lang = detectLanguage(relPath);
        const lineCount = content ? content.split(/\r?\n/).length : 0;
        upsertFile.run(relPath, sha, Math.floor(stat.mtimeMs), lang, lineCount);

        const extracted = extractSymbolsAndRationale(content, lang);

        deleteSymbols.run(relPath);
        deleteFts.run(relPath);
        for (const sym of extracted.symbols) {
          const symId = `${relPath}#${sym.name}:${sym.line}`;
          insertSymbol.run(
            symId,
            relPath,
            sym.name,
            sym.kind,
            sym.line,
            sym.signature,
            sym.exported ? 1 : 0,
          );
          insertFts.run(relPath, sym.name, sym.kind, sym.signature);
        }

        deleteRationale.run(relPath);
        for (const r of extracted.rationale) {
          const rId = `${relPath}:${r.line}:${r.tag}`;
          insertRationale.run(rId, relPath, r.line, r.tag, r.text);
        }

        deleteEdgesForSrc.run(relPath);
        for (const imp of extracted.imports) {
          const resolved = resolveRelativeImport(relPath, imp.rawSpecifier, fileSet);
          let provenance: CodeEdgeProvenance = resolved.provenance;
          if (imp.kind === 'namespace_import' || imp.kind === 'dynamic_import') {
            provenance = resolved.dstFile ? 'INFERRED' : 'AMBIGUOUS';
          }
          insertEdge.run(
            relPath,
            resolved.dstFile,
            imp.rawSpecifier,
            null,
            imp.dstSymbol,
            imp.kind,
            provenance,
          );
        }
      }

      // Compute PageRank over resolved internal import edges
      const edgeRows = db
        .prepare('SELECT src_file, dst_file FROM edges WHERE dst_file IS NOT NULL')
        .all() as Array<{ src_file: string; dst_file: string }>;
      const ranks = computeFilePageRank(
        files,
        edgeRows.map((e) => ({ src: e.src_file, dst: e.dst_file })),
      );
      const updateRank = db.prepare('UPDATE files SET pagerank = ? WHERE path = ?');
      for (const [f, rank] of ranks) {
        updateRank.run(rank, f);
      }

      // 90-day git co-change mining
      const cochangePairs = mineGitCochangePairs(repoRoot, cochangeDays);
      db.exec('DELETE FROM cochange');
      const insertCochange = db.prepare(
        'INSERT INTO cochange (file_a, file_b, count, last_commit_at) VALUES (?, ?, ?, ?)',
      );
      for (const pair of cochangePairs) {
        insertCochange.run(pair.fileA, pair.fileB, pair.count, pair.lastCommitAt);
      }

      const gitHead = getGitHeadSha(repoRoot);
      const indexedAtUtc = new Date().toISOString();
      const upsertMeta = db.prepare(
        'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      );
      upsertMeta.run('repo_root', repoRoot);
      upsertMeta.run('git_head', gitHead || '');
      upsertMeta.run('indexed_at_utc', indexedAtUtc);

      db.exec('COMMIT');

      const symCount = (db.prepare('SELECT COUNT(*) AS cnt FROM symbols').get() as { cnt: number }).cnt;
      const edgeCount = (db.prepare('SELECT COUNT(*) AS cnt FROM edges').get() as { cnt: number }).cnt;
      const rationaleCount = (
        db.prepare('SELECT COUNT(*) AS cnt FROM rationale_nodes').get() as { cnt: number }
      ).cnt;

      return {
        dbPath,
        repoRoot,
        gitHead,
        fileCount: files.length,
        symbolCount: Number(symCount || 0),
        edgeCount: Number(edgeCount || 0),
        rationaleCount: Number(rationaleCount || 0),
        cochangePairs: cochangePairs.length,
        updatedFiles,
        removedFiles: removedFiles.length,
        indexedAtUtc,
      };
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  } finally {
    db.close();
  }
}

export function renderRepoMap(opts?: {
  dbPath?: string;
  scopeRoots?: ReadonlyArray<string>;
  maxTokens?: number;
}): string {
  const dbPath = opts?.dbPath ?? DEFAULT_CODE_GRAPH_DB_PATH;
  const maxTokens = opts?.maxTokens ?? 600;
  if (dbPath !== ':memory:' && !fs.existsSync(dbPath)) return '';

  const db = openCodeGraphDb(dbPath);
  try {
    const metaRows = db.prepare('SELECT key, value FROM meta').all() as Array<{
      key: string;
      value: string;
    }>;
    const meta = new Map(metaRows.map((r) => [r.key, r.value]));
    const gitHead = (meta.get('git_head') || 'working').slice(0, 10);

    const files = db
      .prepare('SELECT path, lines, pagerank FROM files ORDER BY pagerank DESC')
      .all() as Array<{ path: string; lines: number; pagerank: number }>;

    const scopeRoots = (opts?.scopeRoots || [])
      .map((r) => r.replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''))
      .filter(Boolean);

    const filtered =
      scopeRoots.length > 0
        ? files.filter((f) =>
            scopeRoots.some((root) => root === '*' || f.path === root || f.path.startsWith(`${root}/`)),
          )
        : files;

    const getTopSymbols = db.prepare(
      'SELECT name, kind FROM symbols WHERE file_path = ? AND exported = 1 ORDER BY line ASC LIMIT 6',
    );

    const lines: string[] = [
      `## Scoped Repo Map (head=${gitHead}, files=${filtered.length})`,
    ];

    for (const f of filtered) {
      const syms = getTopSymbols.all(f.path) as Array<{ name: string; kind: string }>;
      const symText = syms.length > 0 ? ` — ${syms.map((s) => s.name).join(', ')}` : '';
      const candidate = `- \`${f.path}\` (${f.lines}L)${symText}`;
      const nextText = [...lines, candidate].join('\n');
      if (estimateTokens(nextText) > maxTokens) break;
      lines.push(candidate);
    }

    return lines.join('\n');
  } finally {
    db.close();
  }
}

export function impactCheck(params: {
  file: string;
  symbol?: string;
  repoRoot?: string;
  dbPath?: string;
  autoBuildIfMissing?: boolean;
}): ImpactCheckResult {
  const repoRoot = params.repoRoot ?? DEFAULT_CODE_REPO_ROOT;
  const dbPath = params.dbPath ?? DEFAULT_CODE_GRAPH_DB_PATH;
  const normalizedTarget = params.file
    .replace(/\\/g, '/')
    .replace(new RegExp(`^${repoRoot.replace(/\\/g, '/').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/?`), '')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '');

  if (dbPath !== ':memory:' && !fs.existsSync(dbPath)) {
    if (params.autoBuildIfMissing !== false) {
      rebuildCodeGraph({ repoRoot, dbPath });
    } else {
      return {
        ok: false,
        targetFile: normalizedTarget,
        targetSymbol: params.symbol,
        gitHead: getGitHeadSha(repoRoot),
        directImporters: [],
        outgoingDependencies: [],
        cochangeNeighbors: [],
        rationaleNodes: [],
        blindSpots: ['code-graph.sqlite does not exist yet; run rebuildCodeGraph().'],
        symbolsInTarget: [],
        error: 'Code graph database not found.',
      };
    }
  }

  const db = openCodeGraphDb(dbPath);
  try {
    const metaHead = db
      .prepare("SELECT value FROM meta WHERE key = 'git_head'")
      .get() as { value?: string } | undefined;

    const importerRows = db
      .prepare(
        `
        SELECT src_file, kind, dst_symbol, provenance
        FROM edges
        WHERE dst_file = ?
        ORDER BY src_file ASC
      `,
      )
      .all(normalizedTarget) as Array<{
      src_file: string;
      kind: string;
      dst_symbol: string | null;
      provenance: CodeEdgeProvenance;
    }>;

    const outgoingRows = db
      .prepare(
        `
        SELECT dst_file, raw_specifier, kind, dst_symbol, provenance
        FROM edges
        WHERE src_file = ?
        ORDER BY dst_file ASC
      `,
      )
      .all(normalizedTarget) as Array<{
      dst_file: string | null;
      raw_specifier: string;
      kind: string;
      dst_symbol: string | null;
      provenance: CodeEdgeProvenance;
    }>;

    const cochangeRows = db
      .prepare(
        `
        SELECT
          CASE WHEN file_a = ? THEN file_b ELSE file_a END AS neighbor,
          count,
          last_commit_at
        FROM cochange
        WHERE file_a = ? OR file_b = ?
        ORDER BY count DESC
        LIMIT 10
      `,
      )
      .all(normalizedTarget, normalizedTarget, normalizedTarget) as Array<{
      neighbor: string;
      count: number;
      last_commit_at: string;
    }>;

    const affectedFiles = [
      normalizedTarget,
      ...importerRows.map((r) => r.src_file).slice(0, 12),
    ];
    const placeholders = affectedFiles.map(() => '?').join(',');
    const rationaleRows = db
      .prepare(
        `
        SELECT file_path, line, tag, text
        FROM rationale_nodes
        WHERE file_path IN (${placeholders})
        ORDER BY file_path ASC, line ASC
        LIMIT 20
      `,
      )
      .all(...affectedFiles) as Array<{
      file_path: string;
      line: number;
      tag: 'WHY' | 'INVARIANT' | 'FIXTURE';
      text: string;
    }>;

    const symbolRows = db
      .prepare(
        `
        SELECT name, kind, line, exported
        FROM symbols
        WHERE file_path = ?
        ORDER BY line ASC
      `,
      )
      .all(normalizedTarget) as Array<{
      name: string;
      kind: string;
      line: number;
      exported: number;
    }>;

    const blindSpots: string[] = [];
    for (const imp of importerRows) {
      if (imp.kind === 'namespace_import') {
        blindSpots.push(
          `Namespace import (\`import * as\`) in \`${imp.src_file}\` — verify exact symbol callers with \`rg\`.`,
        );
      } else if (imp.kind === 'reexport') {
        blindSpots.push(
          `Barrel re-export in \`${imp.src_file}\` — transitive importers may depend on \`${normalizedTarget}\`.`,
        );
      } else if (imp.kind === 'dynamic_import' || imp.provenance === 'AMBIGUOUS') {
        blindSpots.push(
          `Dynamic or ambiguous import in \`${imp.src_file}\` — verify runtime callers manually.`,
        );
      }
    }

    const dynamicSelf = outgoingRows.filter(
      (r) => r.kind === 'dynamic_import' || r.provenance === 'AMBIGUOUS',
    );
    if (dynamicSelf.length > 0 && dynamicSelf.some((r) => r.raw_specifier.startsWith('.'))) {
      blindSpots.push(
        `Target contains ${dynamicSelf.length} dynamic/unresolved import(s) — static graph may be partial.`,
      );
    }

    if (params.symbol) {
      const symMatched = symbolRows.some((s) => s.name === params.symbol);
      if (!symMatched) {
        blindSpots.push(
          `Symbol \`${params.symbol}\` was not found in indexed declarations of \`${normalizedTarget}\` — verify spelling or run \`rg\`.`,
        );
      }
    }

    return {
      ok: true,
      targetFile: normalizedTarget,
      ...(params.symbol ? { targetSymbol: params.symbol } : {}),
      gitHead: metaHead?.value || getGitHeadSha(repoRoot),
      directImporters: importerRows.map((r) => ({
        file: r.src_file,
        kind: r.kind,
        symbol: r.dst_symbol,
        provenance: r.provenance,
      })),
      outgoingDependencies: outgoingRows
        .filter((r) => r.dst_file !== null)
        .map((r) => ({
          file: r.dst_file!,
          kind: r.kind,
          symbol: r.dst_symbol,
          provenance: r.provenance,
        })),
      cochangeNeighbors: cochangeRows.map((r) => ({
        file: r.neighbor,
        cochangeCount: r.count,
        lastCommitAt: r.last_commit_at,
      })),
      rationaleNodes: rationaleRows.map((r) => ({
        file: r.file_path,
        line: r.line,
        tag: r.tag,
        text: r.text,
      })),
      blindSpots: [...new Set(blindSpots)],
      symbolsInTarget: symbolRows.map((s) => ({
        name: s.name,
        kind: s.kind,
        line: s.line,
        exported: s.exported === 1,
      })),
    };
  } finally {
    db.close();
  }
}

export function getCodeGraphSummary(dbPath: string = DEFAULT_CODE_GRAPH_DB_PATH): {
  exists: boolean;
  fileCount: number;
  symbolCount: number;
  edgeCount: number;
  rationaleCount: number;
  cochangePairs: number;
  gitHead: string | null;
  indexedAtUtc: string | null;
} {
  if (dbPath !== ':memory:' && !fs.existsSync(dbPath)) {
    return {
      exists: false,
      fileCount: 0,
      symbolCount: 0,
      edgeCount: 0,
      rationaleCount: 0,
      cochangePairs: 0,
      gitHead: null,
      indexedAtUtc: null,
    };
  }
  const db = openCodeGraphDb(dbPath);
  try {
    const files = (db.prepare('SELECT COUNT(*) AS cnt FROM files').get() as { cnt: number }).cnt;
    const symbols = (db.prepare('SELECT COUNT(*) AS cnt FROM symbols').get() as { cnt: number }).cnt;
    const edges = (db.prepare('SELECT COUNT(*) AS cnt FROM edges').get() as { cnt: number }).cnt;
    const rationale = (
      db.prepare('SELECT COUNT(*) AS cnt FROM rationale_nodes').get() as { cnt: number }
    ).cnt;
    const cochange = (db.prepare('SELECT COUNT(*) AS cnt FROM cochange').get() as { cnt: number }).cnt;
    const metaRows = db.prepare('SELECT key, value FROM meta').all() as Array<{
      key: string;
      value: string;
    }>;
    const meta = new Map(metaRows.map((r) => [r.key, r.value]));
    return {
      exists: true,
      fileCount: Number(files || 0),
      symbolCount: Number(symbols || 0),
      edgeCount: Number(edges || 0),
      rationaleCount: Number(rationale || 0),
      cochangePairs: Number(cochange || 0),
      gitHead: meta.get('git_head') || null,
      indexedAtUtc: meta.get('indexed_at_utc') || null,
    };
  } finally {
    db.close();
  }
}