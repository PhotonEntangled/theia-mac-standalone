import { execFile, spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * Jarvis's 3D modeling tools: where they live and how they get onto a computer.
 *
 * The tools are a small Python toolkit (the `cad` folder that ships with
 * Jarvis) on top of a CAD kernel. The kernel is a few hundred megabytes, so it
 * is not shipped inside Jarvis: the first time someone asks for a model it is
 * downloaded into Jarvis's own data folder, into a Python that belongs to
 * Jarvis alone. Nothing is installed into, or read from, the user's own Python.
 *
 * Setup ends by building a small test model. Only when that passes are the
 * tools marked ready, so "ready" means "has actually produced a model here".
 */

const isWin = process.platform === 'win32';
const dataDir = () => process.env.JARVIS_DATA_DIR || process.cwd();

export function cadHome(): string {
  const dir = path.join(dataDir(), 'jarvis-cad');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** The toolkit that ships with Jarvis: cad.py, the jarvis_cad package and its guide. */
export function toolkitDir(): string | null {
  const scripts = process.env.JARVIS_SCRIPTS_DIR?.trim();
  const candidates = [
    process.env.JARVIS_CAD_DIR?.trim(),
    scripts ? path.join(path.dirname(scripts), 'cad') : undefined,
    path.join(process.cwd(), 'cad'),
  ];
  for (const dir of candidates) {
    if (dir && fs.existsSync(path.join(dir, 'cad.py'))) return dir;
  }
  return null;
}

const venvDir = () => path.join(cadHome(), 'venv');
const venvPython = () => (isWin ? path.join(venvDir(), 'Scripts', 'python.exe') : path.join(venvDir(), 'bin', 'python'));
const readyFile = () => path.join(cadHome(), 'ready.json');
const logFile = () => path.join(cadHome(), 'setup.log');

function requirementsStamp(toolkit: string): string {
  try {
    return fs.readFileSync(path.join(toolkit, 'requirements.txt'), 'utf8').replace(/\s+/g, ' ').trim();
  } catch {
    return '';
  }
}

export interface CadSetup {
  running: boolean;
  /** What it is doing now, in a few words a person can be told. */
  step: string;
  startedAt?: number;
  /** Why the last attempt failed. Kept on disk, so it is still known after Jarvis restarts. */
  error?: string;
  failedAt?: number;
}

export interface CadEnv {
  ready: boolean;
  python?: string;
  toolkit?: string;
  /** Why it is not ready: never set up, set up for an older Jarvis, or the toolkit is missing from this copy. */
  reason?: 'not_installed' | 'outdated' | 'no_toolkit';
  versions?: string;
  setup: CadSetup;
}

interface State { setup: CadSetup; job: Promise<void> | null }
const KEY = Symbol.for('jarvis.cad.env');
function state(): State {
  const g = globalThis as unknown as Record<symbol, State | undefined>;
  return (g[KEY] ??= { setup: { running: false, step: '' }, job: null });
}

const failureFile = () => path.join(cadHome(), 'last-failure.json');

/** The setup state, including a failure from before this run of Jarvis. */
function setupState(): CadSetup {
  const live = { ...state().setup };
  if (live.running || live.error || live.step === 'Ready') return live;
  try {
    const saved = JSON.parse(fs.readFileSync(failureFile(), 'utf8')) as { error?: string; at?: number };
    if (saved.error) return { running: false, step: 'Failed', error: saved.error, failedAt: saved.at };
  } catch { /* no failure on record */ }
  return live;
}

export function cadEnv(): CadEnv {
  const setup = setupState();
  const toolkit = toolkitDir();
  if (!toolkit) return { ready: false, reason: 'no_toolkit', setup };
  const pinned = process.env.JARVIS_CAD_PYTHON?.trim();
  if (pinned && fs.existsSync(pinned)) return { ready: true, python: pinned, toolkit, setup };
  const python = venvPython();
  if (!fs.existsSync(python)) return { ready: false, reason: 'not_installed', toolkit, setup };
  try {
    const ready = JSON.parse(fs.readFileSync(readyFile(), 'utf8')) as { requirements?: string; versions?: string };
    if (ready.requirements !== requirementsStamp(toolkit)) return { ready: false, reason: 'outdated', toolkit, setup };
    return { ready: true, python, toolkit, versions: ready.versions, setup };
  } catch {
    return { ready: false, reason: 'not_installed', toolkit, setup };
  }
}

function log(line: string): void {
  try {
    fs.appendFileSync(logFile(), `${new Date().toISOString()} ${line.replace(/\s+$/, '')}\n`);
  } catch { /* the log must never break setup */ }
}

/** A GUI app starts with a bare PATH; these are where uv and Python usually are. */
function searchPath(): string {
  const home = os.homedir();
  const extra = isWin
    ? [path.join(home, '.local', 'bin'), path.join(home, '.cargo', 'bin'), path.join(home, 'AppData', 'Local', 'Programs', 'Python', 'Python312'), path.join(home, 'AppData', 'Local', 'Programs', 'Python', 'Python311')]
    : [path.join(home, '.local', 'bin'), path.join(home, '.cargo', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];
  return [process.env.PATH || process.env.Path || '', ...extra].filter(Boolean).join(path.delimiter);
}

function run(bin: string, args: string[], timeoutMs: number, cwd?: string): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    let out = '';
    let proc;
    try {
      proc = spawn(bin, args, {
        cwd,
        env: { ...process.env, PATH: searchPath(), PYTHONNOUSERSITE: '1', PYTHONDONTWRITEBYTECODE: '1', UV_NO_PROGRESS: '1' },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      resolve({ code: 1, out: String(err) });
      return;
    }
    const timer = setTimeout(() => { proc.kill('SIGKILL'); out += '\n(timed out)'; }, timeoutMs);
    const take = (d: Buffer) => { out = `${out}${String(d)}`.slice(-12_000); };
    proc.stdout?.on('data', take);
    proc.stderr?.on('data', take);
    proc.on('error', (err) => { clearTimeout(timer); resolve({ code: 1, out: `${out}${err.message}` }); });
    proc.on('close', (code) => { clearTimeout(timer); resolve({ code, out: out.trim() }); });
  });
}

async function works(bin: string, args: string[]): Promise<string | null> {
  const r = await run(bin, args, 15_000);
  return r.code === 0 ? r.out : null;
}

const UV_ASSETS: Record<string, string> = {
  'darwin-arm64': 'uv-aarch64-apple-darwin.tar.gz',
  'darwin-x64': 'uv-x86_64-apple-darwin.tar.gz',
  'linux-x64': 'uv-x86_64-unknown-linux-gnu.tar.gz',
  'linux-arm64': 'uv-aarch64-unknown-linux-gnu.tar.gz',
  'win32-x64': 'uv-x86_64-pc-windows-msvc.zip',
  'win32-arm64': 'uv-aarch64-pc-windows-msvc.zip',
};

function findFile(dir: string, name: string, depth = 3): string | null {
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
  for (const e of entries) if (e.isFile() && e.name === name) return path.join(dir, e.name);
  if (depth <= 0) return null;
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const hit = findFile(path.join(dir, e.name), name, depth - 1);
    if (hit) return hit;
  }
  return null;
}

/**
 * uv is the installer: it fetches a Python of its own and the packages, with
 * nothing needed on the computer beforehand. Order: one named in
 * JARVIS_UV_PATH, one shipped beside the toolkit, one already on the computer,
 * and last a copy downloaded into Jarvis's data folder.
 */
async function findUv(say: (step: string) => void): Promise<string | null> {
  const name = isWin ? 'uv.exe' : 'uv';
  const toolkit = toolkitDir();
  const own = path.join(cadHome(), 'uv');
  const candidates = [
    process.env.JARVIS_UV_PATH?.trim(),
    toolkit ? path.join(path.dirname(toolkit), 'uv', name) : undefined,
    findFile(own, name) ?? undefined,
    name,
  ];
  for (const c of candidates) {
    if (!c) continue;
    if (await works(c, ['--version'])) return c;
  }
  const asset = UV_ASSETS[`${process.platform}-${process.arch}`];
  if (!asset) return null;
  say('Fetching the installer');
  try {
    const res = await fetch(`https://github.com/astral-sh/uv/releases/latest/download/${asset}`, { redirect: 'follow' });
    if (!res.ok) throw new Error(`the download answered ${res.status}`);
    fs.mkdirSync(own, { recursive: true });
    const archive = path.join(own, asset);
    fs.writeFileSync(archive, Buffer.from(await res.arrayBuffer()));
    // tar ships with macOS, Linux and Windows 10 and later, and on Windows it opens zip files too.
    const unpack = await run('tar', ['-xf', archive, '-C', own], 60_000);
    fs.rmSync(archive, { force: true });
    if (unpack.code !== 0) throw new Error(`it could not be unpacked: ${unpack.out.slice(-200)}`);
    const bin = findFile(own, name);
    if (!bin) throw new Error('the download did not contain the installer');
    if (!isWin) fs.chmodSync(bin, 0o755);
    if (await works(bin, ['--version'])) return bin;
    throw new Error('the downloaded installer does not run on this computer');
  } catch (err) {
    log(`uv download failed: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

/** A Python on this computer new enough for the CAD kernel, as a fallback when uv cannot be had. */
async function findSystemPython(): Promise<string | null> {
  for (const name of isWin ? ['python', 'py'] : ['python3.12', 'python3.13', 'python3.11', 'python3.10', 'python3']) {
    const out = await works(name, ['-c', 'import sys, venv; print("%d.%d" % sys.version_info[:2])']);
    const [major, minor] = (out ?? '').trim().split('.').map(Number);
    if (major === 3 && minor >= 10 && minor <= 13) return name;
  }
  return null;
}

async function install(): Promise<void> {
  const s = state().setup;
  const say = (step: string) => { s.step = step; log(step); };
  const toolkit = toolkitDir();
  if (!toolkit) throw new Error('The modeling toolkit is missing from this copy of Jarvis.');
  const requirements = path.join(toolkit, 'requirements.txt');
  const python = venvPython();
  const fail = (what: string, r: { out: string }) => {
    log(`${what} failed:\n${r.out}`);
    // The lines that say what went wrong, not whatever happened to be printed last.
    const lines = r.out.split('\n').map((l) => l.trim()).filter(Boolean);
    const telling = lines.filter((l) => /^(✗|DOCTOR FAILED|MODEL ERROR|error:|ERROR|\w*Error\b)/.test(l));
    const why = (telling.length ? telling : lines.slice(-2)).slice(0, 4).join(' ').slice(0, 400);
    return new Error(`${what} did not work${why ? `: ${why}` : '.'}`);
  };

  say('Looking for an installer');
  const uv = await findUv(say);
  if (uv) {
    say('Setting up a Python for modeling');
    fs.rmSync(venvDir(), { recursive: true, force: true });
    const made = await run(uv, ['venv', '--python', '3.12', venvDir()], 10 * 60_000);
    if (made.code !== 0) throw fail('Setting up Python', made);
    say('Downloading the modeling tools (a few hundred megabytes, once)');
    const got = await run(uv, ['pip', 'install', '--python', python, '-r', requirements], 30 * 60_000);
    if (got.code !== 0) throw fail('Downloading the modeling tools', got);
  } else {
    const system = await findSystemPython();
    if (!system) {
      throw new Error('The modeling tools need a download that could not be made from this computer (github.com and pypi.org were not reachable), and there is no Python 3.10 to 3.13 here to use instead.');
    }
    say('Setting up a Python for modeling');
    fs.rmSync(venvDir(), { recursive: true, force: true });
    const made = await run(system, ['-m', 'venv', venvDir()], 5 * 60_000);
    if (made.code !== 0) throw fail('Setting up Python', made);
    say('Downloading the modeling tools (a few hundred megabytes, once)');
    const got = await run(python, ['-m', 'pip', 'install', '--disable-pip-version-check', '-r', requirements], 30 * 60_000);
    if (got.code !== 0) throw fail('Downloading the modeling tools', got);
  }

  say('Building a test model');
  const doctor = await run(python, [path.join(toolkit, 'cad.py'), 'doctor'], 10 * 60_000, cadHome());
  log(`doctor:\n${doctor.out}`);
  if (doctor.code !== 0 || !/DOCTOR OK/.test(doctor.out)) throw fail('The test model', doctor);
  const versions = doctor.out.split('\n').find((l) => l.startsWith('python ')) ?? '';
  fs.writeFileSync(readyFile(), JSON.stringify({ requirements: requirementsStamp(toolkit), versions, at: new Date().toISOString() }));
  say('Ready');
}

/** Starts the one-time download if it is not already running. Returns at once; cadEnv().setup says how it is going. */
export function setupCad(): CadSetup {
  const st = state();
  if (st.job) return { ...st.setup };
  if (cadEnv().ready) return { running: false, step: 'Ready' };
  st.setup = { running: true, step: 'Starting', startedAt: Date.now() };
  log('── setup started ──');
  fs.rmSync(failureFile(), { force: true });
  st.job = install()
    .then(() => { st.setup = { running: false, step: 'Ready' }; })
    .catch((err) => {
      const message = err instanceof Error ? err.message : String(err);
      log(`setup failed: ${message}`);
      st.setup = { running: false, step: 'Failed', error: message, failedAt: Date.now() };
      try { fs.writeFileSync(failureFile(), JSON.stringify({ error: message, at: Date.now() })); } catch { /* still in memory */ }
    })
    .finally(() => { st.job = null; });
  return { ...st.setup };
}

/**
 * Puts a `cad` command in a model's folder, so the modeler types `./cad build`
 * instead of two long paths. Rewritten at the start of every session, because
 * Jarvis may have been updated or moved since the last one.
 */
export function writeLauncher(folder: string, env: CadEnv): void {
  if (!env.python || !env.toolkit) return;
  const script = path.join(env.toolkit, 'cad.py');
  if (isWin) {
    fs.writeFileSync(path.join(folder, 'cad.cmd'), `@echo off\r\nset PYTHONNOUSERSITE=1\r\n"${env.python}" "${script}" %*\r\n`);
  } else {
    const q = (p: string) => `'${p.replace(/'/g, `'\\''`)}'`;
    const file = path.join(folder, 'cad');
    fs.writeFileSync(file, `#!/bin/sh\n# Written by Jarvis at the start of each modeling session. Do not edit.\nPYTHONNOUSERSITE=1 exec ${q(env.python)} ${q(script)} "$@"\n`);
    fs.chmodSync(file, 0o755);
  }
}

/** Runs one toolkit command and returns what it printed. For quick questions that need no modeling session. */
export function runCad(env: CadEnv, cwd: string, args: string[], timeoutMs = 120_000): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    if (!env.python || !env.toolkit) {
      resolve({ code: 1, out: 'The modeling tools are not set up.' });
      return;
    }
    execFile(env.python, [path.join(env.toolkit, 'cad.py'), ...args], {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
      env: { ...process.env, PYTHONNOUSERSITE: '1', PYTHONDONTWRITEBYTECODE: '1' },
    }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0;
      resolve({ code, out: `${stdout}${stderr ? `\n${stderr}` : ''}`.trim() });
    });
  });
}
