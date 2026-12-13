/**
 * Layer 0 / Layer 1 Obsidian Vault Indexer (ALETHEIORAMA)
 *
 * - Zero-daemon SQLite (node:sqlite WAL + FTS5) at /srv/aletheia/data/vault-graph.sqlite
 *   (NEVER stored inside the Syncthing-synced vault directory).
 * - Strictly read-only on all founder notes (Papers/, Debby Research/, wiki/, Sources/).
 * - Incremental SHA-256 diff scanning of Markdown files, YAML frontmatter,
 *   [[wikilinks]], Markdown relative links, and Paper N references.
 * - Edge provenance tags: EXTRACTED | INFERRED | AMBIGUOUS.
 * - PageRank hub scoring + deterministic <= 450-token _theia-memory/_INDEX.md emitter
 *   using Syncthing-safe atomic temp-file + rename (skipped when hash unchanged).
 *
 * @module
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { DatabaseSync as NodeDatabaseSync } from 'node:sqlite';

const _require = createRequire(import.meta.url);
const { DatabaseSync } = _require('node:sqlite') as typeof import('node:sqlite');
import { resolveEnvVar } from './openrouter-pricing.js';

export const DEFAULT_VAULT_DIR = resolveEnvVar(
  'ALETHEIA_VAULT_DIR',
  '/srv/aletheia/vault/ALETHEIORAMA',
);
export const DEFAULT_DATA_DIR = resolveEnvVar('ALETHEIA_DATA_DIR', '/srv/aletheia/data');
export const DEFAULT_VAULT_GRAPH_DB_PATH = resolveEnvVar(
  'ALETHEIA_VAULT_GRAPH_DB',
  path.join(DEFAULT_DATA_DIR, 'vault-graph.sqlite'),
);

export type VaultEdgeProvenance = 'EXTRACTED' | 'INFERRED' | 'AMBIGUOUS';

export interface VaultNoteRecord {
  path: string;
  sha256: string;
  mtimeMs: number;
  title: string;
  summary: string;
  kind: string;
  status: string;
  doNotProject: boolean;
  editorialState: string;
  wordCount: number;
  pagerank: number;
  tags: string[];
}

export interface VaultLinkRecord {
  srcPath: string;
  dstPath: string | null;
  rawTarget: string;
  kind: 'wikilink' | 'markdown_link' | 'paper_ref';
  anchor: string | null;
  provenance: VaultEdgeProvenance;
}

export interface VaultIndexStats {
  dbPath: string;
  vaultDir: string;
  vaultTreeSha: string;
  noteCount: number;
  linkCount: number;
  extractedLinks: number;
  inferredLinks: number;
  ambiguousLinks: number;
  doNotProjectCount: number;
  updatedNotes: number;
  removedNotes: number;
  generatedAtUtc: string;
  indexMdTokens?: number;
  indexMdUpdated?: boolean;
}

export interface VaultNeighborResult {
  note: VaultNoteRecord;
  direction: 'in' | 'out';
  provenance: VaultEdgeProvenance;
  kind: string;
}

export interface VaultFtsHit {
  path: string;
  title: string;
  summary: string;
  wikilink: string;
  score: number;
  doNotProject: boolean;
  pagerank: number;
}

const IGNORED_DIRS = new Set([
  '.obsidian',
  '.makemd',
  '.smart-env',
  '.space',
  '.stfolder',
  '.trash',
  '.git',
  'node_modules',
]);

const PAPERS_LEDGER: ReadonlyArray<{ code: string; summary: string; hint: string }> = [
  { code: 'P1', summary: 'Finean-Palamite contingent energies', hint: 'paper-1' },
  { code: 'P2', summary: 'Maximian-Dionysian reply to Shmagent/Satan', hint: 'paper-2' },
  { code: 'P3', summary: 'Anti-Eunomian unprovability & triadic consonance', hint: 'paper-3' },
  { code: 'P4', summary: 'Palamite-Maximian grounding of logic/math', hint: 'paper-4' },
  { code: 'P5', summary: "Nyssa's diastema & embedded-observer impossibility", hint: 'paper-5' },
  { code: 'P6', summary: 'Collapse of secular naturalism/nominalism', hint: 'paper-6' },
  { code: 'P7', summary: 'Collapse of impersonal monism/non-dualism', hint: 'paper-7' },
  { code: 'P8', summary: 'Triad & Incarnation vs strict unitarianism', hint: 'paper-8' },
  { code: 'P9', summary: 'Photian Monarchia & created-relation Christology', hint: 'paper-9' },
  { code: 'P10', summary: 'Conciliar-liturgical epistemology vs Sola Scriptura/Vatican I', hint: 'paper-10' },
  { code: 'P11', summary: 'Maximian dyothelite Christology vs Miaphysitism', hint: 'paper-11' },
];

export function estimateTokens(text: string): number {
  const trimmed = (text || '').trim();
  if (!trimmed) return 0;
  return Math.ceil(trimmed.length / 4);
}

function assertDbOutsideVault(dbPath: string, vaultDir: string): void {
  const resolvedDb = path.resolve(dbPath);
  const resolvedVault = path.resolve(vaultDir);
  if (
    resolvedDb === resolvedVault ||
    resolvedDb.startsWith(resolvedVault + path.sep)
  ) {
    throw new Error(
      `Refused to place SQLite database inside Syncthing vault directory: ${resolvedDb}`,
    );
  }
}

export function openVaultGraphDb(
  dbPath: string = DEFAULT_VAULT_GRAPH_DB_PATH,
  vaultDir: string = DEFAULT_VAULT_DIR,
): NodeDatabaseSync {
  if (dbPath !== ':memory:') {
    assertDbOutsideVault(dbPath, vaultDir);
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS notes (
      path TEXT PRIMARY KEY,
      sha256 TEXT NOT NULL,
      mtime_ms INTEGER NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'note',
      status TEXT NOT NULL DEFAULT 'active',
      do_not_project INTEGER NOT NULL DEFAULT 0,
      editorial_state TEXT NOT NULL DEFAULT 'HUMAN',
      word_count INTEGER NOT NULL DEFAULT 0,
      pagerank REAL NOT NULL DEFAULT 0.0
    );

    CREATE TABLE IF NOT EXISTS links (
      src_path TEXT NOT NULL,
      dst_path TEXT,
      raw_target TEXT NOT NULL,
      kind TEXT NOT NULL,
      anchor TEXT,
      provenance TEXT NOT NULL CHECK (provenance IN ('EXTRACTED', 'INFERRED', 'AMBIGUOUS'))
    );
    CREATE INDEX IF NOT EXISTS idx_links_src ON links(src_path);
    CREATE INDEX IF NOT EXISTS idx_links_dst ON links(dst_path);

    CREATE TABLE IF NOT EXISTS tags (
      path TEXT NOT NULL,
      tag TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_tags_path ON tags(path);
    CREATE INDEX IF NOT EXISTS idx_tags_tag ON tags(tag);

    CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
      path,
      title,
      summary,
      body,
      tags
    );

    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
  return db;
}

interface ParsedFrontmatter {
  title?: string;
  summary?: string;
  kind?: string;
  type?: string;
  status?: string;
  doNotProject?: boolean;
  editorial_state?: string;
  tags: string[];
  links: string[];
}

export function parseVaultFrontmatter(raw: string): {
  fm: ParsedFrontmatter;
  body: string;
} {
  const fm: ParsedFrontmatter = { tags: [], links: [] };
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) {
    return { fm, body: raw };
  }
  const block = match[1] || '';
  const body = raw.slice(match[0].length);
  let activeList: 'tags' | 'links' | null = null;

  for (const rawLine of block.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line.trim()) continue;
    if (activeList) {
      const item = line.match(/^\s*-\s+(.+)$/);
      if (item) {
        const cleaned = item[1]!.trim().replace(/^["']|["']$/g, '');
        if (cleaned) fm[activeList].push(cleaned);
        continue;
      }
      activeList = null;
    }

    const kv = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1]!;
    const valRaw = kv[2]!.trim();

    if (key === 'tags' || key === 'links') {
      if (valRaw.startsWith('[') && valRaw.endsWith(']')) {
        const inner = valRaw.slice(1, -1).trim();
        if (inner) {
          for (const part of inner.split(',')) {
            const cleaned = part.trim().replace(/^["']|["']$/g, '');
            if (cleaned) fm[key].push(cleaned);
          }
        }
      } else if (!valRaw) {
        activeList = key;
      }
      continue;
    }

    const unquoted = valRaw.replace(/^["']|["']$/g, '');
    if (key === 'title') fm.title = unquoted;
    else if (key === 'summary') fm.summary = unquoted;
    else if (key === 'kind') fm.kind = unquoted;
    else if (key === 'type') fm.type = unquoted;
    else if (key === 'status') fm.status = unquoted;
    else if (key === 'editorial_state') fm.editorial_state = unquoted;
    else if (key === 'doNotProject' || key === 'do_not_project') {
      fm.doNotProject = unquoted.toLowerCase() === 'true';
    }
  }

  return { fm, body };
}

function extractTitleAndSummary(relPath: string, fm: ParsedFrontmatter, body: string): {
  title: string;
  summary: string;
} {
  const h1Match = body.match(/^#\s+(.+)$/m);
  const stem = path.basename(relPath, '.md');
  const title = (fm.title || h1Match?.[1] || stem).trim().slice(0, 160);

  let summary = (fm.summary || '').trim();
  if (!summary) {
    const paragraphs = body
      .replace(/^#+\s+.*$/gm, '')
      .replace(/^>.*$/gm, '')
      .replace(/```[\s\S]*?```/g, '')
      .split(/\r?\n\r?\n/)
      .map((p) => p.replace(/\s+/g, ' ').trim())
      .filter((p) => p.length >= 16 && !p.startsWith('---') && !p.startsWith('|'));
    summary = (paragraphs[0] || title).slice(0, 220);
  }
  return { title, summary };
}

function extractInlineTags(body: string): string[] {
  const out = new Set<string>();
  const withoutCode = body.replace(/```[\s\S]*?```/g, '');
  const re = /(?:^|\s)#([a-zA-Z][a-zA-Z0-9_/-]{1,40})\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(withoutCode)) !== null) {
    out.add(m[1]!.toLowerCase());
  }
  return [...out];
}

interface RawExtractedLink {
  rawTarget: string;
  anchor: string | null;
  kind: 'wikilink' | 'markdown_link' | 'paper_ref';
}

export function extractNoteLinks(fmLinks: string[], body: string): RawExtractedLink[] {
  const results: RawExtractedLink[] = [];
  const seen = new Set<string>();

  const pushLink = (
    rawTarget: string,
    anchor: string | null,
    kind: RawExtractedLink['kind'],
  ) => {
    const clean = rawTarget.trim();
    if (!clean) return;
    const key = `${kind}:${clean.toLowerCase()}:${(anchor || '').toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    results.push({ rawTarget: clean, anchor, kind });
  };

  for (const item of fmLinks) {
    const stripped = item.replace(/^\[\[|\]\]$/g, '');
    const [targetPart] = stripped.split('|');
    const [target, anchor] = (targetPart || '').split('#');
    pushLink(target || '', anchor || null, 'wikilink');
  }

  const withoutCode = body.replace(/```[\s\S]*?```/g, '');

  const wikiRe = /\[\[([^[\]]+)\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = wikiRe.exec(withoutCode)) !== null) {
    const inner = m[1]!.trim();
    const [targetPart] = inner.split('|');
    const [target, anchor] = (targetPart || '').split('#');
    pushLink(target || '', anchor || null, 'wikilink');
  }

  const mdRe = /\[[^\]]+\]\(([^)]+\.md(?:#[^)]+)?)\)/gi;
  while ((m = mdRe.exec(withoutCode)) !== null) {
    const rawHref = m[1]!.trim();
    if (/^https?:\/\//i.test(rawHref)) continue;
    const [target, anchor] = rawHref.split('#');
    pushLink(decodeURIComponent(target || ''), anchor || null, 'markdown_link');
  }

  const paperRe = /\bPaper\s+(1[01]|[1-9])\b/g;
  while ((m = paperRe.exec(withoutCode)) !== null) {
    pushLink(`paper-${m[1]!}`, null, 'paper_ref');
  }

  return results;
}

function walkMarkdownFiles(rootDir: string): string[] {
  if (!fs.existsSync(rootDir)) return [];
  const results: string[] = [];
  const stack: string[] = [rootDir];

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
        if (IGNORED_DIRS.has(entry.name) || entry.name.startsWith('.st')) continue;
        stack.push(path.join(dir, entry.name));
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        const rel = path.relative(rootDir, path.join(dir, entry.name)).split(path.sep).join('/');
        results.push(rel);
      }
    }
  }
  return results.sort();
}

function resolveLinkTarget(
  srcRelPath: string,
  link: RawExtractedLink,
  allPathsSet: Set<string>,
  byStemLower: Map<string, string[]>,
  byTitleLower: Map<string, string[]>,
  paperHintMap: Map<string, string>,
): { dstPath: string | null; provenance: VaultEdgeProvenance } {
  const target = link.rawTarget.trim();
  const normalizedTarget = target.replace(/\\/g, '/').replace(/^\.\//, '');

  if (link.kind === 'markdown_link') {
    const srcDir = path.posix.dirname(srcRelPath);
    const resolved = path.posix.normalize(
      srcDir === '.' ? normalizedTarget : path.posix.join(srcDir, normalizedTarget),
    );
    if (allPathsSet.has(resolved)) {
      return { dstPath: resolved, provenance: 'EXTRACTED' };
    }
    if (allPathsSet.has(normalizedTarget)) {
      return { dstPath: normalizedTarget, provenance: 'EXTRACTED' };
    }
    return { dstPath: null, provenance: 'AMBIGUOUS' };
  }

  if (link.kind === 'paper_ref') {
    const hit = paperHintMap.get(normalizedTarget.toLowerCase());
    if (hit) {
      return { dstPath: hit, provenance: 'INFERRED' };
    }
    return { dstPath: null, provenance: 'AMBIGUOUS' };
  }

  const withMd = normalizedTarget.endsWith('.md') ? normalizedTarget : `${normalizedTarget}.md`;
  if (allPathsSet.has(withMd)) {
    return { dstPath: withMd, provenance: 'EXTRACTED' };
  }

  const stemLower = path.posix.basename(normalizedTarget, '.md').toLowerCase();
  const stemMatches = byStemLower.get(stemLower);
  if (stemMatches && stemMatches.length === 1) {
    return { dstPath: stemMatches[0]!, provenance: 'EXTRACTED' };
  }
  if (stemMatches && stemMatches.length > 1) {
    const srcTop = srcRelPath.split('/')[0];
    const sameTop = stemMatches.find((p) => p.split('/')[0] === srcTop);
    return { dstPath: sameTop || stemMatches[0]!, provenance: 'INFERRED' };
  }

  const titleMatches = byTitleLower.get(stemLower);
  if (titleMatches && titleMatches.length === 1) {
    return { dstPath: titleMatches[0]!, provenance: 'INFERRED' };
  }

  return { dstPath: null, provenance: 'AMBIGUOUS' };
}

function computePageRank(
  nodes: string[],
  edges: Array<{ src: string; dst: string }>,
  iterations = 20,
  damping = 0.85,
): Map<string, number> {
  const n = nodes.length;
  const ranks = new Map<string, number>();
  if (n === 0) return ranks;

  const outMap = new Map<string, string[]>();
  const inMap = new Map<string, string[]>();
  for (const node of nodes) {
    ranks.set(node, 1 / n);
    outMap.set(node, []);
    inMap.set(node, []);
  }

  for (const e of edges) {
    if (e.src === e.dst) continue;
    if (!outMap.has(e.src) || !inMap.has(e.dst)) continue;
    outMap.get(e.src)!.push(e.dst);
    inMap.get(e.dst)!.push(e.src);
  }

  for (let iter = 0; iter < iterations; iter++) {
    let danglingSum = 0;
    for (const node of nodes) {
      if ((outMap.get(node)?.length || 0) === 0) {
        danglingSum += ranks.get(node) || 0;
      }
    }
    const next = new Map<string, number>();
    const base = (1 - damping) / n + (damping * danglingSum) / n;
    for (const node of nodes) {
      let sum = 0;
      for (const src of inMap.get(node) || []) {
        const outDeg = outMap.get(src)?.length || 1;
        sum += (ranks.get(src) || 0) / outDeg;
      }
      next.set(node, base + damping * sum);
    }
    for (const [k, v] of next) ranks.set(k, v);
  }

  return ranks;
}

export function atomicWriteFileIfChanged(
  targetPath: string,
  content: string,
  tmpRoot: string = path.join(DEFAULT_DATA_DIR, '.tmp'),
): boolean {
  const nextHash = crypto.createHash('sha256').update(content, 'utf8').digest('hex');
  if (fs.existsSync(targetPath)) {
    const existing = fs.readFileSync(targetPath, 'utf8');
    const prevHash = crypto.createHash('sha256').update(existing, 'utf8').digest('hex');
    if (prevHash === nextHash) return false;
  }

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.mkdirSync(tmpRoot, { recursive: true });
  const tmpFile = path.join(
    tmpRoot,
    `.tmp-${path.basename(targetPath)}-${process.pid}-${crypto.randomBytes(4).toString('hex')}`,
  );
  fs.writeFileSync(tmpFile, content, 'utf8');
  try {
    fs.renameSync(tmpFile, targetPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EXDEV') {
      fs.copyFileSync(tmpFile, targetPath);
      fs.unlinkSync(tmpFile);
    } else {
      try {
        fs.unlinkSync(tmpFile);
      } catch {
        // ignore
      }
      throw err;
    }
  }
  return true;
}

export function generateVaultIndexMd(
  db: NodeDatabaseSync,
  opts?: { maxTokens?: number; publicOnly?: boolean },
): string {
  const maxTokens = opts?.maxTokens ?? 450;
  const publicOnly = opts?.publicOnly === true;

  const metaRows = db.prepare('SELECT key, value FROM meta').all() as Array<{
    key: string;
    value: string;
  }>;
  const meta = new Map(metaRows.map((r) => [r.key, r.value]));
  const treeSha = (meta.get('vault_tree_sha') || 'unknown').slice(0, 12);
  const generatedAt = meta.get('generated_at_utc') || new Date().toISOString();

  const whereClause = publicOnly ? 'WHERE do_not_project = 0' : '';
  const allNotes = db
    .prepare(
      `SELECT path, title, status, do_not_project, pagerank FROM notes ${whereClause} ORDER BY pagerank DESC`,
    )
    .all() as Array<{
    path: string;
    title: string;
    status: string;
    do_not_project: number;
    pagerank: number;
  }>;

  const folderCounts = new Map<string, number>();
  for (const n of allNotes) {
    const top = n.path.includes('/') ? n.path.split('/')[0]! : '(root)';
    folderCounts.set(top, (folderCounts.get(top) || 0) + 1);
  }
  const folderLines = [...folderCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 7)
    .map(([dir, count]) => `- \`${dir}/\` (${count})`);

  const paperFiles = allNotes.filter((n) => n.path.startsWith('Papers/'));
  const paperLines: string[] = [];
  for (const p of PAPERS_LEDGER) {
    const matched = paperFiles.find((f) => f.path.toLowerCase().includes(p.hint));
    if (matched) {
      paperLines.push(`- ${p.code}: ${p.summary}`);
    }
  }

  const topHubs = allNotes
    .filter((n) => !n.path.endsWith('/_INDEX.md') && n.path !== '_INDEX.md')
    .slice(0, 6)
    .map((n) => {
      const stem = path.posix.basename(n.path, '.md');
      return `- [[${stem}]] (\`${n.path}\`)`;
    });

  const sections: string[] = [
    '---',
    'title: ALETHEIORAMA Vault Map',
    'type: moc',
    `vault_tree_sha: "${treeSha}"`,
    `note_count: ${allNotes.length}`,
    `generated_at_utc: "${generatedAt}"`,
    'tags: [theia-memory, moc, index]',
    '---',
    '# ALETHEIORAMA Vault Map',
    `tree=\`${treeSha}\` · notes=${allNotes.length} · mode=${publicOnly ? 'public' : 'full'}`,
    '',
    '## Folders',
    ...(folderLines.length > 0 ? folderLines : ['- (empty vault)']),
  ];

  if (paperLines.length > 0) {
    sections.push('', '## Papers 1-11', ...paperLines);
  }

  if (topHubs.length > 0) {
    sections.push('', '## Top Hubs', ...topHubs);
  }

  let md = sections.join('\n').trim() + '\n';

  if (estimateTokens(md) > maxTokens) {
    const lines = md.split('\n');
    while (lines.length > 8 && estimateTokens(lines.join('\n')) > maxTokens) {
      lines.pop();
    }
    md = lines.join('\n').trim() + '\n';
  }

  return md;
}

export function rebuildVaultIndex(opts?: {
  vaultDir?: string;
  dbPath?: string;
  writeIndexMd?: boolean;
  tmpRoot?: string;
}): VaultIndexStats {
  const vaultDir = opts?.vaultDir ?? DEFAULT_VAULT_DIR;
  const dbPath = opts?.dbPath ?? DEFAULT_VAULT_GRAPH_DB_PATH;
  const writeIndexMd = opts?.writeIndexMd ?? true;
  const tmpRoot = opts?.tmpRoot ?? path.join(DEFAULT_DATA_DIR, '.tmp');

  const db = openVaultGraphDb(dbPath, vaultDir);
  try {
    const files = walkMarkdownFiles(vaultDir);
    const existingRows = db
      .prepare('SELECT path, sha256, mtime_ms FROM notes')
      .all() as Array<{ path: string; sha256: string; mtime_ms: number }>;
    const existingMap = new Map(existingRows.map((r) => [r.path, r]));

    const currentSet = new Set(files);
    const removedPaths = existingRows
      .map((r) => r.path)
      .filter((p) => !currentSet.has(p));

    let updatedNotes = 0;
    const rawLinksByPath = new Map<string, RawExtractedLink[]>();
    const titleByPath = new Map<string, string>();
    const treeHash = crypto.createHash('sha256');

    const upsertNote = db.prepare(`
      INSERT INTO notes (
        path, sha256, mtime_ms, title, summary, kind, status,
        do_not_project, editorial_state, word_count, pagerank
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0.0)
      ON CONFLICT(path) DO UPDATE SET
        sha256 = excluded.sha256,
        mtime_ms = excluded.mtime_ms,
        title = excluded.title,
        summary = excluded.summary,
        kind = excluded.kind,
        status = excluded.status,
        do_not_project = excluded.do_not_project,
        editorial_state = excluded.editorial_state,
        word_count = excluded.word_count
    `);
    const deleteTags = db.prepare('DELETE FROM tags WHERE path = ?');
    const insertTag = db.prepare('INSERT INTO tags (path, tag) VALUES (?, ?)');
    const deleteFts = db.prepare('DELETE FROM notes_fts WHERE path = ?');
    const insertFts = db.prepare(
      'INSERT INTO notes_fts (path, title, summary, body, tags) VALUES (?, ?, ?, ?, ?)',
    );
    const deleteNote = db.prepare('DELETE FROM notes WHERE path = ?');

    db.exec('BEGIN');
    try {
      for (const removed of removedPaths) {
        deleteNote.run(removed);
        deleteTags.run(removed);
        deleteFts.run(removed);
      }

      for (const relPath of files) {
        const fullPath = path.join(vaultDir, relPath);
        let stat: fs.Stats;
        let raw: string;
        try {
          stat = fs.statSync(fullPath);
          raw = fs.readFileSync(fullPath, 'utf8');
        } catch {
          continue;
        }
        const sha = crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
        treeHash.update(`${relPath}:${sha}\n`);

        const { fm, body } = parseVaultFrontmatter(raw);
        const { title, summary } = extractTitleAndSummary(relPath, fm, body);
        titleByPath.set(relPath, title);
        rawLinksByPath.set(relPath, extractNoteLinks(fm.links, body));

        const prev = existingMap.get(relPath);
        if (prev && prev.sha256 === sha) {
          continue;
        }

        updatedNotes++;
        const kind = (fm.kind || fm.type || 'note').toLowerCase();
        const status = (fm.status || 'active').toLowerCase();
        const doNotProject = fm.doNotProject ? 1 : 0;
        const editorialState = fm.editorial_state || (relPath.startsWith('_theia-memory/') ? 'AI_PROPOSED' : 'HUMAN');
        const wordCount = body.trim() ? body.trim().split(/\s+/).length : 0;

        upsertNote.run(
          relPath,
          sha,
          Math.floor(stat.mtimeMs),
          title,
          summary,
          kind,
          status,
          doNotProject,
          editorialState,
          wordCount,
        );

        const tagSet = new Set<string>([
          ...fm.tags.map((t) => t.replace(/^#/, '').toLowerCase()),
          ...extractInlineTags(body),
        ]);
        deleteTags.run(relPath);
        for (const tag of tagSet) {
          insertTag.run(relPath, tag);
        }

        deleteFts.run(relPath);
        insertFts.run(
          relPath,
          title,
          summary,
          body.slice(0, 12_000),
          [...tagSet].join(' '),
        );
      }

      const byStemLower = new Map<string, string[]>();
      const byTitleLower = new Map<string, string[]>();
      const paperHintMap = new Map<string, string>();
      for (const relPath of files) {
        const stemLower = path.posix.basename(relPath, '.md').toLowerCase();
        const list = byStemLower.get(stemLower) || [];
        list.push(relPath);
        byStemLower.set(stemLower, list);

        const title = (titleByPath.get(relPath) || '').toLowerCase();
        if (title) {
          const tList = byTitleLower.get(title) || [];
          tList.push(relPath);
          byTitleLower.set(title, tList);
        }

        if (relPath.startsWith('Papers/')) {
          const pm = stemLower.match(/^paper-(1[01]|[1-9])\b/);
          if (pm) {
            paperHintMap.set(`paper-${pm[1]!}`, relPath);
          }
        }
      }

      db.exec('DELETE FROM links');
      const insertLink = db.prepare(
        'INSERT INTO links (src_path, dst_path, raw_target, kind, anchor, provenance) VALUES (?, ?, ?, ?, ?, ?)',
      );
      const resolvedEdges: Array<{ src: string; dst: string }> = [];
      let extractedLinks = 0;
      let inferredLinks = 0;
      let ambiguousLinks = 0;

      for (const [srcPath, rawLinks] of rawLinksByPath) {
        for (const link of rawLinks) {
          const { dstPath, provenance } = resolveLinkTarget(
            srcPath,
            link,
            currentSet,
            byStemLower,
            byTitleLower,
            paperHintMap,
          );
          insertLink.run(srcPath, dstPath, link.rawTarget, link.kind, link.anchor, provenance);
          if (provenance === 'EXTRACTED') extractedLinks++;
          else if (provenance === 'INFERRED') inferredLinks++;
          else ambiguousLinks++;

          if (dstPath) {
            resolvedEdges.push({ src: srcPath, dst: dstPath });
          }
        }
      }

      const ranks = computePageRank(files, resolvedEdges);
      const updateRank = db.prepare('UPDATE notes SET pagerank = ? WHERE path = ?');
      for (const [p, rank] of ranks) {
        updateRank.run(rank, p);
      }

      const vaultTreeSha = treeHash.digest('hex');
      const generatedAtUtc = new Date().toISOString();
      const upsertMeta = db.prepare(
        'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      );
      upsertMeta.run('vault_tree_sha', vaultTreeSha);
      upsertMeta.run('note_count', String(files.length));
      upsertMeta.run('generated_at_utc', generatedAtUtc);

      db.exec('COMMIT');

      const dnpRow = db
        .prepare('SELECT COUNT(*) AS cnt FROM notes WHERE do_not_project = 1')
        .get() as { cnt: number };

      let indexMdTokens: number | undefined;
      let indexMdUpdated: boolean | undefined;
      if (writeIndexMd) {
        const indexMd = generateVaultIndexMd(db, { maxTokens: 450, publicOnly: false });
        indexMdTokens = estimateTokens(indexMd);
        const indexTarget = path.join(vaultDir, '_theia-memory', '_INDEX.md');
        indexMdUpdated = atomicWriteFileIfChanged(indexTarget, indexMd, tmpRoot);
      }

      return {
        dbPath,
        vaultDir,
        vaultTreeSha,
        noteCount: files.length,
        linkCount: extractedLinks + inferredLinks + ambiguousLinks,
        extractedLinks,
        inferredLinks,
        ambiguousLinks,
        doNotProjectCount: Number(dnpRow?.cnt || 0),
        updatedNotes,
        removedNotes: removedPaths.length,
        generatedAtUtc,
        indexMdTokens,
        indexMdUpdated,
      };
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  } finally {
    db.close();
  }
}

function sanitizeFtsQuery(query: string): string {
  const tokens = (query || '')
    .toLowerCase()
    .replace(/[^a-z0-9\u00c0-\u024f\s_-]+/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2)
    .slice(0, 8);
  if (tokens.length === 0) return '';
  return tokens.map((t) => `"${t.replace(/"/g, '')}"`).join(' OR ');
}

function matchesReadRoots(notePath: string, readRoots?: ReadonlyArray<string>): boolean {
  if (!readRoots || readRoots.length === 0) return true;
  const norm = notePath.replace(/\\/g, '/').replace(/^\/+/, '');
  return readRoots.some((root) => {
    const cleanRoot = root.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!cleanRoot || cleanRoot === '*') return true;
    return norm === cleanRoot || norm.startsWith(`${cleanRoot}/`);
  });
}

export function searchVaultFts(
  query: string,
  opts?: {
    dbPath?: string;
    vaultDir?: string;
    limit?: number;
    publicOnly?: boolean;
    readRoots?: ReadonlyArray<string>;
  },
): VaultFtsHit[] {
  const dbPath = opts?.dbPath ?? DEFAULT_VAULT_GRAPH_DB_PATH;
  const vaultDir = opts?.vaultDir ?? DEFAULT_VAULT_DIR;
  if (dbPath !== ':memory:' && !fs.existsSync(dbPath)) return [];

  const ftsQuery = sanitizeFtsQuery(query);
  if (!ftsQuery) return [];

  const limit = Math.max(1, Math.min(30, opts?.limit ?? 8));
  const db = openVaultGraphDb(dbPath, vaultDir);
  try {
    const rows = db
      .prepare(
        `
        SELECT
          n.path,
          n.title,
          n.summary,
          n.do_not_project,
          n.pagerank,
          bm25(notes_fts) AS rank
        FROM notes_fts
        JOIN notes n ON n.path = notes_fts.path
        WHERE notes_fts MATCH ?
          ${opts?.publicOnly ? 'AND n.do_not_project = 0' : ''}
        ORDER BY rank ASC
        LIMIT ?
      `,
      )
      .all(ftsQuery, limit * 3) as Array<{
      path: string;
      title: string;
      summary: string;
      do_not_project: number;
      pagerank: number;
      rank: number;
    }>;

    const hits: VaultFtsHit[] = [];
    for (const r of rows) {
      if (!matchesReadRoots(r.path, opts?.readRoots)) continue;
      const stem = path.posix.basename(r.path, '.md');
      const score = Number((1 / (1 + Math.max(0, Math.abs(r.rank)))).toFixed(4));
      hits.push({
        path: r.path,
        title: r.title,
        summary: r.summary,
        wikilink: `[[${stem}]]`,
        score,
        doNotProject: r.do_not_project === 1,
        pagerank: r.pagerank,
      });
      if (hits.length >= limit) break;
    }
    return hits;
  } finally {
    db.close();
  }
}

export function getVaultNeighbors(
  notePath: string,
  opts?: {
    dbPath?: string;
    vaultDir?: string;
    limit?: number;
    publicOnly?: boolean;
    readRoots?: ReadonlyArray<string>;
  },
): VaultNeighborResult[] {
  const dbPath = opts?.dbPath ?? DEFAULT_VAULT_GRAPH_DB_PATH;
  const vaultDir = opts?.vaultDir ?? DEFAULT_VAULT_DIR;
  if (dbPath !== ':memory:' && !fs.existsSync(dbPath)) return [];

  const limit = Math.max(1, Math.min(20, opts?.limit ?? 8));
  const db = openVaultGraphDb(dbPath, vaultDir);
  try {
    const outRows = db
      .prepare(
        `
        SELECT n.*, l.provenance, l.kind AS link_kind
        FROM links l
        JOIN notes n ON n.path = l.dst_path
        WHERE l.src_path = ?
          ${opts?.publicOnly ? 'AND n.do_not_project = 0' : ''}
        ORDER BY n.pagerank DESC
        LIMIT ?
      `,
      )
      .all(notePath, limit) as Array<Record<string, unknown>>;

    const inRows = db
      .prepare(
        `
        SELECT n.*, l.provenance, l.kind AS link_kind
        FROM links l
        JOIN notes n ON n.path = l.src_path
        WHERE l.dst_path = ?
          ${opts?.publicOnly ? 'AND n.do_not_project = 0' : ''}
        ORDER BY n.pagerank DESC
        LIMIT ?
      `,
      )
      .all(notePath, limit) as Array<Record<string, unknown>>;

    const seen = new Set<string>();
    const results: VaultNeighborResult[] = [];
    const pushRow = (r: Record<string, unknown>, direction: 'in' | 'out') => {
      const p = String(r.path || '');
      if (!p || seen.has(p) || !matchesReadRoots(p, opts?.readRoots)) return;
      seen.add(p);
      results.push({
        direction,
        provenance: String(r.provenance || 'INFERRED') as VaultEdgeProvenance,
        kind: String(r.link_kind || 'wikilink'),
        note: {
          path: p,
          sha256: String(r.sha256 || ''),
          mtimeMs: Number(r.mtime_ms || 0),
          title: String(r.title || ''),
          summary: String(r.summary || ''),
          kind: String(r.kind || 'note'),
          status: String(r.status || 'active'),
          doNotProject: Number(r.do_not_project || 0) === 1,
          editorialState: String(r.editorial_state || 'HUMAN'),
          wordCount: Number(r.word_count || 0),
          pagerank: Number(r.pagerank || 0),
          tags: [],
        },
      });
    };

    for (const r of inRows) pushRow(r, 'in');
    for (const r of outRows) pushRow(r, 'out');
    return results.sort((a, b) => b.note.pagerank - a.note.pagerank).slice(0, limit);
  } finally {
    db.close();
  }
}

export function getVaultGraphSummary(opts?: {
  dbPath?: string;
  vaultDir?: string;
}): {
  exists: boolean;
  noteCount: number;
  linkCount: number;
  doNotProjectCount: number;
  vaultTreeSha: string | null;
  generatedAtUtc: string | null;
} {
  const dbPath = opts?.dbPath ?? DEFAULT_VAULT_GRAPH_DB_PATH;
  const vaultDir = opts?.vaultDir ?? DEFAULT_VAULT_DIR;
  if (dbPath !== ':memory:' && !fs.existsSync(dbPath)) {
    return {
      exists: false,
      noteCount: 0,
      linkCount: 0,
      doNotProjectCount: 0,
      vaultTreeSha: null,
      generatedAtUtc: null,
    };
  }
  const db = openVaultGraphDb(dbPath, vaultDir);
  try {
    const notes = db.prepare('SELECT COUNT(*) AS cnt FROM notes').get() as { cnt: number };
    const links = db.prepare('SELECT COUNT(*) AS cnt FROM links').get() as { cnt: number };
    const dnp = db
      .prepare('SELECT COUNT(*) AS cnt FROM notes WHERE do_not_project = 1')
      .get() as { cnt: number };
    const metaRows = db.prepare('SELECT key, value FROM meta').all() as Array<{
      key: string;
      value: string;
    }>;
    const meta = new Map(metaRows.map((r) => [r.key, r.value]));
    return {
      exists: true,
      noteCount: Number(notes?.cnt || 0),
      linkCount: Number(links?.cnt || 0),
      doNotProjectCount: Number(dnp?.cnt || 0),
      vaultTreeSha: meta.get('vault_tree_sha') || null,
      generatedAtUtc: meta.get('generated_at_utc') || null,
    };
  } finally {
    db.close();
  }
}