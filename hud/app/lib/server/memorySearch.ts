import fs from 'fs';
import path from 'path';
import {
  isPlainObject,
  isUnsafeKey,
  readJsonFile,
} from '@/app/lib/server/jsonFile';

export const MAX_MEMORY_TEXT_CHARS = 4000;
const DEFAULT_SPINE_ORIGIN = 'http://127.0.0.1:30190';
const HUD_SESSION_KEY = 'agent:main:thread:desktop-hud-live';

// Bounded scan limits so unified recall stays fast regardless of log growth.
const MAX_MD_FILES = 100;
const MAX_MD_BYTES = 16 * 1024;
const AGENT_TASKS_TAIL_BYTES = 128 * 1024;
const MAX_AGENT_TASKS = 50;
const MAX_CODER_SESSIONS_BYTES = 4 * 1024 * 1024;
const MAX_CODER_SESSIONS = 30;
const MAX_HUD_MESSAGES = 40;

export type MemorySource =
  | 'local_memory'
  | 'memory_file'
  | 'session_trace'
  | 'spine_vault';

export interface MemoryEntry {
  id: string;
  text: string;
  category: string;
  importance: number;
  createdAt: string;
  lastUsedAt: string;
  useCount: number;
}

export type MemoryFileMap = Record<string, MemoryEntry[]>;

export interface UnifiedMemoryHit {
  id: string;
  source: MemorySource;
  title: string;
  text: string;
  snippet: string;
  path: string;
  score: number;
  category?: string;
  accountId?: string;
  timestamp?: string;
}

export interface UnifiedSearchResult {
  hits: UnifiedMemoryHit[];
  counts: Record<MemorySource, number>;
  spineOk: boolean;
  spineError?: string;
}

export function getJarvisDataDir(): string {
  return process.env.JARVIS_DATA_DIR || process.cwd();
}

export function getMemoryFilePath(): string {
  return path.join(getJarvisDataDir(), 'jarvis-memory.json');
}

export function aletheiaOrigin(): string {
  const explicit = process.env.ALETHEIA_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  const proxy = process.env.JARVIS_AI_PROXY?.trim();
  if (proxy) return proxy.replace(/\/api\/aletheia(?:\/v1)?\/?$/i, '').replace(/\/+$/, '');
  return DEFAULT_SPINE_ORIGIN;
}

export function spineAuthHeaders(): Record<string, string> {
  const token =
    process.env.ALETHEIA_AUTH_TOKEN?.trim() ||
    process.env.JARVIS_AI_PROXY_SECRET?.trim();
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

export function entriesOf(all: MemoryFileMap, accountId: string): MemoryEntry[] {
  if (!Object.prototype.hasOwnProperty.call(all, accountId)) return [];
  const entries = all[accountId];
  return Array.isArray(entries) ? entries : [];
}

/**
 * Resolves the effective account bucket(s) for local owner mode.
 *
 * When a caller omits `accountId` or passes `"default"` and `"default"` is empty
 * while an owner bucket (such as `"esra"`) has entries, this resolves to that
 * owner bucket for writes and merges all non-empty owner buckets for reads.
 */
export function resolveAccountBuckets(
  all: MemoryFileMap,
  requestedAccountId: string,
): { writeAccountId: string; readAccountIds: string[] } {
  if (requestedAccountId !== 'default') {
    return { writeAccountId: requestedAccountId, readAccountIds: [requestedAccountId] };
  }

  const defaultEntries = entriesOf(all, 'default');
  if (defaultEntries.length > 0) {
    return { writeAccountId: 'default', readAccountIds: ['default'] };
  }

  const nonEmptyOwners = Object.keys(all).filter(
    (key) =>
      key !== 'default' &&
      !isUnsafeKey(key) &&
      Object.prototype.hasOwnProperty.call(all, key) &&
      Array.isArray(all[key]) &&
      all[key].length > 0,
  );

  if (nonEmptyOwners.length === 0) {
    return { writeAccountId: 'default', readAccountIds: ['default'] };
  }

  const envOwner = process.env.JARVIS_OWNER_ACCOUNT?.trim().toLowerCase();
  let primary: string | undefined;
  if (envOwner && nonEmptyOwners.includes(envOwner)) {
    primary = envOwner;
  } else if (nonEmptyOwners.includes('esra')) {
    primary = 'esra';
  } else {
    primary = [...nonEmptyOwners].sort((a, b) => {
      const lenDiff = entriesOf(all, b).length - entriesOf(all, a).length;
      if (lenDiff !== 0) return lenDiff;
      const latestA = Math.max(
        0,
        ...entriesOf(all, a).map((e) => new Date(e.lastUsedAt || e.createdAt).getTime() || 0),
      );
      const latestB = Math.max(
        0,
        ...entriesOf(all, b).map((e) => new Date(e.lastUsedAt || e.createdAt).getTime() || 0),
      );
      return latestB - latestA;
    })[0];
  }

  return {
    writeAccountId: primary ?? 'default',
    readAccountIds: nonEmptyOwners,
  };
}

export function collectOwnerEntries(
  all: MemoryFileMap,
  accountIds: string[],
): Array<{ accountId: string; entry: MemoryEntry }> {
  const seenIds = new Set<string>();
  const collected: Array<{ accountId: string; entry: MemoryEntry }> = [];
  for (const acc of accountIds) {
    for (const entry of entriesOf(all, acc)) {
      if (!entry || typeof entry.id !== 'string' || seenIds.has(entry.id)) continue;
      seenIds.add(entry.id);
      collected.push({ accountId: acc, entry });
    }
  }
  return collected;
}

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'is', 'are', 'was', 'were', 'be', 'to',
  'of', 'in', 'on', 'at', 'for', 'my', 'me', 'i', 'you', 'it', 'that', 'this',
  'do', 'does', 'did', 'what', 'whats', 'who', 'how', 'about',
]);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 2 && !STOP_WORDS.has(t));
}

export function scoreTextMatch(
  haystackRaw: string,
  query: string,
  queryTokens: string[],
  opts?: { importance?: number; timestamp?: string },
): number {
  const haystack = haystackRaw.toLowerCase();
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) return opts?.importance ?? 0.5;

  let overlap = 0;
  if (queryTokens.length > 0) {
    const entryTokens = new Set(tokenize(haystack));
    for (const token of queryTokens) {
      if (entryTokens.has(token)) overlap += 1;
      else if (haystack.includes(token)) overlap += 0.5;
    }
    if (overlap === 0) return 0;
  } else {
    if (!haystack.includes(normalizedQuery)) return 0;
    overlap = 1;
  }

  const coverage = queryTokens.length > 0 ? overlap / queryTokens.length : 1;
  const phraseBonus = haystack.includes(normalizedQuery) ? 1.5 : 0;
  const importance = opts?.importance ?? 0.5;
  const ts = opts?.timestamp ? new Date(opts.timestamp).getTime() : NaN;
  const ageDays = Number.isFinite(ts) ? Math.max(0, (Date.now() - ts) / 86_400_000) : 30;
  const recency = 1 / (1 + ageDays / 90);

  return coverage * 10 + phraseBonus + importance * 2 + recency;
}

function makeSnippet(text: string, query: string, queryTokens: string[], maxLen = 360): string {
  const clean = text.replace(/\r\n/g, '\n').trim();
  if (clean.length <= maxLen) return clean;
  const lower = clean.toLowerCase();
  const needle =
    [query.trim().toLowerCase(), ...queryTokens].find((t) => t && lower.includes(t)) ?? '';
  if (!needle) return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
  const idx = lower.indexOf(needle);
  const start = Math.max(0, idx - Math.floor(maxLen / 3));
  const end = Math.min(clean.length, start + maxLen);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < clean.length ? '…' : '';
  return `${prefix}${clean.slice(start, end).trim()}${suffix}`;
}

function searchLocalMemory(query: string, queryTokens: string[]): UnifiedMemoryHit[] {
  let all: MemoryFileMap;
  try {
    all = readJsonFile<MemoryFileMap>(getMemoryFilePath(), {}, isPlainObject);
  } catch {
    return [];
  }

  const hits: UnifiedMemoryHit[] = [];
  const buckets = Object.keys(all).filter(
    (k) => !isUnsafeKey(k) && Object.prototype.hasOwnProperty.call(all, k) && Array.isArray(all[k]),
  );

  for (const bucket of buckets) {
    for (const entry of entriesOf(all, bucket)) {
      if (!entry || typeof entry.text !== 'string') continue;
      const score = scoreTextMatch(
        `${entry.text} ${entry.category ?? ''}`,
        query,
        queryTokens,
        {
          importance: typeof entry.importance === 'number' ? entry.importance : 0.5,
          timestamp: entry.createdAt || entry.lastUsedAt,
        },
      );
      if (score <= 0) continue;
      hits.push({
        id: entry.id,
        source: 'local_memory',
        title: `[${entry.category || 'general'}] (${bucket})`,
        text: entry.text,
        snippet: entry.text.length > 400 ? `${entry.text.slice(0, 399)}…` : entry.text,
        path: `jarvis-memory/${bucket}/${entry.id}`,
        score,
        category: entry.category || 'general',
        accountId: bucket,
        timestamp: entry.lastUsedAt || entry.createdAt,
      });
    }
  }
  return hits;
}

interface MemoryFileIndexEntry {
  id?: string;
  name?: string;
  note?: string;
  stored?: string;
  updatedAt?: string;
}

function searchMemoryMarkdownFiles(query: string, queryTokens: string[]): UnifiedMemoryHit[] {
  const dir = path.join(getJarvisDataDir(), 'memory-files');
  if (!fs.existsSync(dir)) return [];

  const indexByStored = new Map<string, MemoryFileIndexEntry>();
  try {
    const idxPath = path.join(dir, 'index.json');
    if (fs.existsSync(idxPath)) {
      const raw = JSON.parse(fs.readFileSync(idxPath, 'utf8')) as unknown;
      if (Array.isArray(raw)) {
        for (const item of raw) {
          if (item && typeof item === 'object' && typeof (item as MemoryFileIndexEntry).stored === 'string') {
            indexByStored.set((item as MemoryFileIndexEntry).stored!, item as MemoryFileIndexEntry);
          }
        }
      }
    }
  } catch { /* ignore unreadable index */ }

  let mdEntries: Array<{ name: string; fullPath: string; mtimeMs: number }> = [];
  try {
    mdEntries = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name.toLowerCase().endsWith('.md'))
      .map((d) => {
        const fullPath = path.join(dir, d.name);
        const stat = fs.statSync(fullPath);
        return { name: d.name, fullPath, mtimeMs: stat.mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, MAX_MD_FILES);
  } catch {
    return [];
  }

  const hits: UnifiedMemoryHit[] = [];
  const buf = Buffer.alloc(MAX_MD_BYTES);

  for (const file of mdEntries) {
    let content = '';
    try {
      const fd = fs.openSync(file.fullPath, 'r');
      try {
        const bytesRead = fs.readSync(fd, buf, 0, MAX_MD_BYTES, 0);
        content = buf.toString('utf8', 0, bytesRead);
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      continue;
    }

    const meta = indexByStored.get(file.name);
    const title = meta?.name?.trim() || file.name;
    const note = meta?.note?.trim() || '';
    const timestamp = meta?.updatedAt || new Date(file.mtimeMs).toISOString();
    const score = scoreTextMatch(`${title} ${note}\n${content}`, query, queryTokens, {
      importance: 0.6,
      timestamp,
    });
    if (score <= 0) continue;

    const snippet = makeSnippet(content || note || title, query, queryTokens);
    hits.push({
      id: meta?.id || file.name,
      source: 'memory_file',
      title,
      text: snippet,
      snippet,
      path: `memory-files/${file.name}`,
      score,
      category: 'memory_file',
      timestamp,
    });
  }

  return hits;
}

function searchAgentTasksJsonl(query: string, queryTokens: string[]): UnifiedMemoryHit[] {
  const filePath = path.join(getJarvisDataDir(), 'jarvis-agent-tasks.jsonl');
  if (!fs.existsSync(filePath)) return [];

  let lines: string[] = [];
  try {
    const stat = fs.statSync(filePath);
    const readSize = Math.min(stat.size, AGENT_TASKS_TAIL_BYTES);
    const startOffset = Math.max(0, stat.size - readSize);
    const buf = Buffer.alloc(readSize);
    const fd = fs.openSync(filePath, 'r');
    try {
      fs.readSync(fd, buf, 0, readSize, startOffset);
    } finally {
      fs.closeSync(fd);
    }
    const raw = buf.toString('utf8');
    const split = raw.split(/\r?\n/);
    // Drop potentially partial first line when reading from a mid-file offset.
    if (startOffset > 0 && split.length > 1) split.shift();
    lines = split.filter((l) => l.trim().length > 0).slice(-MAX_AGENT_TASKS);
  } catch {
    return [];
  }

  const hits: UnifiedMemoryHit[] = [];
  for (const line of lines) {
    let rec: Record<string, unknown>;
    try {
      rec = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const id = typeof rec.id === 'string' ? rec.id : '';
    const objective = typeof rec.objective === 'string' ? rec.objective : '';
    const context = typeof rec.context === 'string' ? rec.context : '';
    const summary = typeof rec.summary === 'string' ? rec.summary : '';
    const status = typeof rec.status === 'string' ? rec.status : 'unknown';
    const timestamp =
      typeof rec.endedAt === 'string'
        ? rec.endedAt
        : typeof rec.startedAt === 'string'
          ? rec.startedAt
          : undefined;

    const combined = [objective, summary, context].filter(Boolean).join(' — ');
    if (!combined) continue;
    const score = scoreTextMatch(combined, query, queryTokens, {
      importance: 0.45,
      timestamp,
    });
    if (score <= 0) continue;

    const snippet = makeSnippet(combined, query, queryTokens);
    hits.push({
      id: id || `task_${hits.length}`,
      source: 'session_trace',
      title: `Agent Task (${status})`,
      text: snippet,
      snippet,
      path: `session-trace/agent-task/${id || hits.length}`,
      score,
      category: 'agent_task',
      timestamp,
    });
  }
  return hits;
}

function searchCoderSessionsJson(query: string, queryTokens: string[]): UnifiedMemoryHit[] {
  const filePath = path.join(getJarvisDataDir(), 'jarvis-coder-sessions.json');
  if (!fs.existsSync(filePath)) return [];

  let sessions: Array<Record<string, unknown>> = [];
  try {
    const stat = fs.statSync(filePath);
    if (stat.size > MAX_CODER_SESSIONS_BYTES) return [];
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
    if (!Array.isArray(parsed)) return [];
    sessions = (parsed as Array<Record<string, unknown>>).slice(-MAX_CODER_SESSIONS);
  } catch {
    return [];
  }

  const hits: UnifiedMemoryHit[] = [];
  for (const s of sessions) {
    if (!s || typeof s !== 'object') continue;
    const id = typeof s.id === 'string' ? s.id : '';
    const task = typeof s.task === 'string' ? s.task : '';
    const summary = typeof s.summary === 'string' ? s.summary : '';
    const saying = typeof s.saying === 'string' ? s.saying : '';
    const folder = typeof s.folder === 'string' ? s.folder : '';
    const status = typeof s.status === 'string' ? s.status : 'unknown';
    const timestamp =
      typeof s.endedAt === 'string'
        ? s.endedAt
        : typeof s.startedAt === 'string'
          ? s.startedAt
          : undefined;

    const combined = [task, summary, saying, folder].filter(Boolean).join(' — ');
    if (!combined) continue;
    const score = scoreTextMatch(combined, query, queryTokens, {
      importance: 0.45,
      timestamp,
    });
    if (score <= 0) continue;

    const snippet = makeSnippet(combined, query, queryTokens);
    hits.push({
      id: id || `coder_${hits.length}`,
      source: 'session_trace',
      title: `Coder Session (${status})`,
      text: snippet,
      snippet,
      path: `session-trace/coder-session/${id || hits.length}`,
      score,
      category: 'coder_session',
      timestamp,
    });
  }
  return hits;
}

async function searchHudThread(
  query: string,
  queryTokens: string[],
  timeoutMs: number,
): Promise<UnifiedMemoryHit[]> {
  try {
    const res = await fetch(
      `${aletheiaOrigin()}/api/aletheia/talk/history?sessionKey=${encodeURIComponent(HUD_SESSION_KEY)}`,
      {
        headers: spineAuthHeaders(),
        cache: 'no-store',
        signal: AbortSignal.timeout(timeoutMs),
      },
    );
    if (!res.ok) return [];
    const data = (await res.json().catch(() => ({}))) as {
      messages?: Array<{
        id?: string;
        role?: string;
        text?: string;
        content?: string;
        ts?: number;
        timestamp?: number;
      }>;
    };
    const raw = Array.isArray(data.messages) ? data.messages.slice(-MAX_HUD_MESSAGES) : [];
    const hits: UnifiedMemoryHit[] = [];
    for (let i = 0; i < raw.length; i++) {
      const m = raw[i];
      const text = (typeof m.text === 'string' ? m.text : typeof m.content === 'string' ? m.content : '').trim();
      if (!text) continue;
      const ts = typeof m.ts === 'number' ? m.ts : typeof m.timestamp === 'number' ? m.timestamp : undefined;
      const timestamp = ts && ts > 0 ? new Date(ts).toISOString() : undefined;
      const score = scoreTextMatch(text, query, queryTokens, {
        importance: 0.4,
        timestamp,
      });
      if (score <= 0) continue;
      const role = m.role === 'assistant' ? 'assistant' : 'user';
      const id = (typeof m.id === 'string' && m.id.trim()) || `hud_${i}_${ts ?? 0}`;
      const snippet = makeSnippet(text, query, queryTokens);
      hits.push({
        id,
        source: 'session_trace',
        title: `HUD Thread (${role})`,
        text: snippet,
        snippet,
        path: `session-trace/hud-thread/${id}`,
        score,
        category: 'hud_thread',
        timestamp,
      });
    }
    return hits;
  } catch {
    return [];
  }
}

async function searchSpineVault(
  query: string,
  timeoutMs: number,
): Promise<{ hits: UnifiedMemoryHit[]; ok: boolean; error?: string }> {
  const target = `${aletheiaOrigin()}/api/aletheia/memory/search?q=${encodeURIComponent(query)}`;
  let lastErr: string | undefined;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(target, {
        headers: spineAuthHeaders(),
        cache: 'no-store',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if ((res.status === 502 || res.status === 503 || res.status === 504) && attempt === 0) {
        await new Promise((r) => setTimeout(r, 200));
        continue;
      }
      if (!res.ok) {
        return { hits: [], ok: false, error: `Spine returned HTTP ${res.status}` };
      }
      const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (!data || typeof data !== 'object') return { hits: [], ok: true };

      const candidates =
        (Array.isArray(data.results) && data.results) ||
        (Array.isArray(data.notes) && data.notes) ||
        (Array.isArray(data.files) && data.files) ||
        (Array.isArray(data.items) && data.items) ||
        [];

      const hits: UnifiedMemoryHit[] = [];
      for (let i = 0; i < candidates.length; i++) {
        const entry = candidates[i];
        if (typeof entry === 'string') {
          hits.push({
            id: entry,
            source: 'spine_vault',
            title: entry.split('/').pop()?.replace(/\.md$/i, '') || entry,
            text: entry,
            snippet: entry,
            path: entry,
            score: 5,
            category: 'spine_vault',
          });
          continue;
        }
        if (!entry || typeof entry !== 'object') continue;
        const rec = entry as Record<string, unknown>;
        const p = String(rec.path ?? rec.relPath ?? rec.file ?? rec.id ?? '').trim();
        if (!p) continue;
        const title = String(
          rec.title ?? p.split('/').pop()?.replace(/\.md$/i, '') ?? p,
        );
        const snippet =
          typeof rec.snippet === 'string'
            ? rec.snippet
            : typeof rec.excerpt === 'string'
              ? rec.excerpt
              : typeof rec.text === 'string'
                ? rec.text
                : title;
        const rawScore = typeof rec.score === 'number' && Number.isFinite(rec.score) ? rec.score : 5;
        hits.push({
          id: String(rec.id ?? p),
          source: 'spine_vault',
          title,
          text: snippet,
          snippet,
          path: p,
          score: rawScore,
          category: 'spine_vault',
        });
      }
      return { hits, ok: true };
    } catch (err) {
      lastErr = err instanceof Error ? err.message : 'Spine vault unreachable';
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 200));
        continue;
      }
    }
  }

  return { hits: [], ok: false, error: lastErr || 'Spine vault unreachable' };
}

export async function searchUnifiedMemory(
  query: string,
  opts?: { limit?: number; spineTimeoutMs?: number; hudTimeoutMs?: number },
): Promise<UnifiedSearchResult> {
  const cleanQuery = query.trim();
  const limit = Math.min(Math.max(opts?.limit ?? 15, 1), 50);
  const spineTimeoutMs = opts?.spineTimeoutMs ?? 4500;
  const hudTimeoutMs = opts?.hudTimeoutMs ?? 2000;
  const queryTokens = tokenize(cleanQuery);

  const localHits = searchLocalMemory(cleanQuery, queryTokens);
  const fileHits = searchMemoryMarkdownFiles(cleanQuery, queryTokens);
  const taskHits = searchAgentTasksJsonl(cleanQuery, queryTokens);
  const coderHits = searchCoderSessionsJson(cleanQuery, queryTokens);

  const [hudRes, spineRes] = await Promise.all([
    searchHudThread(cleanQuery, queryTokens, hudTimeoutMs),
    searchSpineVault(cleanQuery, spineTimeoutMs),
  ]);

  const combined = [
    ...localHits,
    ...fileHits,
    ...taskHits,
    ...coderHits,
    ...hudRes,
    ...spineRes.hits,
  ].sort((a, b) => b.score - a.score);

  const seenKeys = new Set<string>();
  const seenText = new Set<string>();
  const deduped: UnifiedMemoryHit[] = [];

  for (const hit of combined) {
    const key = `${hit.source}:${hit.path || hit.id}`;
    const fingerprint = hit.text.toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 220);
    if (seenKeys.has(key)) continue;
    if (fingerprint && seenText.has(fingerprint)) continue;
    seenKeys.add(key);
    if (fingerprint) seenText.add(fingerprint);
    deduped.push(hit);
    if (deduped.length >= limit) break;
  }

  const counts: Record<MemorySource, number> = {
    local_memory: 0,
    memory_file: 0,
    session_trace: 0,
    spine_vault: 0,
  };
  for (const hit of deduped) {
    counts[hit.source] += 1;
  }

  return {
    hits: deduped,
    counts,
    spineOk: spineRes.ok,
    ...(spineRes.error ? { spineError: spineRes.error } : {}),
  };
}
