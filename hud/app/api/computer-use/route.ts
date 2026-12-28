import { NextRequest, NextResponse } from 'next/server';
import { spawn, execFileSync } from 'child_process';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { requireAiProxy, type AiProxy } from '../../lib/aiProxy';
import { MODELS } from '../../lib/server/models';
// Loaded for its effect: it tells the gate what the user chose not to be asked about.
import '../../lib/server/approvals';
import { acquireScreen, attachProcess, cancel, finishRun, isAuthorized, releaseScreen, requestApproval, wasStopped } from '../../lib/server/computerGate';

// In production the packaged app shares one copy of the PyInstaller binaries
// with the Electron main process, at Resources/scripts; main.ts passes its
// location through JARVIS_SCRIPTS_DIR. In development, and if that env var is
// ever missing, fall back to the scripts dir next to process.cwd().
const SCRIPTS_DIR = process.env.JARVIS_SCRIPTS_DIR || path.join(process.cwd(), 'scripts');

// Use both process.platform and process.env.OS — some Electron-as-Node
// launch environments on Windows have process.platform !== 'win32' even
// though the OS is Windows. process.env.OS is reliably 'Windows_NT' on Windows.
const IS_WINDOWS = process.platform === 'win32' || process.env.OS === 'Windows_NT';

// On Windows we expect the .exe; on other platforms no extension.
// resolveRealBinaryPath() also checks the alternate name so a macOS binary
// that was accidentally cross-bundled is not silently spawned on Windows
// (it would spawn as ENOENT because Windows can't execute a Mach-O binary).
function resolveRealBinaryPath(): string | null {
  const base = path.join(SCRIPTS_DIR, 'dist', 'computer_use');
  if (IS_WINDOWS) {
    if (fs.existsSync(base + '.exe')) return base + '.exe';
    // .exe missing — the macOS binary may be present but is useless on Windows
    return null;
  }
  if (fs.existsSync(base)) return base;
  return null;
}

const BINARY_PATH = path.resolve(
  path.join(SCRIPTS_DIR, 'dist', IS_WINDOWS ? 'computer_use.exe' : 'computer_use')
);
const SCRIPT_PATH = path.resolve(path.join(SCRIPTS_DIR, 'computer_use.py'));

// Candidate Python binaries — used only when the compiled binary is absent.
const PYTHON_CANDIDATES_UNIX = [
  ...(process.env.JARVIS_PYTHON_PATH?.trim() ? [process.env.JARVIS_PYTHON_PATH.trim()] : []),
  ...(process.env.JARVIS_DATA_DIR?.trim()
    ? [path.join(process.env.JARVIS_DATA_DIR.trim(), 'cu-venv', 'bin', 'python')]
    : []),
  path.join(os.homedir(), '.local', 'share', 'AletheiaDesktop', 'cu-venv', 'bin', 'python'),
  path.join(os.homedir(), 'opt', 'anaconda3', 'bin', 'python3'),
  path.join(os.homedir(), 'anaconda3', 'bin', 'python3'),
  '/opt/anaconda3/bin/python3',
  path.join(os.homedir(), 'opt', 'miniconda3', 'bin', 'python3'),
  path.join(os.homedir(), 'miniconda3', 'bin', 'python3'),
  '/opt/miniconda3/bin/python3',
  '/opt/homebrew/bin/python3',
  '/usr/local/bin/python3',
  path.join(os.homedir(), '.pyenv', 'shims', 'python3'),
  '/usr/bin/python3',
  'python3',
];

const PYTHON_CANDIDATES_WIN = [
  'C:\\Python313\\python.exe',
  'C:\\Python312\\python.exe',
  path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python313', 'python.exe'),
  path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python312', 'python.exe'),
  path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python311', 'python.exe'),
  path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python310', 'python.exe'),
  path.join(os.homedir(), 'anaconda3', 'python.exe'),
  path.join(os.homedir(), 'miniconda3', 'python.exe'),
  path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Python', 'Python312', 'python.exe'),
  path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Python', 'Python311', 'python.exe'),
];

let cachedScriptRunner: { cmd: string; args: string[] } | null = null;

/** Ensures System32 is on Path/PATH so py.exe, python, and where.exe resolve on Windows. */
function processEnvForWinChild(): NodeJS.ProcessEnv {
  if (process.platform !== 'win32') return process.env;
  const base = process.env.Path || process.env.PATH || '';
  const merged = [
    base,
    'C:\\Windows\\System32',
    'C:\\Windows',
    'C:\\Windows\\System32\\Wbem',
    'C:\\Windows\\System32\\WindowsPowerShell\\v1.0',
  ]
    .filter(Boolean)
    .join(';');
  return { ...process.env, Path: merged, PATH: merged };
}

function whereExe(): string {
  const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  return path.join(root, 'System32', 'where.exe');
}

/** First python.exe on PATH (Windows), via where.exe */
function firstPythonFromWhere(name: 'python' | 'python3'): string | null {
  if (process.platform !== 'win32') return null;
  try {
    const out = execFileSync(whereExe(), [name], {
      encoding: 'utf8',
      timeout: 8000,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: processEnvForWinChild(),
    });
    const line = out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find((s) => s.length > 0 && !s.startsWith('INFO:'));
    if (line && fs.existsSync(line)) return line;
  } catch {
    /* ignore */
  }
  return null;
}

/**
 * Resolves how to run computer_use.py when the PyInstaller binary is missing.
 * Windows: prefer `py -3`, then `python` / `python3` on PATH, then common install paths.
 * Never return a bare `python3` on Windows without verifying it exists (avoids spawn ENOENT).
 */
function resolveScriptRunner(task: string): { cmd: string; args: string[] } | null {
  if (cachedScriptRunner) {
    const { cmd } = cachedScriptRunner;
    const baseArgs = cachedScriptRunner.args.slice(0, -1);
    return { cmd, args: [...baseArgs, task] };
  }

  const tryCmd = (cmd: string, args: string[], env?: NodeJS.ProcessEnv) => {
    try {
      execFileSync(cmd, args, { timeout: 5000, stdio: 'pipe', env: env ?? process.env });
      return true;
    } catch {
      return false;
    }
  };

  if (process.platform === 'win32') {
    const winEnv = processEnvForWinChild();
    if (tryCmd('py', ['-3', '--version'], winEnv)) {
      cachedScriptRunner = { cmd: 'py', args: ['-3', SCRIPT_PATH, task] };
      return cachedScriptRunner;
    }
    for (const name of ['python', 'python3'] as const) {
      if (tryCmd(name, ['--version'], winEnv)) {
        cachedScriptRunner = { cmd: name, args: [SCRIPT_PATH, task] };
        return cachedScriptRunner;
      }
    }
    for (const name of ['python3', 'python'] as const) {
      const full = firstPythonFromWhere(name);
      if (full && tryCmd(full, ['--version'], winEnv)) {
        cachedScriptRunner = { cmd: full, args: [SCRIPT_PATH, task] };
        return cachedScriptRunner;
      }
    }
    for (const candidate of PYTHON_CANDIDATES_WIN) {
      if (!candidate || !fs.existsSync(candidate)) continue;
      try {
        execFileSync(candidate, ['--version'], {
          timeout: 5000,
          stdio: 'pipe',
          env: winEnv,
        });
        cachedScriptRunner = { cmd: candidate, args: [SCRIPT_PATH, task] };
        return cachedScriptRunner;
      } catch {
        /* next */
      }
    }
    return null;
  }

  for (const candidate of PYTHON_CANDIDATES_UNIX) {
    if (!candidate) continue;
    try {
      if (candidate !== 'python3' && !fs.existsSync(candidate)) continue;
      execFileSync(candidate, ['--version'], { timeout: 3000, stdio: 'pipe' });
      cachedScriptRunner = { cmd: candidate, args: [SCRIPT_PATH, task] };
      return cachedScriptRunner;
    } catch {
      /* next */
    }
  }

  return null;
}

const MISSING_HELPER_MSG =
  'Computer Use could not start. Either install Python 3 for Windows (from python.org — enable "Add python.exe to PATH") and restart Jarvis, or rebuild the app on Windows with `npm run build:python` so scripts/dist/computer_use.exe is bundled.';

function run(
  task: string,
  proxy: AiProxy,
  pythonPathOverride: string | null,
  skipBundledBinary = false,
  gateId = '',
): Promise<{ result?: string; turns?: number; error?: string; stopped?: boolean }> {
  return new Promise((resolve) => {
    let cmd: string;
    let args: string[];
    let usingBundledBinary = false;

    const realBinaryPath = skipBundledBinary ? null : resolveRealBinaryPath();

    if (pythonPathOverride) {
      if (!fs.existsSync(SCRIPT_PATH)) {
        resolve({
          error: `${MISSING_HELPER_MSG} (Missing script: ${SCRIPT_PATH})`,
        });
        return;
      }
      cmd = pythonPathOverride;
      args = [SCRIPT_PATH, task];
      console.log('[computer-use] Using Python path from settings:', cmd);
    } else if (realBinaryPath) {
      // Self-contained binary — no Python needed on the user's machine
      cmd = realBinaryPath;
      args = [task];
      usingBundledBinary = true;
      console.log('[computer-use] Using bundled binary:', realBinaryPath);
    } else {
      if (!fs.existsSync(SCRIPT_PATH)) {
        resolve({
          error: `${MISSING_HELPER_MSG} (Missing script: ${SCRIPT_PATH})`,
        });
        return;
      }
      const resolved = resolveScriptRunner(task);
      if (!resolved) {
        const winNote = IS_WINDOWS
          ? ` On Windows, computer_use.exe was not found at ${BINARY_PATH} — the Windows build requires running 'npm run build:python' on a Windows machine before packaging.`
          : '';
        resolve({
          error: `${MISSING_HELPER_MSG}${winNote}`,
        });
        return;
      }
      cmd = resolved.cmd;
      args = resolved.args;
      console.log('[computer-use] Falling back to Python:', cmd);
    }

    // Passed through the environment rather than argv: process arguments are
    // readable by every user on the machine via `ps`, and this is a credential.
    const childEnv = {
      ...(process.platform === 'win32' ? processEnvForWinChild() : process.env),
      OPENAI_BASE_URL: proxy.baseURL,
      OPENAI_API_KEY: proxy.apiKey,
      JARVIS_LOCAL_OWNER_MODE: process.env.JARVIS_LOCAL_OWNER_MODE || '',
      JARVIS_COMPUTER_USE_MODEL:
        process.env.JARVIS_COMPUTER_USE_MODEL ||
        (process.env.JARVIS_LOCAL_OWNER_MODE === 'true' ? MODELS.vision.id : ''),
    };

    const proc = spawn(cmd, args, {
      cwd: SCRIPTS_DIR,
      windowsHide: process.platform === 'win32',
      env: childEnv,
    });
    if (gateId) attachProcess(gateId, proc);
    let stdout = '';
    let stderr = '';

    proc.stdout.on('data', (d) => { stdout += d.toString(); });
    proc.stderr.on('data', (d) => {
      stderr += d.toString();
      process.stdout.write(d.toString());
    });

    proc.on('close', () => {
      if (gateId && wasStopped(gateId)) {
        resolve({ error: 'You stopped it before it finished.', stopped: true });
        return;
      }
      try {
        resolve(JSON.parse(stdout.trim()));
      } catch {
        resolve({ error: stderr || 'Failed to parse output', result: stdout });
      }
    });

    proc.on('error', (err) => {
      // The helper is compiled for whichever architecture did the packaging, so an
      // Intel machine running a build made on Apple Silicon gets "Bad CPU type in
      // executable" here rather than an error at build time. The .py script ships
      // beside the binary, so fall back to it instead of failing the task.
      if (usingBundledBinary) {
        console.warn(
          `[computer-use] Bundled binary would not start (${err.message}). Retrying with Python.`
        );
        run(task, proxy, pythonPathOverride, true, gateId).then(resolve);
        return;
      }
      resolve({ error: err.message });
    });
  });
}

/**
 * POST {task, pythonPathOverride?, gateId?}
 *   Asks the user first (the Authorize / Deny prompt on the home screen) and
 *   only then takes the mouse and keyboard. An agent task passes the gateId it
 *   was approved under, so its steps do not ask again.
 * DELETE
 *   Denies a waiting request, or stops the one running (the Stop button, or
 *   "stop" by voice).
 */
export async function DELETE() {
  return NextResponse.json({ result: cancel() });
}

export async function POST(req: NextRequest) {
  // Takes the mouse and keyboard and can spawn a caller-named executable: this machine only.
  const refused = (await import('@/app/lib/server/localOnly')).refuseNonLocal(req, true);
  if (refused) return refused;
  try {
    const body = await req.json();
    const { task, pythonPathOverride, gateId } = body as {
      task?: string;
      pythonPathOverride?: string | null;
      gateId?: string;
    };
    if (!task) return NextResponse.json({ error: 'Missing task' }, { status: 400 });

    const bridge = requireAiProxy();
    if (!bridge.ok) {
      return NextResponse.json({ error: bridge.error }, { status: bridge.status });
    }

    let pyOverride: string | null = null;
    if (typeof pythonPathOverride === 'string' && pythonPathOverride.trim()) {
      const p = pythonPathOverride.trim();
      if (!fs.existsSync(p)) {
        return NextResponse.json(
          { error: `Computer Use: Python executable not found at "${p}"` },
          { status: 400 }
        );
      }
      pyOverride = p;
    }

    // Part of an agent task the user already authorized: run under that session.
    // The task holds the screen for this step only, and waits a little for it if something else has it.
    if (typeof gateId === 'string' && gateId && isAuthorized(gateId)) {
      if (!(await acquireScreen(gateId, { signal: req.signal }))) {
        return NextResponse.json({ error: 'Something else is still using the screen.', busy: true }, { status: 409 });
      }
      try {
        return NextResponse.json(await run(task, bridge.proxy, pyOverride, false, gateId));
      } finally {
        releaseScreen(gateId);
      }
    }

    // Otherwise the user has to say yes on screen first. One screen, one mouse:
    // if something else is still waiting or running after a short wait, this is refused.
    const shown = task.replace(/^\[Platform:[^\]]*\]\s*/, '').replace(/\s*These were already tried[\s\S]*$/, '');
    const gate = await requestApproval(shown, { kind: 'computer', signal: req.signal });
    if (gate.outcome !== 'approved') {
      const message = {
        declined: 'The user declined computer control on screen.',
        timeout: 'Nobody approved computer control on screen in time, so nothing was done.',
        aborted: 'The request was withdrawn before anyone answered.',
        busy: 'Jarvis is already using the computer for something else.',
      }[gate.outcome];
      return NextResponse.json(
        { error: message, declined: gate.outcome === 'declined' || gate.outcome === 'timeout', busy: gate.outcome === 'busy' },
        { status: gate.outcome === 'busy' ? 409 : 200 },
      );
    }
    try {
      return NextResponse.json(await run(task, bridge.proxy, pyOverride, false, gate.id));
    } finally {
      finishRun(gate.id);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
