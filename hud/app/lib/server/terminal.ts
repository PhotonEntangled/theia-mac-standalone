import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * Opens a real terminal window on this computer, one the user can see and type
 * in, optionally in a folder and optionally with a command already running.
 *
 * This is for things a person has to be part of: signing in to a command-line
 * tool, watching a dev server, an interactive program. A command whose output
 * Jarvis only needs to read goes through the shell route instead.
 */

export interface TerminalRequest {
  folder?: string;
  command?: string;
}

export interface TerminalResult {
  ok: boolean;
  app?: string;
  folder: string;
  error?: string;
}

const MAX_COMMAND = 2_000;

function start(file: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const proc = spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: false });
      let settled = false;
      const done = (err: string | null) => { if (!settled) { settled = true; resolve(err); } };
      proc.on('error', (err) => done(err.message));
      // A launcher that fails does so at once; one still alive after a moment has opened its window.
      proc.on('exit', (code) => done(code ? `exited with code ${code}` : null));
      setTimeout(() => { proc.unref(); done(null); }, 1_200);
    } catch (err) {
      resolve(err instanceof Error ? err.message : String(err));
    }
  });
}

function tempScript(ext: string, body: string): string {
  const file = path.join(os.tmpdir(), `jarvis-terminal-${Date.now().toString(36)}${ext}`);
  fs.writeFileSync(file, body, { mode: 0o755 });
  // Long enough for the terminal to have read it.
  setTimeout(() => fs.promises.unlink(file).catch(() => {}), 60_000).unref();
  return file;
}

const sh = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export async function openTerminal(req: TerminalRequest): Promise<TerminalResult> {
  const folder = path.resolve(req.folder?.trim() || os.homedir());
  let isDir = false;
  try { isDir = fs.statSync(folder).isDirectory(); } catch { /* reported below */ }
  if (!isDir) return { ok: false, folder, error: `The folder ${folder} does not exist.` };
  const command = (req.command ?? '').trim();
  if (command.length > MAX_COMMAND) return { ok: false, folder, error: 'That command is too long to hand to a terminal.' };

  if (process.platform === 'darwin') {
    if (!command) {
      const err = await start('/usr/bin/open', ['-a', 'Terminal', folder]);
      return err ? { ok: false, folder, error: err } : { ok: true, app: 'Terminal', folder };
    }
    // A .command file opens in Terminal without Jarvis needing permission to control Terminal.
    // The user's own login shell runs it, so their PATH applies, and the window stays open after.
    const inner = `cd -- ${sh(folder)}; ${command}; exec "\${SHELL:-/bin/zsh}" -li`;
    const script = tempScript('.command', `#!/bin/sh\nclear\nexec "\${SHELL:-/bin/zsh}" -lic ${sh(inner)}\n`);
    const err = await start('/usr/bin/open', [script]);
    return err ? { ok: false, folder, error: err } : { ok: true, app: 'Terminal', folder };
  }

  if (process.platform === 'win32') {
    const comspec = process.env.ComSpec || 'cmd.exe';
    const args = ['/c', 'start', '', '/D', folder, 'powershell.exe', '-NoExit'];
    if (command) {
      const script = tempScript('.ps1', `${command}\r\n`);
      args.push('-ExecutionPolicy', 'Bypass', '-File', script);
    }
    const err = await start(comspec, args);
    return err ? { ok: false, folder, error: err } : { ok: true, app: 'PowerShell', folder };
  }

  const inner = `cd -- ${sh(folder)}; ${command ? `${command}; ` : ''}exec "\${SHELL:-/bin/bash}" -l`;
  const tries: Array<[string, string[]]> = [
    ['x-terminal-emulator', ['-e', 'sh', '-c', inner]],
    ['gnome-terminal', ['--', 'sh', '-c', inner]],
    ['konsole', ['-e', 'sh', '-c', inner]],
    ['xfce4-terminal', ['-x', 'sh', '-c', inner]],
    ['xterm', ['-e', 'sh', '-c', inner]],
  ];
  let last = 'No terminal program was found.';
  for (const [file, args] of tries) {
    const err = await start(file, args);
    if (!err) return { ok: true, app: file, folder };
    last = err;
  }
  return { ok: false, folder, error: last };
}
