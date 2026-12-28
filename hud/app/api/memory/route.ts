import { NextRequest, NextResponse } from 'next/server';
import path from 'path';
import crypto from 'crypto';
import {
  DamagedStateFile,
  isPlainObject,
  isUnsafeKey,
  readJsonFile,
  writeJsonAtomic,
} from '@/app/lib/server/jsonFile';

import {
  MAX_MEMORY_TEXT_CHARS,
  collectOwnerEntries,
  entriesOf,
  getMemoryFilePath,
  resolveAccountBuckets,
  scoreTextMatch,
  searchUnifiedMemory,
  tokenize,
  type MemoryEntry,
  type MemoryFileMap,
} from '@/app/lib/server/memorySearch';

export type { MemoryEntry };

/**
 * Per-account long-term memory for Jarvis.
 *
 * The store lives on this computer and is surfaced to the agent through the
 * remember / recall / forget tools.
 *
 * Entries are grouped by `accountId` so several people can share one Jarvis
 * install without seeing each other's memories.
 */

const MAX_ENTRIES_PER_ACCOUNT = 500;

/**
 * Throws `DamagedStateFile` when the file is there but cannot be read, so a
 * damaged file is never mistaken for "no memories" and saved over.
 */
function readAll(): MemoryFileMap {
  return readJsonFile<MemoryFileMap>(getMemoryFilePath(), {}, isPlainObject);
}

function writeAll(data: MemoryFileMap): void {
  writeJsonAtomic(getMemoryFilePath(), data);
}

/** `null` for an id that cannot safely name an account (`__proto__` and the like). */
function normalizeAccount(value: unknown): string | null {
  if (typeof value !== 'string') return 'default';
  const trimmed = value.trim().toLowerCase().slice(0, 64);
  if (!trimmed) return 'default';
  return isUnsafeKey(trimmed) ? null : trimmed;
}

function invalidAccount() {
  return NextResponse.json({ error: 'invalid accountId' }, { status: 400 });
}

function storeFailure(err: unknown) {
  if (err instanceof DamagedStateFile) {
    console.error('[memory]', err.message);
    return NextResponse.json(
      {
        error:
          'The memory file on this computer is damaged, so nothing was read or changed. It has been left as it is.',
        code: 'memory_file_damaged',
      },
      { status: 500 },
    );
  }
  console.error('[memory] Could not save:', err);
  return NextResponse.json(
    { error: 'Could not save to the memory file. Nothing was changed.', code: 'memory_write_failed' },
    { status: 500 },
  );
}

function summarize(entries: MemoryEntry[], limit: number): string {
  return entries
    .slice(0, limit)
    .map((e) => `- [${e.category}] ${e.text}`)
    .join('\n');
}

/** GET /api/memory?accountId=kevin&limit=25 — digest injected at session start. */
export async function GET(req: NextRequest) {
  const requestedAccount = normalizeAccount(req.nextUrl.searchParams.get('accountId'));
  if (requestedAccount === null) return invalidAccount();
  const limit = Math.min(
    Number(req.nextUrl.searchParams.get('limit')) || 25,
    100,
  );

  let writeAccountId: string;
  let entries: MemoryEntry[];
  try {
    const all = readAll();
    const resolved = resolveAccountBuckets(all, requestedAccount);
    writeAccountId = resolved.writeAccountId;
    entries = collectOwnerEntries(all, resolved.readAccountIds).map((item) => item.entry);
  } catch (err) {
    return storeFailure(err);
  }
  const ranked = [...entries].sort(
    (a, b) =>
      b.importance - a.importance ||
      new Date(b.lastUsedAt).getTime() - new Date(a.lastUsedAt).getTime(),
  );

  return NextResponse.json({
    accountId: writeAccountId,
    total: entries.length,
    entries: ranked.slice(0, limit),
    digest: summarize(ranked, limit),
  });
}

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: 'invalid JSON body' }, { status: 400 });
  }

  const action = typeof body.action === 'string' ? body.action : '';
  const accountId = normalizeAccount(body.accountId);
  if (accountId === null) return invalidAccount();

  try {
    return await handleAction(action, accountId, body);
  } catch (err) {
    return storeFailure(err);
  }
}

async function handleAction(
  action: string,
  requestedAccount: string,
  body: Record<string, unknown>,
) {
  const all = readAll();
  const { writeAccountId, readAccountIds } = resolveAccountBuckets(all, requestedAccount);
  const writeEntries = entriesOf(all, writeAccountId);
  const readableItems = collectOwnerEntries(all, readAccountIds);

  if (action === 'remember') {
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text) {
      return NextResponse.json(
        { error: 'text is required' },
        { status: 400 },
      );
    }

    const category =
      typeof body.category === 'string' && body.category.trim()
        ? body.category.trim().toLowerCase().slice(0, 40)
        : 'general';
    const importance = Math.min(
      Math.max(Number(body.importance) || 0.5, 0),
      1,
    );

    const clippedText = text.slice(0, MAX_MEMORY_TEXT_CHARS);

    // Overwrite a near-identical memory instead of accumulating duplicates.
    const existing = writeEntries.find(
      (e) => e.text.toLowerCase() === clippedText.toLowerCase(),
    );
    if (existing) {
      existing.category = category;
      existing.importance = Math.max(existing.importance, importance);
      existing.lastUsedAt = new Date().toISOString();
      all[writeAccountId] = writeEntries;
      writeAll(all);
      return NextResponse.json({
        ok: true,
        updated: true,
        accountId: writeAccountId,
        id: existing.id,
        total: writeEntries.length,
      });
    }

    const entry: MemoryEntry = {
      id: crypto.randomUUID(),
      text: clippedText,
      category,
      importance,
      createdAt: new Date().toISOString(),
      lastUsedAt: new Date().toISOString(),
      useCount: 0,
    };
    writeEntries.push(entry);

    // Evict the least important / stalest entries once over the cap.
    if (writeEntries.length > MAX_ENTRIES_PER_ACCOUNT) {
      writeEntries.sort(
        (a, b) =>
          b.importance - a.importance ||
          new Date(b.lastUsedAt).getTime() - new Date(a.lastUsedAt).getTime(),
      );
      writeEntries.length = MAX_ENTRIES_PER_ACCOUNT;
    }

    all[writeAccountId] = writeEntries;
    writeAll(all);
    return NextResponse.json({
      ok: true,
      created: true,
      accountId: writeAccountId,
      id: entry.id,
      total: writeEntries.length,
    });
  }

  if (action === 'recall') {
    const query = typeof body.query === 'string' ? body.query : '';
    const limit = Math.min(Number(body.limit) || 10, 25);
    const peek = body.peek === true;

    // peek: fast automatic per-turn lookup over local memory only.
    if (peek) {
      const queryTokens = tokenize(query);
      const hits = readableItems
        .map((item) => ({
          item,
          score: scoreTextMatch(
            `${item.entry.text} ${item.entry.category}`,
            query,
            queryTokens,
            {
              importance: item.entry.importance,
              timestamp: item.entry.createdAt || item.entry.lastUsedAt,
            },
          ),
        }))
        .filter((h) => h.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);

      return NextResponse.json({
        ok: true,
        accountId: writeAccountId,
        count: hits.length,
        memories: hits.map(({ item }) => ({
          id: item.entry.id,
          text: item.entry.text,
          category: item.entry.category,
          source: 'local_memory' as const,
        })),
        summary: hits.length
          ? summarize(hits.map((h) => h.item.entry), limit)
          : 'No matching memories.',
      });
    }

    // Explicit recall queries unified memory across local_memory, memory_file,
    // session_trace, and spine_vault.
    const unified = await searchUnifiedMemory(query, {
      limit,
      spineTimeoutMs: 4500,
      hudTimeoutMs: 2000,
    });

    const matchedLocalIds = new Set(
      unified.hits.filter((h) => h.source === 'local_memory').map((h) => h.id),
    );
    if (matchedLocalIds.size > 0) {
      const now = new Date().toISOString();
      let touched = false;
      for (const acc of readAccountIds) {
        const list = entriesOf(all, acc);
        for (const entry of list) {
          if (matchedLocalIds.has(entry.id)) {
            entry.lastUsedAt = now;
            entry.useCount += 1;
            touched = true;
          }
        }
        if (touched) all[acc] = list;
      }
      if (touched) writeAll(all);
    }

    return NextResponse.json({
      ok: true,
      accountId: writeAccountId,
      count: unified.hits.length,
      sources: unified.counts,
      spineOk: unified.spineOk,
      ...(unified.spineError ? { spineError: unified.spineError } : {}),
      memories: unified.hits.map((hit) => ({
        id: hit.id,
        text: hit.text,
        category: hit.category || hit.source,
        source: hit.source,
        title: hit.title,
        path: hit.path,
        score: hit.score,
      })),
      summary: unified.hits.length
        ? unified.hits
            .map((h) => `- [${h.source}${h.category && h.category !== h.source ? `/${h.category}` : ''}] ${h.title ? `${h.title}: ` : ''}${h.snippet}`)
            .join('\n')
        : 'No matching memories.',
    });
  }

  if (action === 'forget') {
    const id = typeof body.id === 'string' ? body.id : '';
    const query = typeof body.query === 'string' ? body.query : '';

    const removed: MemoryEntry[] = [];
    if (id) {
      for (const acc of readAccountIds) {
        const list = entriesOf(all, acc);
        const matches = list.filter((e) => e.id === id);
        if (matches.length > 0) {
          removed.push(...matches);
          all[acc] = list.filter((e) => e.id !== id);
        }
      }
    } else if (query) {
      const queryTokens = tokenize(query);
      const best = readableItems
        .map((item) => ({
          item,
          score: scoreTextMatch(
            `${item.entry.text} ${item.entry.category}`,
            query,
            queryTokens,
            {
              importance: item.entry.importance,
              timestamp: item.entry.createdAt || item.entry.lastUsedAt,
            },
          ),
        }))
        .filter((h) => h.score > 0)
        .sort((a, b) => b.score - a.score)[0];
      if (best) {
        removed.push(best.item.entry);
        const acc = best.item.accountId;
        all[acc] = entriesOf(all, acc).filter((e) => e.id !== best.item.entry.id);
      }
    } else {
      return NextResponse.json(
        { error: 'id or query is required' },
        { status: 400 },
      );
    }

    if (removed.length === 0) {
      return NextResponse.json({ ok: true, removed: 0, message: 'No matching memory found.' });
    }

    writeAll(all);
    return NextResponse.json({
      ok: true,
      removed: removed.length,
      forgot: removed.map((e) => e.text),
    });
  }

  if (action === 'list') {
    const allEntries = readableItems.map((item) => item.entry);
    return NextResponse.json({
      ok: true,
      accountId: writeAccountId,
      total: allEntries.length,
      entries: allEntries,
    });
  }

  return NextResponse.json(
    { error: `unknown action: ${action || '(none)'}` },
    { status: 400 },
  );
}
