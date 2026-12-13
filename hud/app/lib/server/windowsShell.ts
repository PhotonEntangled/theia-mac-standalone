import fs from 'fs';
import path from 'path';

/**
 * PowerShell on Windows. Jarvis writes PowerShell (Get-StartApps,
 * Start-Process, ...), which cmd.exe rejects outright.
 *
 * Prefers PowerShell 7 when installed; Windows PowerShell 5.1 ships with every
 * supported Windows, so the fallback always exists.
 */
export function resolvePowerShell(): { path: string; legacy: boolean } {
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const pwsh = path.join(programFiles, 'PowerShell', '7', 'pwsh.exe');
  if (fs.existsSync(pwsh)) return { path: pwsh, legacy: false };

  const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  for (const dir of ['System32', 'Sysnative']) {
    const candidate = path.join(root, dir, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    if (fs.existsSync(candidate)) return { path: candidate, legacy: true };
  }
  return { path: 'powershell.exe', legacy: true };
}

export const POWERSHELL_ARGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command'];

/** UTF-8 output, so app names with accents or symbols survive the pipe. */
export const POWERSHELL_PRELUDE =
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $ProgressPreference = "SilentlyContinue"; ';

/**
 * Windows PowerShell 5.1 has no `&&`. Rewrites `a && b && c` (outside quotes)
 * as `a; if ($?) { b; if ($?) { c } }` so habits from bash and cmd still work.
 */
export function rewriteAndChains(command: string): string {
  const parts: string[] = [];
  let current = '';
  let quote: string | null = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) quote = null;
      current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === '&' && command[i + 1] === '&') {
      parts.push(current.trim());
      current = '';
      i++;
    } else {
      current += ch;
    }
  }
  parts.push(current.trim());
  if (parts.length === 1) return command;
  return parts.reduceRight((rest, part) => (rest ? `${part}; if ($?) { ${rest} }` : part), '');
}

/** Single-quoted PowerShell literal. */
export function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}
