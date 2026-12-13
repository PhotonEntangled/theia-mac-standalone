/**
 * Multi-Thread Conversation Registry (/srv/aletheia/data/threads.json)
 * Lightweight thread metadata store built directly on top of THEIA's existing
 * sessionKey / sessions.json architecture.
 * @module
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const MAIN_THREAD_ID = 'main';
export const MAIN_SESSION_KEY = 'agent:main:main';
export const THREAD_SESSION_PREFIX = 'agent:main:thread:';
export const DEFAULT_THREAD_TITLE = 'New Thread';

export const DEFAULT_THREADS_FILE_PATH =
  process.env.ALETHEIA_THREADS_PATH?.trim() || '/srv/aletheia/data/threads.json';

export interface ThreadRecord {
  id: string;
  sessionKey: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  lastPreview: string;
  messageCount: number;
  pinned: boolean;
  autoTitlePending?: true;
}

interface ThreadStoreFile {
  version: 1;
  updatedAt: string;
  threads: ThreadRecord[];
}

export interface MainSeedHint {
  lastPreview?: string;
  messageCount?: number;
  updatedAt?: string | number;
  createdAt?: string | number;
}

function toIsoTimestamp(value?: string | number): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value).toISOString();
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return new Date().toISOString();
}

export function isTrackableThreadSessionKey(sessionKey: string): boolean {
  const key = sessionKey.trim();
  return key === MAIN_SESSION_KEY || key.startsWith(THREAD_SESSION_PREFIX);
}

export function deriveThreadPreview(rawText: string, maxLen = 120): string {
  const cleaned = rawText
    .replace(/<(?:think|thinking|thought|reasoning)>[\s\S]*?<\/(?:think|thinking|thought|reasoning)>/gi, ' ')
    .replace(/<theia_action>[\s\S]*?<\/theia_action>/gi, ' ')
    .replace(/```[\s\S]*?```/g, '[code]')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return '';
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1).trim()}…`;
}

function createMainThreadRecord(seed?: MainSeedHint): ThreadRecord {
  const now = new Date().toISOString();
  return {
    id: MAIN_THREAD_ID,
    sessionKey: MAIN_SESSION_KEY,
    title: 'Main',
    createdAt: seed?.createdAt ? toIsoTimestamp(seed.createdAt) : now,
    updatedAt: seed?.updatedAt ? toIsoTimestamp(seed.updatedAt) : now,
    lastPreview: seed?.lastPreview ? deriveThreadPreview(seed.lastPreview) : '',
    messageCount: typeof seed?.messageCount === 'number' && seed.messageCount >= 0 ? Math.floor(seed.messageCount) : 0,
    pinned: false,
  };
}

function sanitizeThreadRecord(raw: Partial<ThreadRecord>): ThreadRecord | null {
  if (!raw || typeof raw.id !== 'string' || !raw.id.trim()) return null;
  if (typeof raw.sessionKey !== 'string' || !raw.sessionKey.trim()) return null;
  const now = new Date().toISOString();
  return {
    id: raw.id.trim(),
    sessionKey: raw.sessionKey.trim(),
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim().slice(0, 120) : DEFAULT_THREAD_TITLE,
    createdAt: toIsoTimestamp(raw.createdAt || now),
    updatedAt: toIsoTimestamp(raw.updatedAt || now),
    lastPreview: typeof raw.lastPreview === 'string' ? raw.lastPreview.slice(0, 200) : '',
    messageCount: typeof raw.messageCount === 'number' && Number.isFinite(raw.messageCount) && raw.messageCount >= 0
      ? Math.floor(raw.messageCount)
      : 0,
    pinned: Boolean(raw.pinned),
    ...(raw.autoTitlePending === true && raw.title === DEFAULT_THREAD_TITLE &&
      raw.sessionKey.startsWith(THREAD_SESSION_PREFIX) ? { autoTitlePending: true as const } : {}),
  };
}

function writeThreadsFileAtomic(data: ThreadStoreFile, filePath = DEFAULT_THREADS_FILE_PATH): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function readThreadsStore(filePath = DEFAULT_THREADS_FILE_PATH, mainSeed?: MainSeedHint): ThreadStoreFile {
  const now = new Date().toISOString();
  let threads: ThreadRecord[] = [];
  let updatedAt = now;
  let dirty = false;

  try {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<ThreadStoreFile>;
      if (Array.isArray(parsed?.threads)) {
        const seenKeys = new Set<string>();
        for (const entry of parsed.threads) {
          const clean = sanitizeThreadRecord(entry);
          if (clean && !seenKeys.has(clean.sessionKey)) {
            seenKeys.add(clean.sessionKey);
            threads.push(clean);
          }
        }
      }
      if (typeof parsed?.updatedAt === 'string') {
        updatedAt = parsed.updatedAt;
      }
    } else {
      dirty = true;
    }
  } catch {
    threads = [];
    dirty = true;
  }

  if (!threads.some((t) => t.sessionKey === MAIN_SESSION_KEY)) {
    threads.push(createMainThreadRecord(mainSeed));
    dirty = true;
  }

  const store: ThreadStoreFile = {
    version: 1,
    updatedAt,
    threads,
  };

  if (dirty) {
    store.updatedAt = now;
    try {
      writeThreadsFileAtomic(store, filePath);
    } catch {
      // ignore write failure during read-only tests
    }
  }

  return store;
}

export function sortThreads(threads: ThreadRecord[]): ThreadRecord[] {
  return [...threads].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const diff = Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    if (diff !== 0) return diff;
    if (a.sessionKey === MAIN_SESSION_KEY) return -1;
    if (b.sessionKey === MAIN_SESSION_KEY) return 1;
    return a.id.localeCompare(b.id);
  });
}

export function listThreads(
  filePath = DEFAULT_THREADS_FILE_PATH,
  mainSeed?: MainSeedHint,
): { threads: ThreadRecord[]; total: number } {
  const store = readThreadsStore(filePath, mainSeed);
  const sorted = sortThreads(store.threads);
  return {
    threads: sorted,
    total: sorted.length,
  };
}

export function getThreadById(id: string, filePath = DEFAULT_THREADS_FILE_PATH): ThreadRecord | null {
  const cleanId = id.trim();
  if (!cleanId) return null;
  const store = readThreadsStore(filePath);
  return store.threads.find((t) => t.id === cleanId || t.sessionKey === cleanId) || null;
}

export function getThreadBySessionKey(sessionKey: string, filePath = DEFAULT_THREADS_FILE_PATH): ThreadRecord | null {
  const cleanKey = sessionKey.trim();
  if (!cleanKey) return null;
  const store = readThreadsStore(filePath);
  return store.threads.find((t) => t.sessionKey === cleanKey) || null;
}

export function createThread(
  input?: { title?: string; pinned?: boolean },
  filePath = DEFAULT_THREADS_FILE_PATH,
): ThreadRecord {
  const store = readThreadsStore(filePath);
  let shortId = crypto.randomBytes(4).toString('hex');
  while (store.threads.some((t) => t.id === `thr_${shortId}` || t.sessionKey === `${THREAD_SESSION_PREFIX}${shortId}`)) {
    shortId = crypto.randomBytes(4).toString('hex');
  }

  const rawTitle = typeof input?.title === 'string' ? input.title.trim() : '';
  if (rawTitle.length > 120) {
    throw new Error('Thread title must be 120 characters or fewer');
  }

  const now = new Date().toISOString();
  const thread: ThreadRecord = {
    id: `thr_${shortId}`,
    sessionKey: `${THREAD_SESSION_PREFIX}${shortId}`,
    title: rawTitle || DEFAULT_THREAD_TITLE,
    createdAt: now,
    updatedAt: now,
    lastPreview: '',
    messageCount: 0,
    pinned: Boolean(input?.pinned),
    ...(!rawTitle ? { autoTitlePending: true as const } : {}),
  };

  store.threads.unshift(thread);
  store.updatedAt = now;
  writeThreadsFileAtomic(store, filePath);
  return thread;
}

export function updateThread(
  id: string,
  patch: { title?: string; pinned?: boolean },
  filePath = DEFAULT_THREADS_FILE_PATH,
): ThreadRecord | null {
  const cleanId = id.trim();
  if (!cleanId) return null;

  const store = readThreadsStore(filePath);
  const idx = store.threads.findIndex((t) => t.id === cleanId || t.sessionKey === cleanId);
  if (idx < 0) return null;

  const existing = store.threads[idx];
  const now = new Date().toISOString();
  const next: ThreadRecord = { ...existing };

  if (typeof patch.title === 'string') {
    const trimmed = patch.title.trim();
    if (!trimmed) {
      throw new Error('Thread title cannot be empty');
    }
    if (trimmed.length > 120) {
      throw new Error('Thread title must be 120 characters or fewer');
    }
    next.title = trimmed;
    delete next.autoTitlePending;
    next.updatedAt = now;
  }

  if (typeof patch.pinned === 'boolean') {
    next.pinned = patch.pinned;
  }

  store.threads[idx] = next;
  store.updatedAt = now;
  writeThreadsFileAtomic(store, filePath);
  return next;
}

export function deleteThread(
  id: string,
  filePath = DEFAULT_THREADS_FILE_PATH,
): { removed: ThreadRecord; fallbackThread: ThreadRecord } | null {
  const cleanId = id.trim();
  if (!cleanId) return null;

  const store = readThreadsStore(filePath);
  const idx = store.threads.findIndex((t) => t.id === cleanId || t.sessionKey === cleanId);
  if (idx < 0) return null;

  const [removed] = store.threads.splice(idx, 1);
  const now = new Date().toISOString();

  // Always preserve a valid fallback thread (re-seed Main if it was deleted or no threads remain)
  if (removed.sessionKey === MAIN_SESSION_KEY || store.threads.length === 0) {
    const freshMain = createMainThreadRecord();
    store.threads.push(freshMain);
  }

  store.updatedAt = now;
  writeThreadsFileAtomic(store, filePath);

  const sorted = sortThreads(store.threads);
  const mainThread = sorted.find((t) => t.sessionKey === MAIN_SESSION_KEY);
  const fallbackThread = mainThread || sorted[0];

  return { removed, fallbackThread };
}

export function recordThreadActivity(
  params: {
    sessionKey: string;
    role: 'user' | 'assistant';
    text: string;
    messageCount?: number;
    timestamp?: number;
  },
  filePath = DEFAULT_THREADS_FILE_PATH,
): ThreadRecord | null {
  const sessionKey = params.sessionKey.trim();
  if (!sessionKey) return null;

  const store = readThreadsStore(filePath);
  let idx = store.threads.findIndex((t) => t.sessionKey === sessionKey);

  if (idx < 0) {
    if (!isTrackableThreadSessionKey(sessionKey)) {
      return null;
    }
    const shortId = sessionKey.startsWith(THREAD_SESSION_PREFIX)
      ? sessionKey.slice(THREAD_SESSION_PREFIX.length) || crypto.randomBytes(4).toString('hex')
      : MAIN_THREAD_ID;
    const createdNow = toIsoTimestamp(params.timestamp);
    const created: ThreadRecord = {
      id: sessionKey === MAIN_SESSION_KEY ? MAIN_THREAD_ID : `thr_${shortId}`,
      sessionKey,
      title: sessionKey === MAIN_SESSION_KEY ? 'Main' : DEFAULT_THREAD_TITLE,
      createdAt: createdNow,
      updatedAt: createdNow,
      lastPreview: '',
      messageCount: 0,
      pinned: false,
      ...(sessionKey.startsWith(THREAD_SESSION_PREFIX) ? { autoTitlePending: true as const } : {}),
    };
    store.threads.unshift(created);
    idx = 0;
  }

  const existing = store.threads[idx];
  const activityIso = toIsoTimestamp(params.timestamp);
  const nextPreview = deriveThreadPreview(params.text);

  const nextCount =
    typeof params.messageCount === 'number' && Number.isFinite(params.messageCount) && params.messageCount >= 0
      ? Math.floor(params.messageCount)
      : existing.messageCount + 1;

  const updated: ThreadRecord = {
    ...existing,
    updatedAt: activityIso,
    lastPreview: nextPreview || existing.lastPreview,
    messageCount: nextCount,
  };

  store.threads[idx] = updated;
  store.updatedAt = activityIso;
  writeThreadsFileAtomic(store, filePath);
  return updated;
}

export function normalizeGeneratedThreadTitle(content: string): string | null {
  const title = content.trim().replace(/^["“]|["”]$/g, '').trim();
  if (!title || title.length > 64 || !/^[\p{L}\p{N}][\p{L}\p{N} :’'&(),.\/–-]*$/u.test(title)) return null;
  const words = title.split(/ +/);
  return words.length >= 3 && words.length <= 6 ? title : null;
}

/** Re-read at completion: a manual rename (even to New Thread) always wins. */
export function applyGeneratedThreadTitle(
  expected: ThreadRecord,
  generated: string,
  filePath = DEFAULT_THREADS_FILE_PATH,
): ThreadRecord | null {
  const title = normalizeGeneratedThreadTitle(generated);
  if (!title) return null;
  const store = readThreadsStore(filePath);
  const thread = store.threads.find((entry) => entry.sessionKey === expected.sessionKey);
  if (!thread?.autoTitlePending || thread.createdAt !== expected.createdAt || thread.messageCount < 2) return null;
  thread.title = title;
  delete thread.autoTitlePending;
  // Don't reorder the sidebar just because a background title arrived.
  store.updatedAt = new Date().toISOString();
  writeThreadsFileAtomic(store, filePath);
  return thread;
}

export function upsertMirroredThread(
  input: {
    id: string;
    sessionKey: string;
    title?: string;
    lastPreview?: string;
    messageCount?: number;
    updatedAt?: string | number;
    pinned?: boolean;
  },
  filePath = DEFAULT_THREADS_FILE_PATH,
): ThreadRecord {
  const cleanId = input.id.trim();
  const cleanKey = input.sessionKey.trim();
  if (!cleanId || !cleanKey) {
    throw new Error('id and sessionKey are required for mirrored thread');
  }
  const store = readThreadsStore(filePath);
  const nowIso = toIsoTimestamp(input.updatedAt);
  const idx = store.threads.findIndex((t) => t.id === cleanId || t.sessionKey === cleanKey);
  const title =
    typeof input.title === 'string' && input.title.trim()
      ? input.title.trim().slice(0, 120)
      : 'Desktop Friday';
  const lastPreview = input.lastPreview ? deriveThreadPreview(input.lastPreview) : '';
  const messageCount =
    typeof input.messageCount === 'number' && Number.isFinite(input.messageCount) && input.messageCount >= 0
      ? Math.floor(input.messageCount)
      : 0;

  if (idx >= 0) {
    const existing = store.threads[idx];
    const updated: ThreadRecord = {
      ...existing,
      id: cleanId,
      sessionKey: cleanKey,
      title,
      updatedAt: nowIso,
      lastPreview: lastPreview || existing.lastPreview,
      messageCount,
      pinned: typeof input.pinned === 'boolean' ? input.pinned : existing.pinned,
    };
    delete updated.autoTitlePending;
    store.threads[idx] = updated;
    store.updatedAt = nowIso;
    writeThreadsFileAtomic(store, filePath);
    return updated;
  }

  const created: ThreadRecord = {
    id: cleanId,
    sessionKey: cleanKey,
    title,
    createdAt: nowIso,
    updatedAt: nowIso,
    lastPreview,
    messageCount,
    pinned: Boolean(input.pinned),
  };
  store.threads.unshift(created);
  store.updatedAt = nowIso;
  writeThreadsFileAtomic(store, filePath);
  return created;
}

export function resetThreadMetadata(
  sessionKey: string,
  filePath = DEFAULT_THREADS_FILE_PATH,
): ThreadRecord | null {
  const cleanKey = sessionKey.trim();
  if (!cleanKey) return null;

  const store = readThreadsStore(filePath);
  const idx = store.threads.findIndex((t) => t.sessionKey === cleanKey);
  if (idx < 0) return null;

  const now = new Date().toISOString();
  const updated: ThreadRecord = {
    ...store.threads[idx],
    lastPreview: '',
    messageCount: 0,
    updatedAt: now,
  };
  store.threads[idx] = updated;
  store.updatedAt = now;
  writeThreadsFileAtomic(store, filePath);
  return updated;
}
