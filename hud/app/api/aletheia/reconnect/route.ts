import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const REMOTE_ORIGIN = 'http://127.0.0.1:30190';
const LOCAL_ORIGIN = 'http://127.0.0.1:30190';
const REMOTE_PROXY = `${REMOTE_ORIGIN}/api/aletheia/v1`;
const LOCAL_PROXY = `${LOCAL_ORIGIN}/api/aletheia/v1`;

function currentProxy(): string {
  return (process.env.JARVIS_AI_PROXY?.trim() || REMOTE_PROXY).replace(/\/+$/, '');
}

function originFromProxy(proxyUrl: string): string {
  return proxyUrl.replace(/\/api\/aletheia(?:\/v1)?\/?$/i, '').replace(/\/+$/, '');
}

function targetKind(proxyUrl: string): 'msi' | 'failover' | 'custom' {
  if (proxyUrl.includes('127.0.0.1') || proxyUrl.includes(':8443')) return 'msi';
  if (proxyUrl.includes('127.0.0.1:30190') || proxyUrl.includes('localhost:30190')) return 'failover';
  return 'custom';
}

async function probeHealth(origin: string, timeoutMs = 3000): Promise<boolean> {
  try {
    const res = await fetch(`${origin}/health`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.ok;
  } catch {
    return false;
  }
}

function resolveWorkspaceRoot(): string {
  const cwd = process.cwd();
  // When running from .next/build/standalone, walk back to the repo root.
  const idx = cwd.toLowerCase().indexOf(`${path.sep}.next${path.sep}`);
  return idx > 0 ? cwd.slice(0, idx) : cwd;
}

function persistActiveMarker(proxyUrl: string): void {
  try {
    const port = process.env.PORT?.trim() || '3000';
    const root = resolveWorkspaceRoot();
    fs.writeFileSync(path.join(root, `.active-proxy-${port}.txt`), proxyUrl, 'utf-8');
  } catch {
    /* non-critical */
  }
}

function stopFailoverContainerDetached(): void {
  try {
    const child = spawn('docker', ['stop', 'aletheia-failover'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
  } catch {
    /* docker not running */
  }
}

function launchRestartScriptDetached(): boolean {
  try {
    const root = resolveWorkspaceRoot();
    if (process.platform !== 'win32') {
      const candidates = [
        path.join(root, 'start-theia.command'),
        path.resolve(root, '..', 'start-theia.command'),
      ];
      const macScript = candidates.find((p) => fs.existsSync(p));
      if (macScript) {
        const child = spawn('bash', [macScript], { detached: true, stdio: 'ignore' });
        child.unref();
        return true;
      }
      const dockerChild = spawn('docker', ['start', 'aletheia-spine'], { detached: true, stdio: 'ignore' });
      dockerChild.unref();
      return true;
    }
    const script = path.join(root, 'start-aletheia-jarvis.ps1');
    if (!fs.existsSync(script)) return false;
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', script, '-NoWindow'],
      {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      },
    );
    child.unref();
    return true;
  } catch {
    return false;
  }
}

export async function GET() {
  const proxyUrl = currentProxy();
  const origin = originFromProxy(proxyUrl);
  const target = targetKind(proxyUrl);
  const connected = await probeHealth(origin, 2500);
  const msiAvailable = target === 'msi' ? connected : await probeHealth(REMOTE_ORIGIN, 2500);

  return NextResponse.json({
    ok: true,
    connected,
    target,
    proxyUrl,
    msiAvailable,
  });
}

export async function POST() {
  // 1. Prefer the primary MSI server whenever reachable.
  const msiUp = await probeHealth(REMOTE_ORIGIN, 4000);
  if (msiUp) {
    process.env.JARVIS_AI_PROXY = REMOTE_PROXY;
    persistActiveMarker(REMOTE_PROXY);
    stopFailoverContainerDetached();
    return NextResponse.json({
      ok: true,
      connected: true,
      target: 'msi',
      proxyUrl: REMOTE_PROXY,
      msiAvailable: true,
      message: 'Connected to primary MSI server.',
    });
  }

  // 2. Otherwise check if local Docker failover is already up.
  const localUp = await probeHealth(LOCAL_ORIGIN, 2500);
  if (localUp) {
    process.env.JARVIS_AI_PROXY = LOCAL_PROXY;
    persistActiveMarker(LOCAL_PROXY);
    return NextResponse.json({
      ok: true,
      connected: true,
      target: 'failover',
      proxyUrl: LOCAL_PROXY,
      msiAvailable: false,
      message: 'MSI offline. Switched to local Docker failover.',
    });
  }

  // 3. Neither is up yet: trigger start-aletheia-jarvis.ps1 to boot Docker Desktop + aletheia-failover.
  const launched = launchRestartScriptDetached();
  process.env.JARVIS_AI_PROXY = LOCAL_PROXY;
  persistActiveMarker(LOCAL_PROXY);
  return NextResponse.json({
    ok: true,
    connected: false,
    startingFailover: launched,
    target: 'failover',
    proxyUrl: LOCAL_PROXY,
    msiAvailable: false,
    message: launched
      ? 'MSI offline. Starting Docker failover in background — retry in ~15s.'
      : 'MSI offline and restart script not found.',
  });
}
