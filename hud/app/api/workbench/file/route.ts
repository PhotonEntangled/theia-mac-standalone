import { NextRequest, NextResponse } from 'next/server';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const DEFAULT_ORIGIN = 'http://127.0.0.1:30190';

const LOCAL_ALLOWED_ROOTS = [
  'C:\\Projects\\Aletheia Nexus\\jarvis-aletheia-dev',
  '~/theia\\jarvis\\exports',
];

const SECRET_NAME_RE = /(?:^|[\\/])(?:\.env(?:\..*)?|\.ssh|id_rsa.*|id_ed25519.*|.*\.pem|.*\.key|.*secret.*\.json|.*token.*\.json)$/i;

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

function resolveLocalPath(rawPath: string): { ok: true; real: string } | { ok: false; status: number; error: string } {
  const trimmed = rawPath.trim();
  if (!trimmed) return { ok: false, status: 400, error: 'path is required' };
  if (trimmed.includes('\0') || trimmed.split(/[\\/]/).includes('..')) {
    return { ok: false, status: 403, error: 'Path traversal blocked' };
  }
  if (SECRET_NAME_RE.test(trimmed)) {
    return { ok: false, status: 403, error: 'Secret file blocked' };
  }
  const abs = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(LOCAL_ALLOWED_ROOTS[0], trimmed);
  let real: string;
  try {
    real = fs.realpathSync(abs);
  } catch {
    return { ok: false, status: 404, error: 'Path not found' };
  }
  if (SECRET_NAME_RE.test(real)) {
    return { ok: false, status: 403, error: 'Secret file blocked' };
  }
  const lowerReal = real.toLowerCase();
  const allowed = LOCAL_ALLOWED_ROOTS.some((root) => {
    try {
      const realRoot = fs.realpathSync(root).toLowerCase();
      return lowerReal === realRoot || lowerReal.startsWith(realRoot + path.sep);
    } catch {
      return false;
    }
  });
  if (!allowed) return { ok: false, status: 403, error: 'Path outside allowlisted local roots' };
  return { ok: true, real };
}

function guessLang(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const map: Record<string, string> = {
    '.ts': 'typescript',
    '.tsx': 'tsx',
    '.js': 'javascript',
    '.mjs': 'javascript',
    '.jsx': 'jsx',
    '.json': 'json',
    '.md': 'markdown',
    '.py': 'python',
    '.ps1': 'powershell',
    '.css': 'css',
    '.html': 'html',
    '.yml': 'yaml',
    '.yaml': 'yaml',
  };
  return map[ext] || 'text';
}

export async function GET(req: NextRequest) {
  const rawPath = (req.nextUrl.searchParams.get('path') || req.nextUrl.searchParams.get('listDir') || '').trim();
  const sourceParam = (req.nextUrl.searchParams.get('source') || '').trim().toLowerCase();
  const startLine = req.nextUrl.searchParams.get('startLine') || '';
  const endLine = req.nextUrl.searchParams.get('endLine') || '';

  const isServerPath = sourceParam === 'server' || rawPath.startsWith('/srv/');
  if (isServerPath) {
    const params = new URLSearchParams();
    params.set('path', rawPath || '/srv/aletheia/stack/theia-nerve');
    if (startLine) params.set('startLine', startLine);
    if (endLine) params.set('endLine', endLine);
    try {
      const res = await fetch(`${aletheiaOrigin()}/api/aletheia/fs/read?${params.toString()}`, {
        headers: authHeaders(),
        cache: 'no-store',
        signal: AbortSignal.timeout(10_000),
      });
      const data = await res.json().catch(() => ({ ok: false, error: 'Invalid server response' }));
      return NextResponse.json({ ...data, source: 'server' }, { status: res.status });
    } catch (err) {
      return NextResponse.json(
        { ok: false, error: err instanceof Error ? err.message : 'Server file read unreachable' },
        { status: 502 },
      );
    }
  }

  const resolved = resolveLocalPath(rawPath || LOCAL_ALLOWED_ROOTS[0]);
  if (!resolved.ok) return NextResponse.json({ ok: false, error: resolved.error }, { status: resolved.status });

  const st = await fsp.stat(resolved.real).catch(() => null);
  if (!st) return NextResponse.json({ ok: false, error: 'Not found' }, { status: 404 });

  if (st.isDirectory()) {
    const entries = await fsp.readdir(resolved.real, { withFileTypes: true });
    const items = entries
      .filter((e) => e.name !== 'node_modules' && e.name !== '.git' && e.name !== '.next' && !e.name.startsWith('.env'))
      .slice(0, 200)
      .map((e) => ({
        name: e.name,
        path: path.join(resolved.real, e.name),
        type: e.isDirectory() ? 'dir' : 'file',
      }))
      .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
    return NextResponse.json({ ok: true, kind: 'dir', source: 'local', path: resolved.real, items });
  }

  if (st.size > 256 * 1024) {
    return NextResponse.json({ ok: false, error: 'File exceeds 256 KB preview limit' }, { status: 413 });
  }
  const buf = await fsp.readFile(resolved.real);
  if (buf.includes(0)) {
    return NextResponse.json({ ok: false, error: 'Binary file cannot be previewed' }, { status: 415 });
  }
  const text = buf.toString('utf8');
  const allLines = text.split(/\r?\n/);
  const totalLines = allLines.length;
  const sNum = Number(startLine);
  const eNum = Number(endLine);
  const sLine = Number.isFinite(sNum) && sNum >= 1 ? Math.min(Math.trunc(sNum), totalLines) : 1;
  const eLine = Number.isFinite(eNum) && eNum >= sLine ? Math.min(Math.trunc(eNum), totalLines) : totalLines;

  return NextResponse.json({
    ok: true,
    kind: 'file',
    source: 'local',
    path: resolved.real,
    language: guessLang(resolved.real),
    totalLines,
    startLine: sLine,
    endLine: eLine,
    content: allLines.slice(sLine - 1, eLine).join('\n'),
  });
}
