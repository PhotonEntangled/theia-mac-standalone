import fs from 'fs';
import path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { resolveJarvisDataDir } from '@/app/lib/server/dataDir';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Typed conversations with Jarvis (the Message page), kept on this computer:
 * one file per conversation, in a folder per account.
 *
 *   GET  ?account=            the list, newest first (titles and a preview only)
 *   GET  ?account=&id=        one conversation in full
 *   PUT  ?account=            saves one conversation ({ conversation })
 *   DELETE ?account=&id=      removes one
 */

const MAX_BYTES = 6_000_000;
const MAX_KEPT = 400;

interface Stored {
  id: string;
  title?: string;
  pinned?: boolean;
  updatedAt?: number;
  items?: Array<{ id?: string; kind?: string; text?: string; ts?: number }>;
}

const DEFAULT_SPINE_ORIGIN = 'http://127.0.0.1:30190';

function aletheiaOrigin(): string {
  const explicit = process.env.ALETHEIA_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  const proxy = process.env.JARVIS_AI_PROXY?.trim();
  if (proxy) return proxy.replace(/\/api\/aletheia(?:\/v1)?\/?$/i, '').replace(/\/+$/, '');
  return DEFAULT_SPINE_ORIGIN;
}

function spineAuthHeaders(json = false): Record<string, string> {
  const token = process.env.ALETHEIA_AUTH_TOKEN?.trim() || process.env.JARVIS_AI_PROXY_SECRET?.trim();
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (json) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function mirrorConversationToSpine(conversation: Stored): Promise<void> {
  const items = Array.isArray(conversation.items) ? conversation.items : [];
  const messages = items
    .filter((item) => (item.kind === 'user' || item.kind === 'jarvis') && typeof item.text === 'string' && item.text.trim().length > 0)
    .map((item) => ({
      id: typeof item.id === 'string' ? item.id : undefined,
      role: item.kind === 'jarvis' ? ('assistant' as const) : ('user' as const),
      text: item.text as string,
      ts: typeof item.ts === 'number' ? item.ts : undefined,
    }));
  if (messages.length === 0) return;

  try {
    await fetch(`${aletheiaOrigin()}/api/aletheia/threads/mirror`, {
      method: 'POST',
      headers: spineAuthHeaders(true),
      body: JSON.stringify({
        threadId: conversation.id,
        title: conversation.title || 'Desktop Friday',
        source: 'friday',
        pinned: Boolean(conversation.pinned),
        updatedAt: conversation.updatedAt,
        messages,
      }),
      cache: 'no-store',
      signal: AbortSignal.timeout(4000),
    });
  } catch (err) {
    console.warn('[api/message] Mirror to aletheia-server skipped:', err instanceof Error ? err.message : String(err));
  }
}

async function deleteMirroredConversationOnSpine(id: string): Promise<void> {
  if (!id.trim()) return;
  try {
    await fetch(`${aletheiaOrigin()}/api/aletheia/threads/mirror/${encodeURIComponent(id.trim())}?source=friday`, {
      method: 'DELETE',
      headers: spineAuthHeaders(),
      cache: 'no-store',
      signal: AbortSignal.timeout(4000),
    });
  } catch (err) {
    console.warn('[api/message] Delete mirror on aletheia-server skipped:', err instanceof Error ? err.message : String(err));
  }
}

const safe = (value: string | null, fallback = '') => (value ?? fallback).toLowerCase().replace(/[^a-z0-9_.@-]/g, '_').slice(0, 80);

function folder(account: string): string {
  return path.join(resolveJarvisDataDir(), 'jarvis-messages', safe(account, 'default') || 'default');
}

function fileFor(account: string, id: string): string | null {
  const clean = safe(id);
  if (!clean || clean !== id.toLowerCase()) return null;
  return path.join(folder(account), `${clean}.json`);
}

function preview(c: Stored): string {
  const items = c.items ?? [];
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if ((item.kind === 'user' || item.kind === 'jarvis') && item.text) return item.text.replace(/\s+/g, ' ').slice(0, 90);
  }
  return '';
}

export async function GET(request: NextRequest) {
  const account = request.nextUrl.searchParams.get('account') ?? 'default';
  const id = request.nextUrl.searchParams.get('id');

  if (id) {
    const file = fileFor(account, id);
    if (!file) return NextResponse.json({ error: 'That is not a conversation.' }, { status: 400 });
    try {
      return NextResponse.json({ conversation: JSON.parse(await fs.promises.readFile(file, 'utf-8')) });
    } catch {
      return NextResponse.json({ error: 'That conversation is not here.' }, { status: 404 });
    }
  }

  let names: string[] = [];
  try { names = (await fs.promises.readdir(folder(account))).filter((n) => n.endsWith('.json')); } catch { /* none yet */ }
  const conversations = (
    await Promise.all(names.map(async (name) => {
      try {
        const c = JSON.parse(await fs.promises.readFile(path.join(folder(account), name), 'utf-8')) as Stored;
        if (!c?.id) return null;
        return { id: c.id, title: c.title || 'New message', pinned: !!c.pinned, updatedAt: c.updatedAt ?? 0, preview: preview(c) };
      } catch {
        return null;
      }
    }))
  )
    .filter((c): c is NonNullable<typeof c> => c !== null)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_KEPT);
  return NextResponse.json({ conversations });
}

export async function PUT(request: NextRequest) {
  const account = request.nextUrl.searchParams.get('account') ?? 'default';
  let raw: string;
  try { raw = await request.text(); } catch { return NextResponse.json({ error: 'That could not be read.' }, { status: 400 }); }
  if (raw.length > MAX_BYTES) return NextResponse.json({ error: 'That conversation is too large to keep.' }, { status: 413 });
  let conversation: Stored | undefined;
  try { conversation = (JSON.parse(raw) as { conversation?: Stored }).conversation; } catch { /* handled below */ }
  const file = conversation?.id ? fileFor(account, conversation.id) : null;
  if (!conversation || !file) return NextResponse.json({ error: 'There is no conversation in that request.' }, { status: 400 });

  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  // Written beside and renamed, so a crash mid-write never leaves half a conversation.
  const tmp = `${file}.tmp`;
  await fs.promises.writeFile(tmp, JSON.stringify(conversation));
  await fs.promises.rename(tmp, file);
  void mirrorConversationToSpine(conversation);
  return NextResponse.json({ ok: true });
}

export async function DELETE(request: NextRequest) {
  const account = request.nextUrl.searchParams.get('account') ?? 'default';
  const rawId = request.nextUrl.searchParams.get('id') ?? '';
  const file = fileFor(account, rawId);
  if (!file) return NextResponse.json({ error: 'That is not a conversation.' }, { status: 400 });
  try { await fs.promises.unlink(file); } catch { /* already gone */ }
  void deleteMirroredConversationOnSpine(rawId);
  return NextResponse.json({ ok: true });
}
