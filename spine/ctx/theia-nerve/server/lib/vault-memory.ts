/**
 * Dual-Speed Obsidian-First Vault Memory (ALETHEIORAMA + tobi/qmd :8181)
 *
 * - Strictly read-only outside ALETHEIORAMA/_theia-memory/
 * - Fast Path (Explicit): `saveFounderMemory()` (`memory_save` tool) with deterministic
 *   receipts, canonical YAML frontmatter, per-file mutex, and Syncthing-safe atomic writes
 *   under `_theia-memory/Memory/{Profile,Preferences,Projects/<slug>,Episodes/YYYY-MM}.md`.
 * - Fast Path (Implicit): `stageMemoryCandidatesFromTurn()` non-blocking async JEV staging
 *   into `/srv/aletheia/data/memory-candidates.jsonl` with confidence gating (>= 0.70).
 * - QMD HTTP Client: routes search through live `http://127.0.0.1:8181/mcp` (`rerank: false`)
 *   with clean fallback to `vault-graph.sqlite` FTS5 and CLI `qmd search`.
 * - Slow Path: `distillFounderMemoryCandidates()` deduplication, contradiction Gate A staging
 *   (`supersedes`), and deterministic `<= 350`-token `/srv/aletheia/data/working-memory.md` compiler.
 *
 * @module
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  assertModelAllowed,
  computeRealUsageCost,
  getOpenRouterApiKey,
  getOpenRouterBaseUrl,
  resolveEnvVar,
  type RealTokenUsage,
} from './openrouter-pricing.js';
import {
  atomicWriteFileIfChanged,
  estimateTokens,
  getVaultNeighbors,
  searchVaultFts,
} from './aletheia-vault-index.js';
import {
  jevExtractMemoryCandidates,
  type JevCallOptions,
  type MemoryCandidateKind,
} from './aletheia-jev.js';
import {
  readDreamConsolidationsFile,
  writeDreamConsolidationsFileAtomic,
  type DreamConsolidationProposal,
} from './dream-consolidations.js';

const execFileAsync = promisify(execFile);

export const ALETHEIA_VAULT_DIR = resolveEnvVar('ALETHEIA_VAULT_DIR', '/srv/aletheia/vault/ALETHEIORAMA');
export const THEIA_MEMORY_DIR = path.join(ALETHEIA_VAULT_DIR, '_theia-memory');
export const THEIA_CANONICAL_MEMORY_DIR = path.join(THEIA_MEMORY_DIR, 'Memory');
export const THEIA_SESSIONS_DIR = path.join(THEIA_MEMORY_DIR, 'sessions');
export const THEIA_INDEX_PATH = path.join(THEIA_MEMORY_DIR, '_INDEX.md');
export const QMD_CACHE_HOME = resolveEnvVar('QMD_CACHE_HOME', '/srv/aletheia/data');
export const QMD_CONFIG_HOME = resolveEnvVar('QMD_CONFIG_HOME', '/srv/aletheia/data/qmd-config');
export const QMD_HTTP_URL = resolveEnvVar('ALETHEIA_QMD_HTTP_URL', 'http://127.0.0.1:8181');
export const ALETHEIA_DATA_DIR = resolveEnvVar('ALETHEIA_DATA_DIR', '/srv/aletheia/data');
export const ALETHEIA_PROMPTS_DIR = resolveEnvVar('ALETHEIA_PROMPTS_DIR', '/srv/aletheia/prompts');
export const MEMORY_CANDIDATES_PATH = path.join(ALETHEIA_DATA_DIR, 'memory-candidates.jsonl');
export const WORKING_MEMORY_MD_PATH = path.join(ALETHEIA_DATA_DIR, 'working-memory.md');
export const WORKING_MEMORY_MAX_TOKENS = 350;

const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'if', 'then', 'else', 'when', 'at', 'by', 'for', 'with',
  'about', 'against', 'between', 'into', 'through', 'during', 'before', 'after', 'above', 'below',
  'to', 'from', 'up', 'down', 'in', 'out', 'on', 'off', 'over', 'under', 'again', 'further',
  'once', 'here', 'there', 'where', 'why', 'how', 'all', 'any', 'both', 'each', 'few', 'more',
  'most', 'other', 'some', 'such', 'no', 'nor', 'not', 'only', 'own', 'same', 'so', 'than',
  'too', 'very', 'can', 'will', 'just', 'should', 'now', 'what', 'which', 'who', 'whom', 'this',
  'that', 'these', 'those', 'am', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have',
  'has', 'had', 'do', 'does', 'did', 'doing', 'would', 'could', 'might', 'must', 'shall',
  'you', 'your', 'yours', 'me', 'my', 'mine', 'we', 'our', 'ours', 'they', 'their', 'it', 'its',
  'tell', 'know', 'please', 'hey', 'hi', 'hello', 'theia', 'currently', 'right', 'also', 'really',
]);

// Per-file mutex to serialize Syncthing-safe atomic writes
const fileLocks = new Map<string, Promise<void>>();
async function withFileMutex<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = fileLocks.get(key) || Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => next);
  fileLocks.set(key, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (fileLocks.get(key) === chained) {
      fileLocks.delete(key);
    }
  }
}

export interface VaultSearchHit {
  docid: string;
  score: number;
  file: string;
  title: string;
  wikilink: string;
  snippet: string;
  source?: 'qmd_http' | 'vault_fts' | 'qmd_cli' | 'graph_neighbor';
}

export interface VaultRecallResult {
  contextBlock: string;
  citations: string[];
  hits: VaultSearchHit[];
}

export interface QmdHttpSearchOptions {
  baseUrl?: string;
  limit?: number;
  intent?: string;
  includeVector?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  publicOnly?: boolean;
  readRoots?: ReadonlyArray<string>;
  vaultDir?: string;
  vaultGraphDbPath?: string;
}

function qmdEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    XDG_CACHE_HOME: QMD_CACHE_HOME,
    XDG_CONFIG_HOME: QMD_CONFIG_HOME,
    QMD_FORCE_CPU: '1',
  };
}

function cleanSnippet(raw: string, maxLen = 280): string {
  const lines = raw
    .split(/\r?\n/)
    .filter((l) => !l.startsWith('@@ ') && l.trim() !== '---')
    .map((l) => l.replace(/^\d+:\s*/, '').trim())
    .filter(Boolean);
  const joined = lines.join(' ').replace(/\s+/g, ' ').trim();
  return joined.length > maxLen ? `${joined.slice(0, maxLen - 1)}…` : joined;
}

function normalizeVaultRelPath(fileUri: string): string {
  return fileUri
    .replace(/^qmd:\/\/[^/]+\//i, '')
    .replace(/^aletheiorama\//i, '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
}

function extractNoteTitle(fileUri: string, rawTitle?: string): string {
  const cleanTitle = (rawTitle || '').trim();
  if (cleanTitle && cleanTitle !== 'README' && cleanTitle !== 'Index') {
    return cleanTitle;
  }
  const normalized = normalizeVaultRelPath(fileUri);
  const base = path.basename(normalized, '.md');
  if (normalized.includes('Debby Research/Index.md')) return 'Index';
  return base || cleanTitle || 'Note';
}

function extractSearchTerms(query: string): string[] {
  const tokens = query
    .toLowerCase()
    .replace(/[^a-z0-9\u00c0-\u024f\s_-]+/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3 && !STOPWORDS.has(t));
  return [...new Set(tokens)].slice(0, 6);
}

function parseMcpSseOrJson(rawBody: string): Record<string, unknown> | null {
  const trimmed = (rawBody || '').trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{')) {
    try {
      return JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  // Parse SSE `data: {...}` frames
  const lines = trimmed.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!.trim();
    if (line.startsWith('data:')) {
      const payload = line.slice(5).trim();
      if (!payload) continue;
      try {
        return JSON.parse(payload) as Record<string, unknown>;
      } catch {
        // continue
      }
    }
  }
  return null;
}

function matchesReadRoots(relPath: string, readRoots?: ReadonlyArray<string>): boolean {
  if (!readRoots || readRoots.length === 0) return true;
  const norm = normalizeVaultRelPath(relPath);
  return readRoots.some((root) => {
    const cleanRoot = root.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!cleanRoot || cleanRoot === '*') return true;
    return norm === cleanRoot || norm.startsWith(`${cleanRoot}/`);
  });
}

function noteHasDoNotProject(relPath: string, vaultDir: string): boolean {
  try {
    const full = path.join(vaultDir, normalizeVaultRelPath(relPath));
    if (!fs.existsSync(full)) return false;
    const head = fs.readFileSync(full, 'utf8').slice(0, 1200);
    return /^doNotProject:\s*true\b/im.test(head) || /^do_not_project:\s*true\b/im.test(head);
  } catch {
    return false;
  }
}

export async function queryQmdHttp(
  query: string,
  opts?: QmdHttpSearchOptions,
): Promise<VaultSearchHit[] | null> {
  const q = (query || '').trim();
  if (!q) return [];

  const baseUrl = (opts?.baseUrl || QMD_HTTP_URL).replace(/\/$/, '');
  const limit = Math.max(1, Math.min(20, opts?.limit ?? 5));
  const timeoutMs = Math.max(500, Math.min(12_000, opts?.timeoutMs ?? 4500));
  const fetchFn = opts?.fetchImpl ?? fetch;
  const vaultDir = opts?.vaultDir ?? ALETHEIA_VAULT_DIR;

  const searches: Array<{ type: 'lex' | 'vec'; query: string }> = [
    { type: 'lex', query: q },
  ];
  if (opts?.includeVector) {
    searches.push({ type: 'vec', query: q });
  }

  try {
    const res = await fetchFn(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: Date.now(),
        method: 'tools/call',
        params: {
          name: 'query',
          arguments: {
            searches,
            collections: ['aletheiorama'],
            intent: opts?.intent || `Vault recall for: ${q.slice(0, 120)}`,
            limit: opts?.publicOnly || opts?.readRoots ? Math.min(20, limit * 2) : limit,
            rerank: false,
          },
        },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) return null;
    const raw = await res.text();
    const parsed = parseMcpSseOrJson(raw);
    const resultObj = parsed?.result as Record<string, unknown> | undefined;
    const structured = resultObj?.structuredContent as Record<string, unknown> | undefined;
    const results = Array.isArray(structured?.results)
      ? (structured!.results as Array<Record<string, unknown>>)
      : [];

    const hits: VaultSearchHit[] = [];
    for (const item of results) {
      const fileRaw = String(item.file || '');
      if (!fileRaw) continue;
      const rel = normalizeVaultRelPath(fileRaw);
      if (!matchesReadRoots(rel, opts?.readRoots)) continue;
      if (opts?.publicOnly && noteHasDoNotProject(rel, vaultDir)) continue;

      const title = extractNoteTitle(rel, typeof item.title === 'string' ? item.title : undefined);
      hits.push({
        docid: String(item.docid || ''),
        score: typeof item.score === 'number' ? item.score : 0,
        file: rel,
        title,
        wikilink: `[[${path.posix.basename(rel, '.md')}]]`,
        snippet: cleanSnippet(String(item.snippet || ''), 280),
        source: 'qmd_http',
      });
      if (hits.length >= limit) break;
    }
    return hits;
  } catch {
    return null;
  }
}

async function runQmdCliFallback(searchQuery: string, limit: number): Promise<VaultSearchHit[]> {
  const q = searchQuery.trim();
  if (!q) return [];
  try {
    const { stdout } = await execFileAsync(
      'qmd',
      ['search', q, '-c', 'aletheiorama', '-n', String(limit), '--format', 'json'],
      { env: qmdEnv(), timeout: 5000, maxBuffer: 512 * 1024 },
    );
    const parsed = JSON.parse(stdout || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item.file === 'string')
      .map((item) => {
        const rel = normalizeVaultRelPath(String(item.file));
        const title = extractNoteTitle(rel, item.title);
        return {
          docid: String(item.docid || ''),
          score: typeof item.score === 'number' ? item.score : 0,
          file: rel,
          title,
          wikilink: `[[${path.posix.basename(rel, '.md')}]]`,
          snippet: cleanSnippet(String(item.snippet || ''), 280),
          source: 'qmd_cli' as const,
        };
      });
  } catch {
    return [];
  }
}

export async function searchVaultWithQmd(
  query: string,
  maxHits = 5,
  opts?: QmdHttpSearchOptions,
): Promise<VaultSearchHit[]> {
  const terms = extractSearchTerms(query);
  const primaryQuery = terms.length > 0 ? terms.slice(0, 5).join(' ') : query.trim();
  if (!primaryQuery) return [];

  // 1. Primary path: live QMD HTTP daemon (:8181)
  const httpHits = await queryQmdHttp(primaryQuery, {
    ...opts,
    limit: maxHits,
  });
  if (httpHits !== null) {
    if (httpHits.length > 0) return httpHits.slice(0, maxHits);
    // If multi-term lex missed, try individual top terms on HTTP before giving up
    if (terms.length > 1) {
      const byFile = new Map<string, VaultSearchHit>();
      const subResults = await Promise.all(
        terms.slice(0, 3).map((t) => queryQmdHttp(t, { ...opts, limit: 3 })),
      );
      for (const list of subResults) {
        if (!list) continue;
        for (const h of list) {
          const prev = byFile.get(h.file);
          if (!prev || h.score > prev.score) byFile.set(h.file, h);
        }
      }
      if (byFile.size > 0) {
        return [...byFile.values()].sort((a, b) => b.score - a.score).slice(0, maxHits);
      }
    }
    return [];
  }

  // 2. Fallback A: local zero-daemon SQLite FTS5 (`vault-graph.sqlite`)
  const ftsHits = searchVaultFts(primaryQuery, {
    dbPath: opts?.vaultGraphDbPath,
    vaultDir: opts?.vaultDir ?? ALETHEIA_VAULT_DIR,
    limit: maxHits,
    publicOnly: opts?.publicOnly,
    readRoots: opts?.readRoots,
  });
  if (ftsHits.length > 0) {
    return ftsHits.map((h) => ({
      docid: '',
      score: h.score,
      file: h.path,
      title: h.title,
      wikilink: h.wikilink,
      snippet: h.summary,
      source: 'vault_fts' as const,
    }));
  }

  // 3. Fallback B: CLI `qmd search` (only when HTTP & FTS unavailable)
  const cliHits = await runQmdCliFallback(primaryQuery, maxHits);
  return cliHits
    .filter((h) => matchesReadRoots(h.file, opts?.readRoots))
    .filter((h) => !(opts?.publicOnly && noteHasDoNotProject(h.file, opts?.vaultDir ?? ALETHEIA_VAULT_DIR)))
    .slice(0, maxHits);
}

async function readIndexOverview(indexPath = THEIA_INDEX_PATH): Promise<string> {
  try {
    if (!fs.existsSync(indexPath)) return '';
    const raw = await fsp.readFile(indexPath, 'utf-8');
    // Remove YAML frontmatter; NEVER apply the legacy 480-char truncation clip.
    // Layer-0 `_INDEX.md` is already capped at <= 450 tokens (~1,800 chars).
    return raw.replace(/^---[\s\S]*?---\s*/m, '').trim();
  } catch {
    return '';
  }
}

const TRIVIAL_GREETING_RE =
  /^(?:hi|hello|hey|yo|ok|okay|yes|no|yep|nope|thanks|thank you|cool|nice|good|sure|reply with ok only)[.!?\s]*$/i;

export async function recallVaultContext(
  userQuery: string,
  mode: 'talk' | 'deep' = 'talk',
  opts?: {
    publicOnly?: boolean;
    readRoots?: ReadonlyArray<string>;
    indexPath?: string;
    qmdOpts?: QmdHttpSearchOptions;
  },
): Promise<VaultRecallResult> {
  const normalizedQuery = (userQuery || '').trim();
  if (!normalizedQuery || TRIVIAL_GREETING_RE.test(normalizedQuery)) {
    return { contextBlock: '', citations: [], hits: [] };
  }

  const maxHits = mode === 'deep' ? 8 : 5;
  const maxTotalChars = mode === 'deep' ? 9500 : 6000;

  const [indexOverview, hits] = await Promise.all([
    readIndexOverview(opts?.indexPath),
    searchVaultWithQmd(normalizedQuery, maxHits, {
      ...opts?.qmdOpts,
      publicOnly: opts?.publicOnly,
      readRoots: opts?.readRoots,
    }),
  ]);

  // 1-hop backlink expansion from vault-graph.sqlite for top hits (up to +3 neighbors)
  const expandedNeighbors: VaultSearchHit[] = [];
  if (hits.length > 0) {
    const seenFiles = new Set(hits.map((h) => h.file));
    for (const h of hits.slice(0, 2)) {
      const neighbors = getVaultNeighbors(h.file, {
        dbPath: opts?.qmdOpts?.vaultGraphDbPath,
        vaultDir: opts?.qmdOpts?.vaultDir ?? ALETHEIA_VAULT_DIR,
        limit: 2,
        publicOnly: opts?.publicOnly,
        readRoots: opts?.readRoots,
      });
      for (const n of neighbors) {
        if (seenFiles.has(n.note.path)) continue;
        seenFiles.add(n.note.path);
        const stem = path.posix.basename(n.note.path, '.md');
        expandedNeighbors.push({
          docid: '',
          score: Number((n.note.pagerank || 0.01).toFixed(4)),
          file: n.note.path,
          title: n.note.title,
          wikilink: `[[${stem}]]`,
          snippet: `[1-hop ${n.direction}-link, ${n.provenance}] ${n.note.summary}`,
          source: 'graph_neighbor',
        });
        if (expandedNeighbors.length >= 3) break;
      }
      if (expandedNeighbors.length >= 3) break;
    }
  }

  const allHits = [...hits, ...expandedNeighbors];
  if (!indexOverview && allHits.length === 0) {
    return { contextBlock: '', citations: [], hits: [] };
  }

  const vaultRoot = opts?.qmdOpts?.vaultDir ?? ALETHEIA_VAULT_DIR;
  const wantsPaperInventory =
    /(?:\bpapers?\b|\bdebby\b|\bpalamas\b|\borthodoxy\b|\btrinity\b|\bmodal\b)/i.test(normalizedQuery) &&
    fs.existsSync(path.join(vaultRoot, 'Papers', 'README.md'));
  const lines: string[] = [
    '## Obsidian Vault Memory (ALETHEIORAMA)',
    'Use this compact vault context when relevant and cite notes inline with `[[Note Title]]`. Never invent vault facts not present here.',
    ...(wantsPaperInventory
      ? ['Route tip: For Papers 1–11 titles, status, and targets, call `read_vault_note` on `Papers/README.md` first before broad `search_vault` sweeps.']
      : []),
  ];

  if (allHits.length > 0) {
    lines.push('', '### Retrieved Vault Snippets');
    for (const h of allHits) {
      const rel = normalizeVaultRelPath(h.file);
      lines.push(`- ${h.wikilink} (\`${rel}\`): ${h.snippet}`);
    }
  }

  if (indexOverview) {
    const compactIndex = indexOverview.length > 1600
      ? `${indexOverview.slice(0, 1600).trim()}...`
      : indexOverview;
    lines.push('', '### Vault Map (`[[_INDEX]]`)', compactIndex);
  }

  let block = lines.join('\n').trim();
  if (block.length > maxTotalChars) {
    // Trim cleanly at newline boundary instead of mid-sentence clipping
    const cut = block.slice(0, maxTotalChars);
    const lastNl = cut.lastIndexOf('\n');
    block = (lastNl > 400 ? cut.slice(0, lastNl) : cut).trim();
  }

  return {
    contextBlock: block,
    citations: allHits.map((h) => h.wikilink),
    hits: allHits,
  };
}

// ── Fast Path (Explicit): `memory_save` Canonical Writer ─────────────

export interface MemorySaveInput {
  kind: MemoryCandidateKind;
  fact: string;
  project_slug?: string;
  supersedes?: string | null;
  do_not_project?: boolean;
  source_session?: string;
  confidence?: number;
  editorial_state?: 'CONFIRMED' | 'AI_PROPOSED';
  tags?: string[];
  vaultDir?: string;
  dataDir?: string;
  promptsDir?: string;
  skipMemoryMdCompile?: boolean;
}

export interface MemorySaveReceipt {
  ok: true;
  id: string;
  kind: MemoryCandidateKind;
  vaultRelativePath: string;
  fullPath: string;
  wikilink: string;
  confidence: number;
  editorial_state: 'CONFIRMED' | 'AI_PROPOSED';
  doNotProject: boolean;
  supersedes: string | null;
  memoryMdUpdated: boolean;
  createdAt: string;
}

function formatAucklandDate(date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Pacific/Auckland',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const y = parts.find((p) => p.type === 'year')?.value || '2026';
    const m = parts.find((p) => p.type === 'month')?.value || '12';
    const d = parts.find((p) => p.type === 'day')?.value || '06';
    return `${y}-${m}-${d}`;
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

function formatAucklandTimestamp(date = new Date()): string {
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Pacific/Auckland',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const get = (t: string) => fmt.find((p) => p.type === t)?.value || '00';
    return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}:${get('second')}+13:00`;
  } catch {
    return date.toISOString();
  }
}

function sanitizeProjectSlug(raw?: string): string {
  const cleaned = String(raw || 'general')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || 'general';
}

function yamlEscape(val: string): string {
  return JSON.stringify(val.replace(/\r?\n/g, ' ').trim());
}

function resolveCanonicalMemoryTarget(
  kind: MemoryCandidateKind,
  vaultDir: string,
  projectSlug?: string,
  now = new Date(),
): { relativePath: string; fullPath: string; title: string; defaultDoNotProject: boolean } {
  const memoryRoot = path.join(vaultDir, '_theia-memory', 'Memory');
  let relSubPath: string;
  let title: string;
  let defaultDoNotProject: boolean;

  if (kind === 'profile') {
    relSubPath = 'Profile.md';
    title = 'Founder Profile';
    defaultDoNotProject = true;
  } else if (kind === 'preference') {
    relSubPath = 'Preferences.md';
    title = 'Founder Communication & Workflow Preferences';
    defaultDoNotProject = true;
  } else if (kind === 'project') {
    const slug = sanitizeProjectSlug(projectSlug);
    relSubPath = path.posix.join('Projects', `${slug}.md`);
    title = `Project Memory: ${slug}`;
    defaultDoNotProject = false;
  } else {
    const ym = formatAucklandDate(now).slice(0, 7);
    relSubPath = path.posix.join('Episodes', `${ym}.md`);
    title = `Memory Episodes (${ym})`;
    defaultDoNotProject = true;
  }

  const fullPath = path.resolve(memoryRoot, relSubPath);
  const resolvedRoot = path.resolve(memoryRoot);
  if (!fullPath.startsWith(resolvedRoot + path.sep)) {
    throw new Error(`Refused to write memory note outside _theia-memory/Memory/: ${fullPath}`);
  }

  return {
    relativePath: `_theia-memory/Memory/${relSubPath}`,
    fullPath,
    title,
    defaultDoNotProject,
  };
}

function buildCanonicalFrontmatter(params: {
  id: string;
  title: string;
  kind: MemoryCandidateKind;
  confidence: number;
  sourceSession: string;
  createdAt: string;
  lastVerified: string;
  supersedes: string | null;
  doNotProject: boolean;
  editorialState: 'CONFIRMED' | 'AI_PROPOSED';
  tags: string[];
}): string {
  const tagList = [...new Set(['theia-memory', params.kind, ...params.tags])];
  return [
    '---',
    `id: ${params.id}`,
    `title: ${yamlEscape(params.title)}`,
    `kind: ${params.kind}`,
    `confidence: ${Number(params.confidence.toFixed(2))}`,
    `source_session: ${yamlEscape(params.sourceSession)}`,
    `created_at: ${yamlEscape(params.createdAt)}`,
    `last_verified: ${yamlEscape(params.lastVerified)}`,
    `supersedes: ${params.supersedes ? yamlEscape(params.supersedes) : 'null'}`,
    `doNotProject: ${params.doNotProject ? 'true' : 'false'}`,
    `editorial_state: ${params.editorialState}`,
    `tags: [${tagList.join(', ')}]`,
    'links: ["[[_INDEX]]"]',
    '---',
  ].join('\n');
}

export async function saveFounderMemory(input: MemorySaveInput): Promise<MemorySaveReceipt> {
  const fact = String(input.fact || '').replace(/\s+/g, ' ').trim();
  if (fact.length < 4) {
    throw new Error('memory_save requires a non-empty fact (at least 4 characters).');
  }

  const vaultDir = input.vaultDir ?? ALETHEIA_VAULT_DIR;
  const dataDir = input.dataDir ?? ALETHEIA_DATA_DIR;
  const promptsDir = input.promptsDir ?? ALETHEIA_PROMPTS_DIR;
  const now = new Date();
  const dateCompact = formatAucklandDate(now).replace(/-/g, '');
  const id = `mem-${dateCompact}-${crypto.randomBytes(3).toString('hex')}`;
  const ts = formatAucklandTimestamp(now);
  const confidence =
    typeof input.confidence === 'number' && Number.isFinite(input.confidence)
      ? Math.max(0, Math.min(1, input.confidence))
      : 1.0;
  const editorialState = input.editorial_state ?? 'CONFIRMED';
  const sourceSession = (input.source_session || 'talk:live').trim();
  const supersedes = input.supersedes ? String(input.supersedes).trim() : null;

  const target = resolveCanonicalMemoryTarget(input.kind, vaultDir, input.project_slug, now);
  const doNotProject =
    typeof input.do_not_project === 'boolean' ? input.do_not_project : target.defaultDoNotProject;

  await withFileMutex(target.fullPath, async () => {
    const tmpRoot = path.join(dataDir, '.tmp');
    const dateTimeLabel = `${formatAucklandDate(now)} ${ts.slice(11, 16)} NZDT`;
    const metaLine = `- **id:** \`${id}\` | **confidence:** ${confidence.toFixed(2)} | **state:** \`${editorialState}\` | **source:** \`${sourceSession}\` | **last_verified:** ${ts}${supersedes ? ` | **supersedes:** \`${supersedes}\`` : ''}`;

    const entryBlock =
      input.kind === 'episode'
        ? [`### [${id}] ${dateTimeLabel}`, metaLine, '', fact, ''].join('\n')
        : [`- **[${id}]** (${editorialState}, conf=${confidence.toFixed(2)}, verified=${formatAucklandDate(now)}${supersedes ? `, supersedes=${supersedes}` : ''}): ${fact}`].join('\n');

    let nextContent: string;
    if (fs.existsSync(target.fullPath)) {
      let existing = await fsp.readFile(target.fullPath, 'utf8');
      // Mark superseded entry if referenced
      if (supersedes && existing.includes(supersedes) && !existing.includes(`[superseded by ${id}]`)) {
        existing = existing.replace(
          new RegExp(`(\\[${supersedes.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\])`),
          `$1 [superseded by ${id}]`,
        );
      }
      // Update last_verified in frontmatter
      if (/^last_verified:/m.test(existing)) {
        existing = existing.replace(/^last_verified:.*$/m, `last_verified: ${yamlEscape(ts)}`);
      }
      nextContent = `${existing.trimEnd()}\n${input.kind === 'episode' ? '\n' : ''}${entryBlock}\n`;
    } else {
      const fm = buildCanonicalFrontmatter({
        id,
        title: target.title,
        kind: input.kind,
        confidence,
        sourceSession,
        createdAt: ts,
        lastVerified: ts,
        supersedes,
        doNotProject,
        editorialState,
        tags: input.tags || [],
      });
      nextContent = [fm, '', `# ${target.title}`, '', entryBlock, ''].join('\n');
    }

    atomicWriteFileIfChanged(target.fullPath, nextContent, tmpRoot);
  });

  let memoryMdUpdated = false;
  if (
    !input.skipMemoryMdCompile &&
    (input.kind === 'profile' || input.kind === 'preference' || input.kind === 'project')
  ) {
    const compiled = compileWorkingMemoryMd({
      vaultDir,
      memoryMdPath: path.join(dataDir, 'working-memory.md'),
      dataDir,
    });
    memoryMdUpdated = compiled.updated;
  }

  const stem = path.posix.basename(target.relativePath, '.md');
  return {
    ok: true,
    id,
    kind: input.kind,
    vaultRelativePath: target.relativePath,
    fullPath: target.fullPath,
    wikilink: `[[${stem}]]`,
    confidence,
    editorial_state: editorialState,
    doNotProject,
    supersedes,
    memoryMdUpdated,
    createdAt: ts,
  };
}

// ── Fast Path (Implicit): Async JEV Candidate Staging ────────────────

export interface StagedMemoryCandidate {
  id: string;
  kind: MemoryCandidateKind;
  fact: string;
  project_slug?: string;
  confidence: number;
  priority: 'normal' | 'high';
  status: 'STAGED' | 'PROMOTED' | 'CONFLICT_STAGED' | 'DUPLICATE' | 'DROPPED';
  reason: string;
  source_session: string;
  created_at: string;
}

export async function stageMemoryCandidatesFromTurn(params: {
  userMessage: string;
  assistantReply?: string;
  sessionKey?: string;
  candidatesPath?: string;
  jevOpts?: JevCallOptions;
}): Promise<{
  stagedCount: number;
  droppedCount: number;
  staged: StagedMemoryCandidate[];
}> {
  const candidatesPath = params.candidatesPath ?? MEMORY_CANDIDATES_PATH;
  const extraction = await jevExtractMemoryCandidates(
    {
      userMessage: params.userMessage,
      assistantReply: params.assistantReply,
      sessionKey: params.sessionKey,
    },
    params.jevOpts,
  );

  if (!extraction.hasCandidate || extraction.candidates.length === 0) {
    return { stagedCount: 0, droppedCount: 0, staged: [] };
  }

  const now = new Date();
  const ts = formatAucklandTimestamp(now);
  const dateCompact = formatAucklandDate(now).replace(/-/g, '');
  const staged: StagedMemoryCandidate[] = [];
  let droppedCount = 0;

  for (const cand of extraction.candidates) {
    if (cand.confidence < 0.7) {
      droppedCount++;
      continue;
    }
    const entry: StagedMemoryCandidate = {
      id: `cand-${dateCompact}-${crypto.randomBytes(3).toString('hex')}`,
      kind: cand.kind,
      fact: cand.fact,
      ...(cand.project_slug ? { project_slug: cand.project_slug } : {}),
      confidence: Number(cand.confidence.toFixed(2)),
      priority: cand.confidence >= 0.9 ? 'high' : 'normal',
      status: 'STAGED',
      reason: cand.reason,
      source_session: params.sessionKey || 'talk:live',
      created_at: ts,
    };
    staged.push(entry);
  }

  if (staged.length > 0) {
    await fsp.mkdir(path.dirname(candidatesPath), { recursive: true });
    const lines = staged.map((s) => JSON.stringify(s)).join('\n') + '\n';
    await fsp.appendFile(candidatesPath, lines, 'utf8');
  }

  return {
    stagedCount: staged.length,
    droppedCount,
    staged,
  };
}

// ── Slow Path: Working Memory Compiler (<= 350 tokens) & Distillation ─

export interface CompiledWorkingMemoryResult {
  content: string;
  tokens: number;
  updated: boolean;
  factCount: number;
  memoryMdPath: string;
}

interface ParsedMemoryFact {
  id: string;
  kind: MemoryCandidateKind;
  file: string;
  text: string;
  editorialState: 'CONFIRMED' | 'AI_PROPOSED';
  superseded: boolean;
}

function extractConfirmedFactsFromMemoryDir(vaultDir: string): ParsedMemoryFact[] {
  const memoryDir = path.join(vaultDir, '_theia-memory', 'Memory');
  const facts: ParsedMemoryFact[] = [];

  const scanFile = (fullPath: string, kind: MemoryCandidateKind) => {
    if (!fs.existsSync(fullPath)) return;
    const raw = fs.readFileSync(fullPath, 'utf8');
    const rel = path.relative(vaultDir, fullPath).split(path.sep).join('/');
    for (const line of raw.split(/\r?\n/)) {
      const m = line.match(
        /^-\s+\*\*\[(mem-[a-z0-9-]+)\]\*\*\s*(?:\[superseded[^\]]*\]\s*)?\(([^)]+)\):\s*(.+)$/i,
      );
      if (!m) continue;
      const id = m[1]!;
      const meta = m[2]!;
      const text = m[3]!.trim();
      const superseded = /\[superseded/i.test(line);
      const editorialState = /CONFIRMED/i.test(meta) ? 'CONFIRMED' : 'AI_PROPOSED';
      if (!superseded && editorialState === 'CONFIRMED') {
        facts.push({ id, kind, file: rel, text, editorialState, superseded });
      }
    }
  };

  scanFile(path.join(memoryDir, 'Profile.md'), 'profile');
  scanFile(path.join(memoryDir, 'Preferences.md'), 'preference');

  const projectsDir = path.join(memoryDir, 'Projects');
  if (fs.existsSync(projectsDir)) {
    for (const f of fs.readdirSync(projectsDir).sort()) {
      if (f.endsWith('.md')) {
        scanFile(path.join(projectsDir, f), 'project');
      }
    }
  }

  return facts;
}

export function compileWorkingMemoryMd(opts?: {
  vaultDir?: string;
  memoryMdPath?: string;
  dataDir?: string;
  maxTokens?: number;
}): CompiledWorkingMemoryResult {
  const vaultDir = opts?.vaultDir ?? ALETHEIA_VAULT_DIR;
  const memoryMdPath = opts?.memoryMdPath ?? WORKING_MEMORY_MD_PATH;
  const dataDir = opts?.dataDir ?? ALETHEIA_DATA_DIR;
  const maxTokens = opts?.maxTokens ?? WORKING_MEMORY_MAX_TOKENS;

  const facts = extractConfirmedFactsFromMemoryDir(vaultDir);
  const profileFacts = facts.filter((f) => f.kind === 'profile');
  const prefFacts = facts.filter((f) => f.kind === 'preference');
  const projectFacts = facts.filter((f) => f.kind === 'project');

  const lines: string[] = [
    '# THEIA Active Working Memory',
    '> Auto-compiled from confirmed `_theia-memory/Memory/` notes. Budget <= 350 tokens.',
  ];

  const appendSection = (heading: string, items: ParsedMemoryFact[]) => {
    if (items.length === 0) return;
    const headerCandidate = [...lines, '', `## ${heading}`].join('\n');
    if (estimateTokens(headerCandidate) >= maxTokens) return;
    lines.push('', `## ${heading}`);
    for (const item of items) {
      const bullet = `- [${item.id}] ${item.text}`;
      if (estimateTokens([...lines, bullet].join('\n')) > maxTokens) break;
      lines.push(bullet);
    }
  };

  appendSection('Founder Profile', profileFacts);
  appendSection('Preferences', prefFacts);
  appendSection('Active Projects', projectFacts);

  if (facts.length === 0) {
    lines.push('', '- (No confirmed founder facts saved yet; call `memory_save` when asked to remember.)');
  }

  let content = lines.join('\n').trim() + '\n';
  if (estimateTokens(content) > maxTokens) {
    const trimmedLines = content.split('\n');
    while (trimmedLines.length > 3 && estimateTokens(trimmedLines.join('\n')) > maxTokens) {
      trimmedLines.pop();
    }
    content = trimmedLines.join('\n').trim() + '\n';
  }

  const updated = atomicWriteFileIfChanged(
    memoryMdPath,
    content,
    path.join(dataDir, '.tmp'),
  );

  return {
    content,
    tokens: estimateTokens(content),
    updated,
    factCount: facts.length,
    memoryMdPath,
  };
}

function normalizeFactWords(text: string): Set<string> {
  return new Set(
    (text || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]+/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !STOPWORDS.has(w)),
  );
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}

const NEGATION_RE = /\b(?:never|no longer|don't|do not|stop|avoid|switched from|instead of|not)\b/i;

function looksLikeContradiction(existingText: string, candidateText: string): boolean {
  const a = normalizeFactWords(existingText);
  const b = normalizeFactWords(candidateText);
  const sim = jaccardSimilarity(a, b);
  if (sim < 0.35 || sim >= 0.85) return false;
  // Shared topic with opposing polarity or explicit replacement marker
  const existingNeg = NEGATION_RE.test(existingText);
  const candNeg = NEGATION_RE.test(candidateText);
  if (existingNeg !== candNeg) return true;
  if (/\b(?:prefer|use|default|timezone|switched|changed)\b/i.test(candidateText) && sim >= 0.45) {
    return true;
  }
  return false;
}

export interface DistillCandidatesSummary {
  processed: number;
  promoted: number;
  duplicates: number;
  conflictsStaged: number;
  memoryMdTokens: number;
}

export async function distillFounderMemoryCandidates(opts?: {
  vaultDir?: string;
  dataDir?: string;
  promptsDir?: string;
  candidatesPath?: string;
  consolidationsPath?: string;
}): Promise<DistillCandidatesSummary> {
  const vaultDir = opts?.vaultDir ?? ALETHEIA_VAULT_DIR;
  const dataDir = opts?.dataDir ?? ALETHEIA_DATA_DIR;
  const promptsDir = opts?.promptsDir ?? ALETHEIA_PROMPTS_DIR;
  const candidatesPath = opts?.candidatesPath ?? path.join(dataDir, 'memory-candidates.jsonl');
  const consolidationsPath =
    opts?.consolidationsPath ?? path.join(dataDir, 'dream-consolidations.json');

  if (!fs.existsSync(candidatesPath)) {
    const compiled = compileWorkingMemoryMd({
      vaultDir,
      memoryMdPath: path.join(dataDir, 'working-memory.md'),
      dataDir,
    });
    return {
      processed: 0,
      promoted: 0,
      duplicates: 0,
      conflictsStaged: 0,
      memoryMdTokens: compiled.tokens,
    };
  }

  const rawLines = (await fsp.readFile(candidatesPath, 'utf8'))
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0);
  const allEntries: StagedMemoryCandidate[] = [];
  for (const line of rawLines) {
    try {
      allEntries.push(JSON.parse(line) as StagedMemoryCandidate);
    } catch {
      // skip malformed line
    }
  }

  const existingFacts = extractConfirmedFactsFromMemoryDir(vaultDir);
  let processed = 0;
  let promoted = 0;
  let duplicates = 0;
  let conflictsStaged = 0;
  const newConflicts: DreamConsolidationProposal[] = [];

  for (const entry of allEntries) {
    if (entry.status !== 'STAGED') continue;
    processed++;

    const candWords = normalizeFactWords(entry.fact);
    const sameKindExisting = existingFacts.filter((f) => f.kind === entry.kind);

    // 1. Duplicate check
    const dupMatch = sameKindExisting.find(
      (f) => jaccardSimilarity(normalizeFactWords(f.text), candWords) >= 0.85,
    );
    if (dupMatch) {
      entry.status = 'DUPLICATE';
      duplicates++;
      continue;
    }

    // 2. Contradiction check against CONFIRMED facts -> stage Gate A conflict with `supersedes`
    const conflictMatch = sameKindExisting.find((f) =>
      looksLikeContradiction(f.text, entry.fact),
    );
    if (conflictMatch) {
      entry.status = 'CONFLICT_STAGED';
      conflictsStaged++;
      const nowIso = formatAucklandTimestamp();
      newConflicts.push({
        id: `mem-conflict-${crypto.createHash('sha256').update(`${conflictMatch.id}:${entry.id}`).digest('hex').slice(0, 10)}`,
        kind: 'memory_conflict',
        severity: 'medium',
        title: `Memory conflict (${entry.kind}) supersedes ${conflictMatch.id}`,
        status: 'AI_PROPOSED',
        gate_a_approved: false,
        summary: `Candidate "${entry.fact}" conflicts with confirmed [${conflictMatch.id}] "${conflictMatch.text}". Approve to apply with supersedes: ${conflictMatch.id}.`,
        recommended_action: `memory_save(kind=${entry.kind}, supersedes=${conflictMatch.id}, fact=${JSON.stringify(entry.fact)})`,
        targets: [conflictMatch.file],
        evidence: [
          `existing:[${conflictMatch.id}] ${conflictMatch.text}`,
          `candidate:[${entry.id}] (session=${entry.source_session}, conf=${entry.confidence}) ${entry.fact}`,
          `supersedes:${conflictMatch.id}`,
        ],
        created_at: nowIso,
        last_seen_at: nowIso,
        source: 'dream_founder_memory',
      });
      continue;
    }

    // 3. Auto-promote high-confidence (>= 0.85) non-conflicting facts
    if (entry.confidence >= 0.85) {
      await saveFounderMemory({
        kind: entry.kind,
        fact: entry.fact,
        project_slug: entry.project_slug,
        confidence: entry.confidence,
        source_session: entry.source_session,
        editorial_state: 'AI_PROPOSED',
        vaultDir,
        dataDir,
        promptsDir,
        skipMemoryMdCompile: true,
      });
      entry.status = 'PROMOTED';
      promoted++;
    }
  }

  // Persist updated candidate statuses
  const updatedJsonl = allEntries.map((e) => JSON.stringify(e)).join('\n') + (allEntries.length ? '\n' : '');
  atomicWriteFileIfChanged(candidatesPath, updatedJsonl, path.join(dataDir, '.tmp'));

  // Persist any staged conflicts into dream-consolidations.json
  if (newConflicts.length > 0) {
    const doc = readDreamConsolidationsFile(consolidationsPath);
    const existingIds = new Set(doc.proposals.map((p) => p.id));
    for (const c of newConflicts) {
      if (!existingIds.has(c.id)) {
        doc.proposals.unshift(c);
      }
    }
    doc.updated_at = formatAucklandTimestamp();
    writeDreamConsolidationsFileAtomic(consolidationsPath, doc);
  }

  const compiled = compileWorkingMemoryMd({
    vaultDir,
    memoryMdPath: path.join(dataDir, 'working-memory.md'),
    dataDir,
  });

  return {
    processed,
    promoted,
    duplicates,
    conflictsStaged,
    memoryMdTokens: compiled.tokens,
  };
}

export async function triggerQmdReindex(): Promise<boolean> {
  try {
    await execFileAsync('qmd', ['update'], {
      env: qmdEnv(),
      timeout: 15000,
      maxBuffer: 512 * 1024,
    });
    return true;
  } catch (err) {
    console.warn('[vault-memory] qmd update failed:', (err as Error).message);
    return false;
  }
}

function slugify(input: string): string {
  const cleaned = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || 'session-memory';
}

export interface DistillMemoryResult {
  filename: string;
  relativePath: string;
  fullPath: string;
  wikilink: string;
  title: string;
  summary: string;
  tags: string[];
  links: string[];
  openThreads: string[];
  model: string;
  usage: RealTokenUsage;
  reindexed: boolean;
}

export async function distillSessionToVault(params: {
  messages: Array<{ role: string; content: string }>;
  titleHint?: string;
}): Promise<DistillMemoryResult> {
  const apiKey = getOpenRouterApiKey();
  if (!apiKey) {
    throw new Error('OPENROUTER_API_KEY is not configured');
  }

  const distillModel = resolveEnvVar('ALETHEIA_TALK_MODEL', 'qwen/qwen4-35b-a3b');
  assertModelAllowed(distillModel);

  const usable = params.messages
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && m.content.trim().length > 0)
    .slice(-24);

  if (usable.length === 0) {
    throw new Error('No conversation messages available to distill');
  }

  const transcript = usable
    .map((m) => `${m.role === 'user' ? 'Founder' : 'Theia'}: ${m.content.trim().slice(0, 1200)}`)
    .join('\n\n')
    .slice(0, 14000);

  const systemPrompt = [
    'You distill a conversation between the Founder and Theia into an Obsidian-first memory note for ALETHEIORAMA/_theia-memory/sessions/.',
    'Return ONLY valid JSON with exact keys:',
    '{',
    '  "title": "Concise descriptive title (4-8 words)",',
    '  "slug": "kebab-case-slug",',
    '  "summary": "1-2 sentence factual summary",',
    '  "tags": ["theia-memory", "session", "...2-4 relevant lowercase tags"],',
    '  "links": ["[[_INDEX]]", "[[founder]]", "...any relevant Obsidian wikilinks like [[aletheia]], [[debby]], [[Index]]"],',
    '  "takeaways": ["Concise durable fact or decision 1", "..."],',
    '  "open_threads": ["Open follow-up question or next step 1", "..."]',
    '}',
    'Rules: Be strictly factual. No filler. Never invent facts not in the transcript. Always include "theia-memory" and "session" in tags and "[[_INDEX]]" in links.',
  ].join('\n');

  const userPrompt = params.titleHint
    ? `Title hint: ${params.titleHint}\n\nTranscript:\n${transcript}`
    : `Transcript:\n${transcript}`;

  const res = await fetch(`${getOpenRouterBaseUrl()}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': 'https://127.0.0.1:8444',
      'X-Title': 'THEIA Memory Distiller',
    },
    body: JSON.stringify({
      model: distillModel,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      max_tokens: 900,
      temperature: 0.2,
      reasoning: { effort: 'none', exclude: true },
    }),
    signal: AbortSignal.timeout(30000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`OpenRouter distillation failed (HTTP ${res.status}): ${errText.slice(0, 240)}`);
  }

  const data = (await res.json()) as {
    model?: string;
    choices?: Array<{ message?: { content?: string } }>;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      total_tokens?: number;
      cost?: number;
    };
  };

  const rawText = (data.choices?.[0]?.message?.content || '').trim();
  const jsonMatch = rawText.match(/\{[\s\S]*\}/);
  let parsed: {
    title?: string;
    slug?: string;
    summary?: string;
    tags?: string[];
    links?: string[];
    takeaways?: string[];
    open_threads?: string[];
  } = {};

  if (jsonMatch) {
    try {
      parsed = JSON.parse(jsonMatch[0]);
    } catch {
      // fall back below
    }
  }

  const dateStr = formatAucklandDate();
  const title = (parsed.title || params.titleHint || `Session ${dateStr}`).trim();
  const summary = (parsed.summary || rawText.slice(0, 240) || 'Distilled session note.').trim();

  const tagSet = new Set<string>(['theia-memory', 'session']);
  for (const t of Array.isArray(parsed.tags) ? parsed.tags : []) {
    const clean = String(t).replace(/^#/, '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
    if (clean) tagSet.add(clean);
  }
  const tags = [...tagSet];

  const linkSet = new Set<string>(['[[_INDEX]]']);
  for (const l of Array.isArray(parsed.links) ? parsed.links : []) {
    const s = String(l).trim();
    if (!s) continue;
    linkSet.add(s.startsWith('[[') && s.endsWith(']]') ? s : `[[${s.replace(/^\[\[|\]\]$/g, '')}]]`);
  }
  const links = [...linkSet];

  const takeaways = (Array.isArray(parsed.takeaways) ? parsed.takeaways : [])
    .map((x) => String(x).trim())
    .filter(Boolean);
  const openThreads = (Array.isArray(parsed.open_threads) ? parsed.open_threads : [])
    .map((x) => String(x).trim())
    .filter(Boolean);

  await fsp.mkdir(THEIA_SESSIONS_DIR, { recursive: true });

  const baseSlug = slugify(parsed.slug || title);
  let filename = `${dateStr}-${baseSlug}.md`;
  let fullPath = path.join(THEIA_SESSIONS_DIR, filename);
  if (fs.existsSync(fullPath)) {
    const suffix = crypto.randomBytes(2).toString('hex');
    filename = `${dateStr}-${baseSlug}-${suffix}.md`;
    fullPath = path.join(THEIA_SESSIONS_DIR, filename);
  }

  const resolvedSessionsDir = path.resolve(THEIA_SESSIONS_DIR);
  const resolvedTarget = path.resolve(fullPath);
  if (!resolvedTarget.startsWith(resolvedSessionsDir + path.sep)) {
    throw new Error('Refused to write outside _theia-memory/sessions/');
  }

  const mdLines = [
    '---',
    `title: ${yamlEscape(title)}`,
    `date: ${dateStr}`,
    'type: session',
    'tags:',
    ...tags.map((t) => `  - ${t}`),
    'links:',
    ...links.map((l) => `  - ${yamlEscape(l)}`),
    `summary: ${yamlEscape(summary)}`,
    'open_threads:',
    ...(openThreads.length > 0 ? openThreads.map((o) => `  - ${yamlEscape(o)}`) : ['  - "None"']),
    '---',
    '',
    `# ${title}`,
    '',
    tags.map((t) => `#${t}`).join(' '),
    '',
    '## Summary',
    '',
    summary,
    '',
    '## Key Takeaways',
    '',
    ...(takeaways.length > 0 ? takeaways.map((t) => `- ${t}`) : ['- No explicit takeaways extracted.']),
    '',
    '## Open Threads',
    '',
    ...(openThreads.length > 0 ? openThreads.map((o) => `- ${o}`) : ['- None.']),
    '',
    '## Links',
    '',
    ...links.map((l) => `- ${l}`),
    '',
  ];

  await fsp.writeFile(resolvedTarget, mdLines.join('\n'), 'utf-8');
  const reindexed = await triggerQmdReindex();

  const resolvedModel = data.model || distillModel;
  const usage = computeRealUsageCost(resolvedModel, data.usage || {});
  const stem = path.basename(filename, '.md');

  return {
    filename,
    relativePath: `_theia-memory/sessions/${filename}`,
    fullPath: resolvedTarget,
    wikilink: `[[${stem}]]`,
    title,
    summary,
    tags,
    links,
    openThreads,
    model: resolvedModel,
    usage,
    reindexed,
  };
}