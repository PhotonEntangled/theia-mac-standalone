import { NextRequest, NextResponse } from 'next/server';
import {
  aletheiaOrigin,
  searchUnifiedMemory,
  spineAuthHeaders,
} from '@/app/lib/server/memorySearch';

/**
 * Unified Obsidian / THEIA-Vault + Local Memory proxy for Desktop Jarvis.
 * - ?path=... -> reads a single vault note (/api/aletheia/vault/note)
 * - ?q=...    -> unified search across local_memory, memory_file, session_trace, and spine_vault
 * - default   -> lists vault notes (/api/aletheia/vault/list)
 */
export async function GET(req: NextRequest) {
  const notePath = req.nextUrl.searchParams.get('path')?.trim();
  const query = req.nextUrl.searchParams.get('q')?.trim();
  const limitParam = Number(req.nextUrl.searchParams.get('limit'));
  const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(limitParam, 50) : 15;

  if (query && !notePath) {
    const unified = await searchUnifiedMemory(query, {
      limit,
      spineTimeoutMs: 10_000,
      hudTimeoutMs: 2_500,
    });
    return NextResponse.json({
      ok: true,
      query,
      count: unified.hits.length,
      results: unified.hits,
      hits: unified.hits,
      sources: unified.counts,
      spineOk: unified.spineOk,
      ...(unified.spineError ? { spineError: unified.spineError } : {}),
    });
  }

  const origin = aletheiaOrigin();
  const target = notePath
    ? `${origin}/api/aletheia/vault/note?path=${encodeURIComponent(notePath)}`
    : `${origin}/api/aletheia/vault/list`;

  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(target, {
        headers: spineAuthHeaders(),
        cache: 'no-store',
        signal: AbortSignal.timeout(12_000),
      });
      if ((res.status === 502 || res.status === 503 || res.status === 504) && attempt === 0) {
        await new Promise((r) => setTimeout(r, 250));
        continue;
      }
      const data = await res.json().catch(() => ({ ok: false }));
      return NextResponse.json(data, { status: res.status });
    } catch (err) {
      lastErr = err;
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 250));
        continue;
      }
    }
  }

  return NextResponse.json(
    {
      ok: false,
      error: lastErr instanceof Error ? lastErr.message : 'Obsidian vault unreachable',
      target,
      hint: 'Verify Tailscale connection to 127.0.0.1 and aletheia-nerve.service health.',
    },
    { status: 502 },
  );
}
