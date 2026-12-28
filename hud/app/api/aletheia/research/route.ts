import fs from 'fs';
import path from 'path';
import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DEFAULT_ORIGIN = 'http://127.0.0.1:30190';
const LOCAL_VAULT = process.env.ALETHEIA_VAULT_DIR?.trim() || 'C:\\Projects\\Aletheia Nexus\\THEIA-Vault';

function spineOrigin(): string {
  const explicit = process.env.ALETHEIA_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  const proxy = process.env.JARVIS_AI_PROXY?.trim();
  if (proxy) return proxy.replace(/\/api\/aletheia(?:\/v1)?\/?$/i, '').replace(/\/+$/, '');
  return DEFAULT_ORIGIN;
}

function authHeaders(): Record<string, string> {
  const token = process.env.ALETHEIA_AUTH_TOKEN?.trim() || process.env.JARVIS_AI_PROXY_SECRET?.trim();
  const h: Record<string, string> = { Accept: 'application/json' };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

function scanLocalDirectives(sourceFilter?: string) {
  const dirs = sourceFilter
    ? [path.join(LOCAL_VAULT, 'Sources', sourceFilter === 'discord' ? 'discord' : 'youtube')]
    : [path.join(LOCAL_VAULT, 'Sources', 'youtube'), path.join(LOCAL_VAULT, 'Sources', 'discord')];

  const items: Array<{
    fileName: string;
    directivePath: string;
    sourceType: string;
    title: string;
    editorialState: string;
    compiledAt: string;
  }> = [];

  for (const dir of dirs) {
    try {
      if (!fs.existsSync(dir)) continue;
      const sourceType = path.basename(dir);
      for (const name of fs.readdirSync(dir)) {
        if (!name.endsWith('.md')) continue;
        const full = path.join(dir, name);
        const st = fs.statSync(full);
        items.push({
          fileName: name,
          directivePath: full,
          sourceType,
          title: name.replace(/\.md$/, ''),
          editorialState: 'AI_PROPOSED',
          compiledAt: st.mtime.toISOString(),
        });
      }
    } catch {
      /* ignore */
    }
  }
  return items.sort((a, b) => (a.compiledAt < b.compiledAt ? 1 : -1)).slice(0, 60);
}

export async function GET(req: NextRequest) {
  const source = req.nextUrl.searchParams.get('source') || undefined;
  let statusPayload: Record<string, unknown> = { ok: false, discord: { configured: false, connected: false } };
  let directives: Array<Record<string, unknown>> = [];

  try {
    const [stRes, dirRes] = await Promise.all([
      fetch(`${spineOrigin()}/api/aletheia/research/status`, {
        headers: authHeaders(),
        cache: 'no-store',
        signal: AbortSignal.timeout(4500),
      }),
      fetch(`${spineOrigin()}/api/aletheia/research/directives${source ? `?source=${encodeURIComponent(source)}` : ''}`, {
        headers: authHeaders(),
        cache: 'no-store',
        signal: AbortSignal.timeout(4500),
      }),
    ]);
    if (stRes.ok) statusPayload = (await stRes.json()) as Record<string, unknown>;
    if (dirRes.ok) {
      const d = (await dirRes.json()) as { directives?: Array<Record<string, unknown>> };
      if (Array.isArray(d.directives)) directives = d.directives;
    }
  } catch {
    // Graceful local fallback
  }

  if (directives.length === 0) {
    directives = scanLocalDirectives(source);
  }

  return NextResponse.json(
    {
      ok: true,
      status: statusPayload,
      directives,
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
