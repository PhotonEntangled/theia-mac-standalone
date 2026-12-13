import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn, type ChildProcess } from 'child_process';

export interface LocalVoiceSidecarInfo {
  available: boolean;
  starting?: boolean;
  origin?: string;
  secret?: string;
  reason?: string;
  phase?: 'installing' | 'starting' | 'loading' | 'ready' | 'unavailable';
  detail?: string;
}

interface StateFile {
  port: number;
  secret: string;
  pid?: number;
}

const STATE_FILE = path.join(process.cwd(), '.local-voice.json');
const DEFAULT_EXE = 'C:\\Program Files\\Jarvis\\resources\\scripts\\dist\\local_voice\\local_voice.exe';

function resolveDataDir(): string {
  if (process.env.JARVIS_DATA_DIR?.trim()) return process.env.JARVIS_DATA_DIR.trim();
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'AletheiaDesktop');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'AletheiaDesktop');
  }
  return path.join(os.homedir(), '.local', 'share', 'AletheiaDesktop');
}

function resolvePythonSidecar(): { python: string; script: string } | null {
  const dataDir = resolveDataDir();
  const pythonCandidates = [
    process.env.JARVIS_VOICE_PYTHON?.trim(),
    process.platform === 'win32'
      ? path.join(dataDir, 'voice-venv', 'Scripts', 'python.exe')
      : path.join(dataDir, 'voice-venv', 'bin', 'python'),
    ...(process.platform === 'win32' ? [] : [path.join(dataDir, 'voice-venv', 'bin', 'python3')]),
  ].filter((p): p is string => Boolean(p));

  const scriptCandidates = [
    process.env.JARVIS_VOICE_SCRIPT?.trim(),
    path.join(process.cwd(), 'scripts', 'local_voice.py'),
    path.join(process.cwd(), '..', '..', 'scripts', 'local_voice.py'),
    path.join(process.cwd(), '..', '..', '..', 'scripts', 'local_voice.py'),
  ].filter((p): p is string => Boolean(p));

  const script = scriptCandidates.find((s) => {
    try { return fs.existsSync(s); } catch { return false; }
  });
  if (!script) return null;

  for (const py of pythonCandidates) {
    try {
      if (fs.existsSync(py)) return { python: py, script };
    } catch {
      // ignore
    }
  }
  return null;
}

let child: ChildProcess | null = null;
let currentState: StateFile | null = null;
let startInFlight: Promise<LocalVoiceSidecarInfo> | null = null;
let lastError: string | null = null;

function resolveExePath(): string | null {
  const candidates = [
    process.env.JARVIS_LOCAL_VOICE_EXE?.trim(),
    DEFAULT_EXE,
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // ignore
    }
  }
  return null;
}

function resolveAssetsDir(): string {
  const candidates = [
    process.env.JARVIS_VOICE_ASSETS?.trim(),
    path.join(process.cwd(), 'voice'),
    'C:\\Program Files\\Jarvis\\resources\\app\\voice',
    'C:\\Program Files\\Jarvis\\resources\\voice',
  ].filter((p): p is string => Boolean(p));

  for (const dir of candidates) {
    try {
      if (fs.existsSync(path.join(dir, 'jarvis_voice.safetensors'))) return dir;
    } catch {
      // ignore
    }
  }
  return path.join(process.cwd(), 'voice');
}

function readStateFile(): StateFile | null {
  try {
    const raw = fs.readFileSync(STATE_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<StateFile>;
    if (typeof parsed.port === 'number' && parsed.port > 0 && typeof parsed.secret === 'string' && parsed.secret) {
      return { port: parsed.port, secret: parsed.secret, pid: parsed.pid };
    }
  } catch {
    // missing or unreadable
  }
  return null;
}

function writeStateFile(state: StateFile): void {
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf-8');
  } catch {
    // non-fatal
  }
}

async function probeOrigin(origin: string, secret: string): Promise<{ reachable: boolean; ready: boolean; detail: string }> {
  try {
    const res = await fetch(`${origin}/status`, {
      headers: { Authorization: `Bearer ${secret}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return { reachable: false, ready: false, detail: `HTTP ${res.status}` };
    const body = (await res.json().catch(() => ({}))) as {
      ready?: boolean;
      voice?: { detail?: string; state?: string };
      ears?: { detail?: string; state?: string };
    };
    if (body.ready) return { reachable: true, ready: true, detail: 'Ready' };
    const waiting = body.voice?.state !== 'ready' ? body.voice : body.ears;
    return { reachable: true, ready: false, detail: waiting?.detail ?? 'Loading local voice models...' };
  } catch {
    return { reachable: false, ready: false, detail: 'Not reachable' };
  }
}

async function spawnSidecar(): Promise<LocalVoiceSidecarInfo> {
  const pySidecar = resolvePythonSidecar();
  const exe = pySidecar ? null : resolveExePath();
  if (!pySidecar && !exe) {
    lastError = 'Local voice engine executable not found.';
    return { available: false, phase: 'unavailable', reason: lastError };
  }

  const secret = crypto.randomBytes(24).toString('hex');
  const assetsDir = resolveAssetsDir();
  const dataDir = resolveDataDir();
  lastError = null;

  return new Promise<LocalVoiceSidecarInfo>((resolve) => {
    let settled = false;
    const finish = (info: LocalVoiceSidecarInfo) => {
      if (settled) return;
      settled = true;
      resolve(info);
    };

    const cmd = pySidecar ? pySidecar.python : exe!;
    const args = pySidecar ? [pySidecar.script] : [];
    const cwd = pySidecar ? path.dirname(pySidecar.script) : path.dirname(exe!);

    const proc = spawn(cmd, args, {
      cwd,
      env: {
        ...process.env,
        JARVIS_VOICE_SECRET: secret,
        JARVIS_VOICE_ASSETS: assetsDir,
        JARVIS_VOICE_MODELS: process.env.JARVIS_VOICE_MODELS?.trim() || path.join(dataDir, 'voice-models'),
        JARVIS_TTS_ENGINE: process.env.JARVIS_TTS_ENGINE?.trim() || 'kokoro',
        JARVIS_STT_ENGINE: process.env.JARVIS_STT_ENGINE?.trim() || 'parakeet',
        JARVIS_DEFAULT_VOICE: process.env.JARVIS_DEFAULT_VOICE?.trim() || 'af_heart',
        JARVIS_VOICE_STANDALONE: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    child = proc;

    let stdoutBuf = '';
    let lastStderr = '';
    proc.stderr?.on('data', (chunk: Buffer) => {
      lastStderr = (lastStderr + chunk.toString('utf-8')).slice(-4096);
    });
    const timer = setTimeout(() => {
      finish({
        available: false,
        starting: true,
        phase: 'starting',
        detail: 'Starting local voice engine...',
      });
    }, 8000);

    proc.stdout?.on('data', (chunk: Buffer) => {
      stdoutBuf += chunk.toString('utf-8');
      let nl: number;
      while ((nl = stdoutBuf.indexOf('\n')) >= 0) {
        const line = stdoutBuf.slice(0, nl).trim();
        stdoutBuf = stdoutBuf.slice(nl + 1);
        if (!line.startsWith('{')) continue;
        try {
          const msg = JSON.parse(line) as { event?: string; port?: number };
          if (msg.event === 'ready' && typeof msg.port === 'number' && msg.port > 0) {
            clearTimeout(timer);
            currentState = { port: msg.port, secret, pid: proc.pid };
            writeStateFile(currentState);
            finish({
              available: true,
              phase: 'loading',
              detail: 'Loading local voice models...',
              origin: `http://127.0.0.1:${msg.port}`,
              secret,
            });
          }
        } catch {
          // ignore non-JSON lines
        }
      }
    });

    proc.on('error', (err) => {
      clearTimeout(timer);
      lastError = err.message;
      child = null;
      finish({ available: false, phase: 'unavailable', reason: err.message });
    });

    proc.on('exit', (code) => {
      clearTimeout(timer);
      if (child === proc) child = null;
      if (!settled) {
        lastError = `Local voice engine exited (${code ?? 'unknown'}).`;
        finish({ available: false, phase: 'unavailable', reason: lastError });
      }
    });
  });
}

/**
 * Returns connection info for the local Python voice sidecar in owner mode,
 * reusing an already-running sidecar or lazily spawning it on demand.
 */
export async function getLocalVoiceSidecarInfo(): Promise<LocalVoiceSidecarInfo> {
  if (process.env.JARVIS_LOCAL_OWNER_MODE !== 'true') {
    return { available: false, phase: 'unavailable', reason: 'Local owner mode is not enabled.' };
  }

  const candidate = currentState ?? readStateFile();
  if (candidate) {
    const origin = `http://127.0.0.1:${candidate.port}`;
    const probe = await probeOrigin(origin, candidate.secret);
    if (probe.reachable) {
      currentState = candidate;
      return {
        available: true,
        phase: probe.ready ? 'ready' : 'loading',
        detail: probe.detail,
        origin,
        secret: candidate.secret,
      };
    }
  }

  if (child && !child.killed && child.exitCode === null) {
    return {
      available: false,
      starting: true,
      phase: 'starting',
      detail: 'Starting local voice engine...',
    };
  }

  if (!startInFlight) {
    startInFlight = spawnSidecar().finally(() => {
      startInFlight = null;
    });
  }
  return startInFlight;
}
