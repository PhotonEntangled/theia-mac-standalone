import { NextRequest, NextResponse } from 'next/server';
import { execFileSync } from 'node:child_process';

const DEFAULT_ORIGIN = 'http://127.0.0.1:30190';
const LOCAL_REPO = 'C:\\Projects\\Aletheia Nexus\\jarvis-aletheia-dev';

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
  const target = (req.nextUrl.searchParams.get('target') || 'local').trim().toLowerCase();
  const repo = (req.nextUrl.searchParams.get('repo') || '').trim();

  if (target === 'server') {
    const qs = repo ? `?repo=${encodeURIComponent(repo)}` : '';
    try {
      const res = await fetch(`${aletheiaOrigin()}/api/aletheia/fs/diff${qs}`, {
        headers: authHeaders(),
        cache: 'no-store',
        signal: AbortSignal.timeout(12_000),
      });
      const data = await res.json().catch(() => ({ ok: false, error: 'Invalid diff response' }));
      return NextResponse.json({ ...data, target: 'server' }, { status: res.status });
    } catch (err) {
      return NextResponse.json(
        { ok: false, error: err instanceof Error ? err.message : 'Server diff unreachable' },
        { status: 502 },
      );
    }
  }

  try {
    const statusRaw = execFileSync('git', ['-C', LOCAL_REPO, 'status', '--porcelain'], { encoding: 'utf8', timeout: 8000 });
    const numstatRaw = execFileSync('git', ['-C', LOCAL_REPO, 'diff', '--numstat'], { encoding: 'utf8', timeout: 8000 });
    const diffRaw = execFileSync('git', ['-C', LOCAL_REPO, 'diff', '--no-color'], { encoding: 'utf8', timeout: 10000, maxBuffer: 512 * 1024 });
    const files = statusRaw
      .split(/\r?\n/)
      .filter(Boolean)
      .slice(0, 100)
      .map((line) => ({ status: line.slice(0, 2).trim() || 'M', file: line.slice(3).trim() }));

    return NextResponse.json({
      ok: true,
      target: 'local',
      repo: LOCAL_REPO,
      files,
      numstat: numstatRaw.trim(),
      diff: diffRaw.slice(0, 250_000),
      truncated: diffRaw.length > 250_000,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Failed to read local git diff' },
      { status: 500 },
    );
  }
}
