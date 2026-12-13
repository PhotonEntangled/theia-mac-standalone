import { NextRequest, NextResponse } from 'next/server';
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import {
  POWERSHELL_ARGS,
  POWERSHELL_PRELUDE,
  resolvePowerShell,
  rewriteAndChains,
} from '@/app/lib/server/windowsShell';
import { refuseNonLocal } from '@/app/lib/server/localOnly';
import { keepHeadAndTail, OWN_GROUP, stopTree } from '@/app/lib/server/shellRun';

const TIMEOUT_MS = 30_000;
/** The Agent Engine may ask for longer (installs, builds, large searches). */
const MAX_TIMEOUT_MS = 300_000;
/**
 * Enough for a full Get-StartApps listing without flooding the voice model.
 * Longer output keeps its start and its end (16,000 characters in all, as
 * before): the end holds the working-folder marker and usually the error.
 */
const OUTPUT_HEAD = 12_000;
const OUTPUT_TAIL = 4_000;

/** Strip quotes and stray whitespace — broken ComSpec values break fs.existsSync on Windows. */
function normalizeWindowsCmdPath(raw: string): string {
  return raw.trim().replace(/^["']+|["']+$/g, '');
}

/**
 * Resolve cmd.exe: ComSpec can be missing, point at non-existent paths, or contain
 * unexpanded %VAR% placeholders in some launcher environments — all of which caused
 * resolveShell to fall through to /bin/bash (ENOENT on stock Windows).
 */
function resolveWindowsCmd(command: string): { shell: string; args: string[] } | null {
  const candidates: string[] = [];
  const com = process.env.ComSpec && normalizeWindowsCmdPath(process.env.ComSpec);
  if (com && !/%[^%]+%/.test(com)) {
    candidates.push(com);
  }
  const root = process.env.SystemRoot || process.env.windir || '';
  const normalizedRoot = root && !/%[^%]+%/.test(root) ? root : '';
  if (normalizedRoot) {
    candidates.push(
      path.join(normalizedRoot, 'System32', 'cmd.exe'),
      path.join(normalizedRoot, 'Sysnative', 'cmd.exe')
    );
  }
  candidates.push('C:\\Windows\\System32\\cmd.exe', 'C:\\Windows\\Sysnative\\cmd.exe');

  for (const shell of candidates) {
    if (shell && fs.existsSync(shell)) {
      return { shell, args: ['/d', '/s', '/c', command] };
    }
  }
  return null;
}

/**
 * Pick a real shell binary. On Windows use PowerShell, which is what Jarvis is told
 * to write. On macOS/Linux, only spawn shells that exist under /bin. If nothing POSIX
 * is available but cmd.exe exists (odd runtimes), fall back to cmd so we never spawn
 * /bin/bash on a plain Windows system.
 *
 * Optional `shellPathOverride` from Settings → System: full path to cmd.exe, PowerShell,
 * or zsh/bash (macOS/Linux).
 */
function resolveShell(
  command: string,
  shellPathOverride?: string | null
): { shell: string; args: string[]; isWin: boolean } {
  const trimmed =
    typeof shellPathOverride === 'string' ? shellPathOverride.trim() : '';
  if (trimmed && fs.existsSync(trimmed)) {
    const base = path.basename(trimmed).toLowerCase();
    const isWindows = process.platform === 'win32' || process.env.OS === 'Windows_NT';
    if (isWindows) {
      if (base === 'pwsh.exe' || base.includes('powershell')) {
        const script = base === 'pwsh.exe' ? command : rewriteAndChains(command);
        return { shell: trimmed, args: [...POWERSHELL_ARGS, POWERSHELL_PRELUDE + script], isWin: true };
      }
      return { shell: trimmed, args: ['/d', '/s', '/c', command], isWin: true };
    }
    if (base === 'sh' || base === 'dash') {
      return { shell: trimmed, args: ['-c', command], isWin: false };
    }
    return { shell: trimmed, args: ['-lc', command], isWin: false };
  }

  const platform = process.platform;
  const isWindows = platform === 'win32' || process.env.OS === 'Windows_NT';

  if (isWindows) {
    const ps = resolvePowerShell();
    const script = ps.legacy ? rewriteAndChains(command) : command;
    return { shell: ps.path, args: [...POWERSHELL_ARGS, POWERSHELL_PRELUDE + script], isWin: true };
  }

  const candidates: Array<{ shell: string; args: string[] }> = [];
  if (platform === 'darwin' && fs.existsSync('/bin/zsh')) {
    candidates.push({ shell: '/bin/zsh', args: ['-lc', command] });
  }
  if (fs.existsSync('/bin/bash')) {
    candidates.push({ shell: '/bin/bash', args: ['-lc', command] });
  }
  if (fs.existsSync('/bin/sh')) {
    candidates.push({ shell: '/bin/sh', args: ['-c', command] });
  }
  if (candidates.length > 0) {
    return { ...candidates[0], isWin: false };
  }

  const w = resolveWindowsCmd(command);
  if (w) {
    console.warn(`[shell] No POSIX shell in /bin; using cmd.exe (platform=${platform})`);
    return { ...w, isWin: true };
  }

  if (platform === 'darwin') {
    return { shell: '/bin/zsh', args: ['-lc', command], isWin: false };
  }
  return { shell: '/bin/bash', args: ['-lc', command], isWin: false };
}

function runCommand(
  command: string,
  shellPathOverride?: string | null,
  timeoutMs: number = TIMEOUT_MS,
  signal?: AbortSignal
): Promise<{
  stdout: string;
  stderr: string;
  exitCode: number;
  platform: string;
  shell?: string;
}> {
  return new Promise((done) => {
    const platform = process.platform;
    const overrideTrim =
      typeof shellPathOverride === 'string' ? shellPathOverride.trim() : '';
    if (overrideTrim && !fs.existsSync(overrideTrim)) {
      done({
        stdout: '',
        stderr: `Shell path override not found: ${overrideTrim}`,
        exitCode: 127,
        platform,
      });
      return;
    }

    const { shell, args, isWin } = resolveShell(command, shellPathOverride);
    const resolve = (r: { stdout: string; stderr: string; exitCode: number; platform: string }) =>
      done({ ...r, shell: path.basename(shell) });

    console.log(`[shell] platform=${platform} shell=${shell}`);

    const winPathFragments = [
      process.env.Path || process.env.PATH,
      'C:\\Windows\\System32',
      'C:\\Windows',
      'C:\\Windows\\System32\\Wbem',
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0',
    ];

    const env = isWin
      ? {
          ...process.env,
          // Windows reads Path or PATH depending on tooling — set both.
          Path: winPathFragments.filter(Boolean).join(';'),
          PATH: winPathFragments.filter(Boolean).join(';'),
        }
      : {
          ...process.env,
          PATH: [
            process.env.PATH,
            '/opt/homebrew/bin',
            '/opt/homebrew/sbin',
            '/opt/anaconda3/bin',
            '/usr/local/bin',
          ]
            .filter(Boolean)
            .join(':'),
        };

    if (signal?.aborted) {
      resolve({ stdout: '', stderr: 'Command cancelled before it started', exitCode: 130, platform });
      return;
    }

    const proc = spawn(shell, args, {
      env,
      ...OWN_GROUP,
      ...(isWin && {
        windowsHide: true,
        cwd:
          process.env.USERPROFILE ||
          (process.env.SystemDrive ? `${process.env.SystemDrive}\\` : 'C:\\'),
      }),
    });

    // Output is held as its start and its end only, so a command that prints
    // without limit cannot grow this process.
    const stdout = keepHeadAndTail(OUTPUT_HEAD, OUTPUT_TAIL);
    const stderr = keepHeadAndTail(OUTPUT_HEAD, OUTPUT_TAIL);
    proc.stdout.setEncoding('utf8');
    proc.stderr.setEncoding('utf8');
    proc.stdout.on('data', (d: string) => stdout.add(d));
    proc.stderr.on('data', (d: string) => stderr.add(d));

    const onAbort = () => {
      clearTimeout(timer);
      stopTree(proc);
      resolve({
        stdout: stdout.text().trim(),
        stderr: 'Command cancelled',
        exitCode: 130,
        platform,
      });
    };
    const settle = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };

    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      stopTree(proc);
      resolve({
        stdout: stdout.text().trim(),
        stderr: `Command timed out after ${timeoutMs / 1000}s`,
        exitCode: 124,
        platform,
      });
    }, timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });

    proc.on('close', (code) => {
      settle();
      resolve({
        stdout: stdout.text().trim(),
        stderr: stderr.text().trim(),
        exitCode: code ?? 0,
        platform,
      });
    });

    proc.on('error', (err) => {
      settle();
      resolve({ stdout: '', stderr: err.message, exitCode: 1, platform });
    });
  });
}

export async function POST(req: NextRequest) {
  // Runs any command as the user: the desktop app on this machine only.
  const refused = refuseNonLocal(req, true);
  if (refused) return refused;
  try {
    const body = await req.json();
    const { command, shellPathOverride, timeoutMs } = body as {
      command?: string;
      shellPathOverride?: string | null;
      timeoutMs?: number;
    };
    if (!command || typeof command !== 'string') {
      return NextResponse.json({ error: 'Missing or invalid command' }, { status: 400 });
    }

    console.log(`[shell] Running: ${command}`);
    const limit =
      typeof timeoutMs === 'number' && Number.isFinite(timeoutMs)
        ? Math.min(Math.max(Math.round(timeoutMs), 1_000), MAX_TIMEOUT_MS)
        : TIMEOUT_MS;
    const result = await runCommand(command, shellPathOverride, limit, req.signal);
    console.log(`[shell] Exit ${result.exitCode} | stdout: ${result.stdout.slice(0, 200)}`);

    return NextResponse.json({ ...result, command });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
