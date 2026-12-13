// A51 (A3 S4, S12): the pieces of the shell route that hold output and stop a
// command. No Next or Electron imports, so the tests can load this file.
import { spawn, type ChildProcess } from 'child_process';

/**
 * Holds the start and the end of a stream and drops the middle, so a command
 * that prints without limit cannot grow the server's memory. The end is kept
 * because the working-folder marker (and usually the error) is printed last.
 */
export interface OutputKeeper {
  add(chunk: string): void;
  /** Characters received in total, kept or not. */
  readonly total: number;
  text(): string;
}

export function keepHeadAndTail(headMax: number, tailMax: number): OutputKeeper {
  let head = '';
  let tail = '';
  let total = 0;
  return {
    add(chunk: string) {
      if (!chunk) return;
      total += chunk.length;
      const room = headMax - head.length;
      if (room > 0) {
        head += chunk.slice(0, room);
        chunk = chunk.slice(room);
      }
      if (!chunk) return;
      tail += chunk;
      // Trim in steps, not on every chunk, so a long stream is not re-copied each time.
      if (tail.length > tailMax * 2) tail = tail.slice(-tailMax);
    },
    get total() {
      return total;
    },
    text() {
      const end = tail.length > tailMax ? tail.slice(-tailMax) : tail;
      const cut = total - head.length - end.length;
      if (cut <= 0) return head + end;
      return `${head}\n… [${cut} characters cut from the middle] …\n${end}`;
    },
  };
}

/** Spawn options that put the command in its own process group, so its children can be stopped with it. */
export const OWN_GROUP = process.platform === 'win32' ? {} : { detached: true };

/**
 * Stops the command and everything it started. On macOS and Linux the command
 * must have been spawned with OWN_GROUP; the group gets SIGTERM, then SIGKILL
 * after `graceMs` if the shell has not exited. On Windows `taskkill /T` takes the tree.
 */
export function stopTree(proc: ChildProcess, graceMs = 2_000): void {
  const pid = proc.pid;
  if (!pid) return;
  if (process.platform === 'win32') {
    try {
      const k = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      k.on('error', () => {
        try { proc.kill(); } catch { /* already gone */ }
      });
    } catch {
      try { proc.kill(); } catch { /* already gone */ }
    }
    return;
  }
  const signalGroup = (sig: NodeJS.Signals) => {
    try {
      process.kill(-pid, sig);
    } catch {
      // Not a group leader (or the group is gone): fall back to the process itself.
      try { proc.kill(sig); } catch { /* already gone */ }
    }
  };
  signalGroup('SIGTERM');
  const hard = setTimeout(() => signalGroup('SIGKILL'), graceMs);
  hard.unref();
  // Children can outlive the shell and ignore SIGTERM, so the timer is cleared
  // only when the whole group is gone, which `close` (all pipes shut) is the nearest sign of.
  proc.once('close', () => {
    try {
      process.kill(-pid, 0);
    } catch {
      clearTimeout(hard);
    }
  });
}
