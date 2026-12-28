import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface VersionManifest {
  version: string;
  releasedAt?: string;
  repo?: string;
  branch?: string;
  notes?: string;
}

interface UpdateStatusFile {
  state: 'idle' | 'updating' | 'done' | 'error';
  targetVersion?: string;
  message?: string;
  startedAt?: number;
  updatedAt?: number;
}

function resolveWorkspaceRoot(): string {
  const cwd = process.cwd();
  const idx = cwd.toLowerCase().indexOf(`${path.sep}.next${path.sep}`);
  return idx > 0 ? cwd.slice(0, idx) : cwd;
}

function resolveBundleRoot(): string {
  const ws = resolveWorkspaceRoot();
  const parent = path.resolve(ws, '..');
  if (fs.existsSync(path.join(parent, 'VERSION.json'))) return parent;
  return ws;
}

function readJsonSafe<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as T;
  } catch {
    return null;
  }
}

function readEnvToken(filePath: string): string {
  try {
    if (!fs.existsSync(filePath)) return '';
    for (const raw of fs.readFileSync(filePath, 'utf-8').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#') || !line.includes('=')) continue;
      const eq = line.indexOf('=');
      const k = line.slice(0, eq).trim();
      if (k === 'GITHUB_TOKEN' || k === 'GH_TOKEN') {
        return line.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
      }
    }
  } catch {
    /* ignore */
  }
  return '';
}

function isNewerVersion(localVer: string, remoteVer: string): boolean {
  const a = localVer.replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const b = remoteVer.replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(a.length, b.length, 3);
  for (let i = 0; i < len; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (bv > av) return true;
    if (bv < av) return false;
  }
  return false;
}

export async function GET() {
  const ws = resolveWorkspaceRoot();
  const bundleRoot = resolveBundleRoot();
  const local = readJsonSafe<VersionManifest>(path.join(bundleRoot, 'VERSION.json'));

  if (process.env.NEXT_PUBLIC_THEIA_STANDALONE !== 'true' && !local) {
    return NextResponse.json({ ok: true, enabled: false });
  }

  const localVersion = local?.version || '1.0.0';
  const repo = process.env.THEIA_UPDATE_REPO?.trim() || local?.repo || 'PhotonEntangled/theia-mac-standalone';
  const branch = local?.branch || 'main';
  const status = readJsonSafe<UpdateStatusFile>(path.join(bundleRoot, 'logs', 'update-status.json')) ?? {
    state: 'idle',
  };

  const token =
    process.env.GITHUB_TOKEN?.trim() ||
    process.env.GH_TOKEN?.trim() ||
    readEnvToken(path.join(ws, '.env.local'));

  let remote: VersionManifest | null = null;
  let remoteHttpStatus = 0;

  if (token) {
    try {
      const res = await fetch(
        `https://api.github.com/repos/${repo}/contents/VERSION.json?ref=${encodeURIComponent(branch)}`,
        {
          headers: {
            Accept: 'application/vnd.github.raw',
            Authorization: `Bearer ${token}`,
            'User-Agent': 'THEIA-Updater',
          },
          cache: 'no-store',
          signal: AbortSignal.timeout(4000),
        },
      );
      remoteHttpStatus = res.status;
      if (res.ok) remote = (await res.json()) as VersionManifest;
    } catch {
      /* fall through to raw */
    }
  }

  if (!remote) {
    try {
      const res = await fetch(
        `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(branch)}/VERSION.json`,
        { cache: 'no-store', signal: AbortSignal.timeout(4000) },
      );
      remoteHttpStatus = res.status;
      if (res.ok) remote = (await res.json()) as VersionManifest;
    } catch {
      /* offline or unreachable */
    }
  }

  const remoteVersion = remote?.version ?? null;
  const updateAvailable = Boolean(remoteVersion && isNewerVersion(localVersion, remoteVersion));

  return NextResponse.json({
    ok: true,
    enabled: true,
    repo,
    localVersion,
    remoteVersion,
    updateAvailable,
    remoteNotes: remote?.notes ?? '',
    repoUnpublished: remoteHttpStatus === 404,
    status,
  });
}

export async function POST() {
  const bundleRoot = resolveBundleRoot();
  const candidates =
    process.platform === 'linux'
      ? [path.join(bundleRoot, 'update-theia.sh'), path.join(bundleRoot, 'update-theia.command')]
      : [path.join(bundleRoot, 'update-theia.command'), path.join(bundleRoot, 'update-theia.sh')];
  const updaterPath = candidates.find((p) => fs.existsSync(p));
  if (!updaterPath) {
    return NextResponse.json(
      { ok: false, error: 'Updater script not found in bundle root.' },
      { status: 404 },
    );
  }

  const logsDir = path.join(bundleRoot, 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  const initialStatus: UpdateStatusFile = {
    state: 'updating',
    startedAt: Date.now(),
    updatedAt: Date.now(),
    message: 'Downloading update and rebuilding THEIA...',
  };
  fs.writeFileSync(path.join(logsDir, 'update-status.json'), JSON.stringify(initialStatus, null, 2), 'utf-8');

  const child = spawn('bash', [updaterPath], {
    cwd: bundleRoot,
    detached: true,
    stdio: 'ignore',
  });
  child.unref();

  return NextResponse.json({ ok: true, started: true });
}
