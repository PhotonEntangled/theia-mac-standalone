import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DEFAULT_ORIGIN = 'http://127.0.0.1:30190';

function aletheiaOrigin(): string {
  const explicit = process.env.ALETHEIA_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  const proxy = process.env.JARVIS_AI_PROXY?.trim();
  if (proxy) return proxy.replace(/\/api\/aletheia(?:\/v1)?\/?$/i, '').replace(/\/+$/, '');
  return DEFAULT_ORIGIN;
}

function authHeaders(): Record<string, string> {
  const token = process.env.ALETHEIA_AUTH_TOKEN?.trim() || process.env.JARVIS_AI_PROXY_SECRET?.trim();
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

export async function GET(req: NextRequest) {
  const mode = (req.nextUrl.searchParams.get('mode') || 'debby').trim();
  const vaultFolder = (req.nextUrl.searchParams.get('vaultFolder') || '').trim();
  const origin = aletheiaOrigin();
  const headers = authHeaders();

  try {
    const [vaultRes, overviewRes, tasksRes, threadsRes] = await Promise.all([
      fetch(`${origin}/api/aletheia/vault/list`, { headers, cache: 'no-store', signal: AbortSignal.timeout(8000) }),
      fetch(`${origin}/api/aletheia/harness/overview`, { headers, cache: 'no-store', signal: AbortSignal.timeout(8000) }),
      fetch(`${origin}/api/kanban/tasks?limit=50`, { headers, cache: 'no-store', signal: AbortSignal.timeout(8000) }),
      fetch(`${origin}/api/aletheia/threads`, { headers, cache: 'no-store', signal: AbortSignal.timeout(8000) }),
    ]);

    const [vaultJson, overviewJson, tasksJson, threadsJson] = await Promise.all([
      vaultRes.json().catch(() => null),
      overviewRes.json().catch(() => null),
      tasksRes.json().catch(() => null),
      threadsRes.json().catch(() => null),
    ]);

    const allNotes = Array.isArray(vaultJson?.notes)
      ? (vaultJson.notes as Array<{ path?: string; title?: string; modifiedAt?: string }>)
      : [];
    const folderLower = vaultFolder.toLowerCase();
    const notes = folderLower
      ? allNotes.filter((n) => String(n.path || '').toLowerCase().startsWith(folderLower))
      : allNotes;

    const allSpecialists = Array.isArray(overviewJson?.specialists?.templates)
      ? (overviewJson.specialists.templates as Array<{ id: string; mode: string; modelTier?: string; resolvedModel?: string; enabled?: boolean }>)
      : [];
    const specialists = allSpecialists.filter((s) => s.enabled !== false && s.mode === mode);

    const allTasks = Array.isArray(tasksJson?.items)
      ? tasksJson.items
      : Array.isArray(tasksJson?.tasks)
        ? tasksJson.tasks
        : [];
    const modeTasks = allTasks.filter((t: { labels?: string[]; teamId?: string }) =>
      (t.labels ?? []).includes(mode) || (t.teamId || '').includes(mode),
    );

    const threads = Array.isArray(threadsJson?.threads) ? threadsJson.threads : [];

    return NextResponse.json({
      ok: true,
      mode,
      vaultFolder,
      notes: notes.slice(0, 40),
      specialists,
      tasks: modeTasks.slice(0, 20),
      threads: threads.slice(0, 12),
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Unable to load business workspace context' },
      { status: 502 },
    );
  }
}
