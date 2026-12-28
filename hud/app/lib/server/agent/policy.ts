import fs from 'fs';
import os from 'os';
import path from 'path';
import type { JarvisTool, ToolResult } from './types';

/**
 * Permission checks that run outside the model. Every call ends up in one of
 * three places, whatever the model was told or talked into by a webpage,
 * email or command output:
 *
 *  - allowed: it runs.
 *  - ask: it waits for the user to approve it on the HUD.
 *  - refused: it never runs, and no approval can change that.
 */

export type ShellVerdict =
  | { level: 'automatic' | 'conditional' }
  | { level: 'approval'; reason: string }
  | { level: 'never'; reason: string };

/** Never run, even with approval: credentials, disk erasure, security controls, and things that cannot work unattended. */
const NEVER: [RegExp, string][] = [
  [/\bsudo\b|\bdoas\b|\brunas\b|Start-Process\b[^\n]*-Verb\s+RunAs/i, 'it needs administrator rights, which Jarvis cannot enter a password for'],
  [/\b(mkfs|fdisk|diskpart)\b|\bformat\s+[a-z]:|\bdiskutil\s+(erase|partition|zero|secure)|\bdd\s+[^\n]*\bof=/i, 'it can erase a disk'],
  [/\b(csrutil|nvram|bcdedit|spctl)\b|\btccutil\b/i, 'it changes system security settings'],
  [/:\(\)\s*\{|\bfork\s*bomb/i, 'it can hang the computer'],
  [/\b(security\s+(find|dump|export)|Get-StoredCredential|cmdkey\s+\/list)\b/i, 'it reads saved passwords'],
  [/(\.ssh\/|\.ssh\\|id_rsa|id_ed25519|\.aws[\\/]credentials|\.env\b|ai-proxy\.json|jarvis-server-account\.json|jarvis-speakers\.json|\.bambu-token|\.netrc|\.gnupg)/i, 'it touches credentials Jarvis keeps private'],
  // What Jarvis may do without asking is the user's to set, on screen. A task cannot set it or answer its own prompts.
  [/jarvis-approvals\.json|\/api\/(approvals|computer-use\/decision|agent\/tasks\/[^\s"'\/]+\/approval|coder\/)/i, 'it would change what Jarvis is allowed to do without asking'],
  [/\b(curl|wget|iwr|Invoke-WebRequest|irm|Invoke-RestMethod)\b[^\n]*\|\s*(sh|bash|zsh|python\d?|node|iex|Invoke-Expression)\b/i, 'it runs code downloaded from the internet'],
];

/** Run only after the user says yes on the HUD: destructive or hard to undo. */
const NEEDS_APPROVAL: [RegExp, string][] = [
  [/(^|[\s;&|(])(rm|unlink|shred|srm|rmdir|Remove-Item|ri|del|erase|rd)(\s|$)/i, 'it deletes files'],
  [/\bfind\b[^\n]*\s-delete\b|\bxargs\b[^\n]*\brm\b|\btrash\s+-/i, 'it deletes files'],
  [/\b(shutdown|reboot|halt|poweroff)\b|Stop-Computer|Restart-Computer|\bpmset\b/i, 'it powers off or reconfigures the computer'],
  [/\bkill(all)?\s+-(9|KILL)\b|\bpkill\s+-9\b|\btaskkill\b[^\n]*\/f\b|Stop-Process\b[^\n]*-Force/i, 'it force-quits a program, which can lose unsaved work'],
  [/\b(chmod|chown|icacls|takeown)\b[^\n]*(-R\b|\/t\b)/i, 'it changes permissions on a whole folder'],
  [/\b(systemsetup|networksetup|scutil\s+--set)\b/i, 'it changes system or network settings'],
  [/\blaunchctl\s+(unload|remove|bootout|disable)\b|\bsystemctl\s+(stop|disable|mask)\b|\bsc(\.exe)?\s+(stop|delete|config)\b/i, 'it stops or removes a system service'],
  [/\breg(\.exe)?\s+(delete|add)\b|Set-ItemProperty\s+[^\n]*HK(LM|CU)|Remove-ItemProperty/i, 'it edits the registry'],
  [/\bcrontab\s+-r\b|\bdefaults\s+(delete|write)\b/i, 'it changes saved system configuration'],
  [/\bInvoke-Expression\b|\biex\b|\beval\b/i, 'it runs a command built on the fly'],
  [/\bgit\s+push\b[^\n]*(--force|-f\b)|\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f)/i, 'it discards work'],
  [/>\s*\/(etc|System|usr|bin|sbin|Library)\/|C:\\Windows\\/i, 'it writes to a system folder'],
  [/\b(brew|pip3?|npm|pnpm|yarn|winget|choco|apt(-get)?|dnf|pacman)\s+(install|uninstall|remove|add|-S\b|-R\b)/i, 'it installs or removes software'],
  [/\bMove-Item\b[^\n]*-Force|\bmv\s+-f\b/i, 'it moves files over existing ones'],
];

/** Read-only commands: listing, searching, reading status. Anything else is conditional. */
const READ_ONLY = /^\s*(ls|dir|pwd|whoami|hostname|uname|date|uptime|df|du|free|top\s+-l\s*1|ps|pgrep|vm_stat|memory_pressure|sysctl|sw_vers|system_profiler|mdfind|find|which|where|type|cat|head|tail|wc|grep|rg|echo|Get-Process|Get-ChildItem|Get-Item|Get-Content|Get-CimInstance|Get-ComputerInfo|Get-Date|Test-Path|tasklist|systeminfo|ipconfig|ifconfig|networkQuality)\b/i;

export function screenShellCommand(command: string): ShellVerdict {
  for (const [pattern, reason] of NEVER) {
    if (pattern.test(command)) return { level: 'never', reason };
  }
  for (const [pattern, reason] of NEEDS_APPROVAL) {
    if (pattern.test(command)) return { level: 'approval', reason };
  }
  const chained = /[;&|`]|\$\(/.test(command);
  return { level: !chained && READ_ONLY.test(command) ? 'automatic' : 'conditional' };
}

// ── Files ───────────────────────────────────────────────────────────────────

const PRIVATE_PATH = /(^|[\\/])(\.ssh|\.aws|\.gnupg|\.kube|\.docker)([\\/]|$)|(^|[\\/])(\.env(\.[\w.-]+)?|\.netrc|id_rsa|id_ed25519|ai-proxy\.json|jarvis-server-account\.json|jarvis-speakers\.json|\.bambu-token\.json|jarvis-server-settings\.json|jarvis-approvals\.json(\.\d+\.tmp)?)$|[\\/](Keychains|Login Data|Cookies)([\\/]|$)/i;
const SYSTEM_PATH = /^(\/(etc|System|usr|bin|sbin|private|var|Library)\/|[a-z]:\\(Windows|Program Files|ProgramData)\\)/i;

/**
 * Resolve the user's Desktop folder, handling Windows OneDrive Desktop redirection
 * when `~/Desktop` does not exist.
 */
export function resolveDesktopDir(
  homeDir = os.homedir(),
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  existsSync: (p: string) => boolean = fs.existsSync,
): string {
  const defaultDesktop = path.join(homeDir, 'Desktop');
  if (platform !== 'win32') return defaultDesktop;
  if (existsSync(defaultDesktop)) return defaultDesktop;

  const candidates = [
    env.OneDrive ? path.join(env.OneDrive, 'Desktop') : '',
    env.OneDriveConsumer ? path.join(env.OneDriveConsumer, 'Desktop') : '',
    path.join(homeDir, 'OneDrive', 'Desktop'),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return defaultDesktop;
}

/** A path as the user would mean it: ~ is their home folder, relative paths start there or at the session folder. */
export function resolveUserPath(raw: string, cwd?: string): string {
  let p = raw.trim().replace(/^["']|["']$/g, '');
  const desktopMatch = p.match(/^~[\\/]Desktop(?:[\\/](.*))?$/i);
  if (desktopMatch) {
    const rest = desktopMatch[1] ?? '';
    return rest ? path.resolve(resolveDesktopDir(), rest) : resolveDesktopDir();
  }
  if (p === '~') p = os.homedir();
  else if (p.startsWith('~/') || p.startsWith('~\\')) p = path.join(os.homedir(), p.slice(2));
  return path.resolve(cwd || os.homedir(), p);
}

export type PathVerdict = { ok: true } | { ok: false; reason: string };

export function screenPath(resolved: string, mode: 'read' | 'write'): PathVerdict {
  if (PRIVATE_PATH.test(resolved)) return { ok: false, reason: 'that file holds credentials Jarvis keeps private' };
  if (mode === 'write' && SYSTEM_PATH.test(resolved)) return { ok: false, reason: 'it is a system folder' };
  return { ok: true };
}

// ── The verdict ─────────────────────────────────────────────────────────────

export type Authorization =
  | { verdict: 'allow' }
  | { verdict: 'refuse'; result: ToolResult }
  | { verdict: 'ask'; reason: string; detail: string };

const refuse = (result: ToolResult): Authorization => ({ verdict: 'refuse', result });

function blocked(message: string): Authorization {
  return refuse({ success: false, error_code: 'COMMAND_BLOCKED', error: message, recoverable: true });
}

/**
 * The final word on whether one call may run. `disabled` is the user's
 * Settings → Abilities list; it can only take tools away.
 */
export function authorize(tool: JarvisTool, args: Record<string, unknown>, disabled: Set<string>): Authorization {
  if (disabled.has(tool.name)) {
    return refuse({
      success: false,
      error_code: 'ABILITY_DISABLED',
      error: `The user turned off ${tool.name} in Settings → Abilities. Use a different tool.`,
      recoverable: true,
    });
  }

  if (tool.name === 'run_shell_command' || tool.name === 'run_applescript') {
    const text = String(args.command ?? args.script ?? '');
    const verdict = screenShellCommand(text);
    if (verdict.level === 'never') {
      return blocked(`This was not run because ${verdict.reason}. No approval can change that; reach the goal a different way.`);
    }
    if (verdict.level === 'approval') return { verdict: 'ask', reason: verdict.reason, detail: text.slice(0, 600) };
    return { verdict: 'allow' };
  }

  if (tool.permissionLevel === 'approval') {
    return { verdict: 'ask', reason: 'it changes something on this computer', detail: JSON.stringify(args).slice(0, 600) };
  }
  return { verdict: 'allow' };
}
