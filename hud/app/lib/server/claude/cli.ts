import { spawn, type ChildProcess } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { shouldCacheAsMissing } from './recovery';

/**
 * Finding and launching the Claude Code that is already on this computer.
 *
 * Jarvis does not sign anyone in to Claude and never sees a key or a token. It
 * looks for the `claude` program the user installed, and runs it the way a
 * terminal would. Whatever account that program is signed in to (set up by the
 * user, in Claude's own sign-in) is the account the work runs on.
 */

export interface ClaudeStatus {
  installed: boolean;
  /** Where the program was found. */
  path?: string;
  version?: string;
  /** null when this version of Claude Code cannot say. */
  signedIn: boolean | null;
  /** How it is signed in, as Claude Code reports it (e.g. "claude.ai", "api_key"). */
  authMethod?: string;
  checkedAt: number;
  /** The lookup itself failed or timed out, so "not installed" is a guess. */
  uncertain?: boolean;
}

const isWin = process.platform === 'win32';
const STATUS_TTL_MS = 60_000;
const KEY = Symbol.for('jarvis.claude.cli');

interface Cache { status: ClaudeStatus | null; checking: Promise<ClaudeStatus> | null }
function cache(): Cache {
  const g = globalThis as unknown as Record<symbol, Cache | undefined>;
  return (g[KEY] ??= { status: null, checking: null });
}

function isFile(p: string): boolean {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

/** Newest first, so the Node version the user is actually on wins. */
function nvmBins(home: string): string[] {
  const root = path.join(home, '.nvm', 'versions', 'node');
  try {
    return fs.readdirSync(root)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .map((v) => path.join(root, v, 'bin'));
  } catch { return []; }
}

/** Folders a desktop app's PATH usually lacks, where command-line tools live. */
function extraDirs(): string[] {
  const home = os.homedir();
  if (isWin) {
    return [
      path.join(home, '.local', 'bin'),
      process.env.APPDATA ? path.join(process.env.APPDATA, 'npm') : '',
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'claude') : '',
      path.join(home, '.bun', 'bin'),
      path.join(home, '.volta', 'bin'),
    ].filter(Boolean);
  }
  return [
    path.join(home, '.local', 'bin'),
    path.join(home, '.claude', 'local'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    path.join(home, '.npm-global', 'bin'),
    path.join(home, '.bun', 'bin'),
    path.join(home, '.volta', 'bin'),
    ...nvmBins(home),
  ];
}

const NAMES = isWin ? ['claude.exe', 'claude.cmd', 'claude.bat'] : ['claude'];

function searchDirs(dirs: string[]): string | null {
  for (const dir of dirs) {
    for (const name of NAMES) {
      const full = path.join(dir, name);
      if (isFile(full)) return full;
    }
  }
  return null;
}

/** Jarvis's own secrets have no business inside a coding session's environment. */
const PRIVATE_ENV = /^(OPENAI_|ELEVENLABS_|COMPOSIO_|RESEND_|STRIPE_|SUPABASE_|JARVIS_.*(KEY|TOKEN|SECRET))/i;
/** Set when Jarvis itself was started from inside Claude Code; they make a child claude refuse to run. */
const NESTING_ENV = ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_EXECPATH', 'CLAUDE_CODE_SSE_PORT'];

export function claudeEnv(bin: string): NodeJS.ProcessEnv {
  const env: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || PRIVATE_ENV.test(k) || NESTING_ENV.includes(k)) continue;
    env[k] = v;
  }
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
  // The program's own folder first: an npm install of claude needs the node beside it.
  env[pathKey] = [path.dirname(bin), env[pathKey], ...extraDirs()].filter(Boolean).join(path.delimiter);
  return env as NodeJS.ProcessEnv;
}

export const quoteForCmd = (arg: string) => (/^[A-Za-z0-9_\-.,:=/\\]+$/.test(arg) ? arg : `"${arg.replace(/"/g, '""')}"`);

/** Starts claude. A .cmd shim (npm on Windows) can only be started through the shell. */
export function launchClaude(bin: string, args: string[], cwd: string): ChildProcess {
  const viaShell = isWin && /\.(cmd|bat)$/i.test(bin);
  return spawn(viaShell ? quoteForCmd(bin) : bin, viaShell ? args.map(quoteForCmd) : args, {
    cwd,
    env: claudeEnv(bin),
    shell: viaShell,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

interface Ran { code: number; stdout: string; stderr: string; timedOut?: boolean; failed?: boolean }

function runQuick(file: string, args: string[], timeoutMs: number, viaClaude = true): Promise<Ran> {
  return new Promise((resolve) => {
    let proc: ChildProcess;
    try {
      proc = viaClaude
        ? launchClaude(file, args, os.homedir())
        : spawn(file, args, { cwd: os.homedir(), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ code: 1, stdout: '', stderr: String(err), failed: true });
      return;
    }
    let stdout = '';
    let stderr = '';
    proc.stdout?.on('data', (d) => { stdout += String(d); });
    proc.stderr?.on('data', (d) => { stderr += String(d); });
    proc.stdin?.end();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; proc.kill(); }, timeoutMs);
    proc.on('error', (err) => { clearTimeout(timer); resolve({ code: 1, stdout, stderr: stderr || err.message, failed: true }); });
    proc.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? 1, stdout: stdout.trim(), stderr: stderr.trim(), timedOut }); });
  });
}

/** The last resort: ask the user's own login shell, which knows about their PATH tweaks. */
async function askLoginShell(): Promise<{ path: string | null; uncertain?: boolean }> {
  if (isWin) return { path: null };
  const shell = [process.env.SHELL, '/bin/zsh', '/bin/bash'].find((s) => s && isFile(s));
  if (!shell) return { path: null };
  const r = await runQuick(shell, ['-lc', 'command -v claude'], 6_000, false);
  const line = r.stdout.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('/')).pop();
  if (line && isFile(line)) return { path: line };
  return { path: null, uncertain: !!(r.timedOut || r.failed) };
}

async function locateClaude(): Promise<{ path: string | null; uncertain?: boolean }> {
  const pinned = process.env.JARVIS_CLAUDE_PATH?.trim();
  if (pinned && isFile(pinned)) return { path: pinned };
  const onPath = (process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean);
  const found = searchDirs([...onPath, ...extraDirs()]);
  return found ? { path: found } : askLoginShell();
}

export async function findClaude(): Promise<string | null> {
  return (await locateClaude()).path;
}

async function check(): Promise<ClaudeStatus> {
  const located = await locateClaude();
  const bin = located.path;
  if (!bin) return { installed: false, signedIn: null, checkedAt: Date.now(), ...(located.uncertain ? { uncertain: true } : {}) };
  const [version, auth] = await Promise.all([
    runQuick(bin, ['--version'], 10_000),
    runQuick(bin, ['auth', 'status'], 10_000),
  ]);
  let signedIn: boolean | null = null;
  let authMethod: string | undefined;
  try {
    const start = auth.stdout.indexOf('{');
    const parsed = JSON.parse(auth.stdout.slice(start)) as { loggedIn?: unknown; authMethod?: unknown };
    if (typeof parsed.loggedIn === 'boolean') signedIn = parsed.loggedIn;
    if (typeof parsed.authMethod === 'string' && parsed.authMethod !== 'none') authMethod = parsed.authMethod;
  } catch { /* an older Claude Code without `auth status`: the first run will tell */ }
  return {
    installed: true,
    path: bin,
    version: version.stdout.match(/\d+\.\d+\.\d+/)?.[0],
    signedIn,
    authMethod,
    checkedAt: Date.now(),
  };
}

/** Whether Claude Code is on this computer and signed in. Cached for a minute. */
export async function claudeStatus(fresh = false): Promise<ClaudeStatus> {
  const c = cache();
  if (!fresh && c.status && Date.now() - c.status.checkedAt < STATUS_TTL_MS) return c.status;
  c.checking ??= check().then((s) => { c.status = s.installed || shouldCacheAsMissing(s) ? s : null; return s; }).finally(() => { c.checking = null; });
  return c.checking;
}

export const NOT_INSTALLED =
  'Claude Code is not installed on this computer. Install it from claude.com/claude-code and sign in once by running "claude" in a terminal; Jarvis picks it up from there, with nothing to paste in.';
export const NOT_SIGNED_IN =
  'Claude Code is on this computer but not signed in. Open a terminal, run "claude" and sign in once; Jarvis uses that sign-in from then on.';
