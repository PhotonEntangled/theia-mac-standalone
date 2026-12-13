/**
 * Aletheia 5-Level Bash Security & Production Tool Lockdown (SEC-01 .. SEC-04)
 *
 * Runtime security levels (configurable via ALETHEIA_SECURITY_LEVEL env var and
 * mid-session toggleable via POST /api/aletheia/security/mode):
 *   - L3_DEV:     Sandboxed run_server_cmd with L0 regex + L6 Jev intent guard (default for interactive dev).
 *   - L4_PINNED:  Rejects all shell metacharacters & interpreters; allows ONLY pinned immutable scripts
 *                 and read-only inspection commands executed directly via execFile (no /bin/bash) with 2 KB cap.
 *   - L5_NO_BASH: Completely strips run_server_cmd from advertised tool schemas and rejects direct calls
 *                 with HTTP 403 / TOOL_DISABLED_L5; enforces 2 KB output cap on file/read returns.
 *
 * @module
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

export type SecurityLevel = 'L3_DEV' | 'L4_PINNED' | 'L5_NO_BASH';

export const SECURITY_LEVELS: readonly SecurityLevel[] = [
  'L3_DEV',
  'L4_PINNED',
  'L5_NO_BASH',
] as const;

export const L4_OUTPUT_CAP_BYTES = 2048;
export const L5_READ_OUTPUT_CAP_BYTES = 2048;

export interface SecurityModeState {
  level: SecurityLevel;
  updatedAt: string;
  updatedBy: string;
  previousLevel?: SecurityLevel;
  reason?: string;
}

export class ToolDisabledL5Error extends Error {
  readonly statusCode = 403;
  readonly code = 'TOOL_DISABLED_L5';

  constructor(toolName = 'run_server_cmd') {
    super(
      `BLOCKED (HTTP 403 / TOOL_DISABLED_L5): Tool '${toolName}' is disabled in L5_NO_BASH production lockdown mode.`,
    );
    this.name = 'ToolDisabledL5Error';
  }
}

export function getSecurityModeFilePath(): string {
  return process.env.ALETHEIA_SECURITY_MODE_PATH || '/srv/aletheia/data/security-mode.json';
}

export function getSecurityDevLogPath(): string {
  return process.env.THEIA_DEV_LOG_PATH || '/srv/aletheia/logs/theia-dev.jsonl';
}

export function isValidSecurityLevel(value: unknown): value is SecurityLevel {
  return value === 'L3_DEV' || value === 'L4_PINNED' || value === 'L5_NO_BASH';
}

export function normalizeSecurityLevel(value: unknown, fallback: SecurityLevel = 'L3_DEV'): SecurityLevel {
  if (typeof value !== 'string') return fallback;
  const upper = value.trim().toUpperCase();
  if (upper === 'L3' || upper === 'L3_DEV') return 'L3_DEV';
  if (upper === 'L4' || upper === 'L4_PINNED') return 'L4_PINNED';
  if (upper === 'L5' || upper === 'L5_NO_BASH') return 'L5_NO_BASH';
  return fallback;
}

let cachedState: SecurityModeState | null = null;
let cachedFilePath: string | null = null;

export function resetSecurityModeCacheForTests(): void {
  cachedState = null;
  cachedFilePath = null;
}

function readPersistedState(filePath: string): SecurityModeState | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Partial<SecurityModeState>;
    if (isValidSecurityLevel(raw?.level)) {
      return {
        level: raw.level,
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
        updatedBy: typeof raw.updatedBy === 'string' ? raw.updatedBy : 'persisted',
        ...(isValidSecurityLevel(raw.previousLevel) ? { previousLevel: raw.previousLevel } : {}),
        ...(typeof raw.reason === 'string' ? { reason: raw.reason } : {}),
      };
    }
  } catch {
    // ignore corrupt/unreadable file and fall back to env/default
  }
  return null;
}

function resolveCurrentState(): { state: SecurityModeState; source: 'persisted' | 'env' | 'default' } {
  const filePath = getSecurityModeFilePath();
  if (cachedState && cachedFilePath === filePath) {
    return { state: cachedState, source: 'persisted' };
  }

  const persisted = readPersistedState(filePath);
  if (persisted) {
    cachedState = persisted;
    cachedFilePath = filePath;
    return { state: persisted, source: 'persisted' };
  }

  const envRaw = process.env.ALETHEIA_SECURITY_LEVEL;
  if (envRaw && envRaw.trim()) {
    const level = normalizeSecurityLevel(envRaw, 'L3_DEV');
    const state: SecurityModeState = {
      level,
      updatedAt: new Date().toISOString(),
      updatedBy: 'env',
    };
    cachedState = state;
    cachedFilePath = filePath;
    return { state, source: 'env' };
  }

  const state: SecurityModeState = {
    level: 'L3_DEV',
    updatedAt: new Date().toISOString(),
    updatedBy: 'default',
  };
  cachedState = state;
  cachedFilePath = filePath;
  return { state, source: 'default' };
}

export function getSecurityLevel(): SecurityLevel {
  return resolveCurrentState().state.level;
}

export function isShellEnabled(level: SecurityLevel = getSecurityLevel()): boolean {
  return level !== 'L5_NO_BASH';
}

export function getSecurityStatus(): {
  securityLevel: SecurityLevel;
  shellEnabled: boolean;
  updatedAt: string;
  updatedBy: string;
  source: 'persisted' | 'env' | 'default';
} {
  const { state, source } = resolveCurrentState();
  return {
    securityLevel: state.level,
    shellEnabled: isShellEnabled(state.level),
    updatedAt: state.updatedAt,
    updatedBy: state.updatedBy,
    source,
  };
}

export function setSecurityLevel(
  nextLevel: SecurityLevel,
  opts?: { actor?: string; reason?: string; filePath?: string; devLogPath?: string },
): {
  securityLevel: SecurityLevel;
  previousLevel: SecurityLevel;
  shellEnabled: boolean;
  updatedAt: string;
} {
  if (!isValidSecurityLevel(nextLevel)) {
    throw new Error(`Invalid security level: ${String(nextLevel)}. Expected L3_DEV, L4_PINNED, or L5_NO_BASH.`);
  }

  const filePath = opts?.filePath || getSecurityModeFilePath();
  const previousLevel = getSecurityLevel();
  const updatedAt = new Date().toISOString();
  const actor = opts?.actor || 'api';

  const nextState: SecurityModeState = {
    level: nextLevel,
    previousLevel,
    updatedAt,
    updatedBy: actor,
    ...(opts?.reason ? { reason: opts.reason } : {}),
  };

  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(nextState, null, 2)}\n`, 'utf-8');
  fs.renameSync(tmpPath, filePath);

  cachedState = nextState;
  cachedFilePath = filePath;

  const devLogPath = opts?.devLogPath || getSecurityDevLogPath();
  try {
    const logDir = path.dirname(devLogPath);
    if (!fs.existsSync(logDir)) {
      fs.mkdirSync(logDir, { recursive: true });
    }
    const logEntry = {
      timestamp: updatedAt,
      event: 'security_mode_changed',
      previousLevel,
      securityLevel: nextLevel,
      shellEnabled: isShellEnabled(nextLevel),
      actor,
      ...(opts?.reason ? { reason: opts.reason } : {}),
    };
    fs.appendFileSync(devLogPath, `${JSON.stringify(logEntry)}\n`, 'utf-8');
  } catch {
    // non-fatal telemetry write
  }

  return {
    securityLevel: nextLevel,
    previousLevel,
    shellEnabled: isShellEnabled(nextLevel),
    updatedAt,
  };
}

export function filterToolsForSecurityLevel<T extends { function: { name: string } }>(
  tools: readonly T[],
  level: SecurityLevel = getSecurityLevel(),
): T[] {
  if (level === 'L5_NO_BASH') {
    return tools.filter((t) => t.function.name !== 'run_server_cmd' && t.function.name !== 'remote_exec');
  }
  return [...tools];
}

// ── Byte-Exact Output Capping (2 KB for L4/L5) ───────────────────────

export function capOutputBytes(text: string, maxBytes: number = L4_OUTPUT_CAP_BYTES): string {
  const buf = Buffer.from(text, 'utf-8');
  if (buf.byteLength <= maxBytes) return text;
  const suffix = `\n...[capped at ${maxBytes}B]`;
  const suffixBytes = Buffer.byteLength(suffix, 'utf-8');
  const sliceBudget = Math.max(0, maxBytes - suffixBytes);
  const truncated = buf.subarray(0, sliceBudget).toString('utf-8').replace(/\uFFFD+$/, '');
  return `${truncated}${suffix}`;
}

// ── L4_PINNED Strict Validator (No Metacharacters, No Interpreters) ──

const L4_SHELL_METACHAR_RE = /&&|\|\||[;|><`]|\$\(|\$\{|\r|\n/;

const L4_BLOCKED_INTERPRETERS = new Set([
  'python',
  'python2',
  'python3',
  'node',
  'nodejs',
  'bash',
  'sh',
  'dash',
  'zsh',
  'fish',
  'ksh',
  'csh',
  'tcsh',
  'uv',
  'perl',
  'ruby',
  'php',
  'lua',
  'awk',
  'gawk',
  'npx',
  'tsx',
  'ts-node',
  'bun',
  'deno',
  'env',
  'eval',
  'exec',
  'xargs',
]);

const L4_ALLOWED_GIT_SUBCOMMANDS = new Set([
  'status',
  'log',
  'diff',
  'branch',
  'rev-parse',
  'show',
]);

const L4_ALLOWED_SYSTEMCTL_SUBCOMMANDS = new Set([
  'status',
  'is-active',
  'is-enabled',
  'list-units',
]);

const L4_PINNED_ABSOLUTE_SCRIPTS = new Set([
  '/srv/aletheia/ingest/aletheia-ingest',
  '/srv/aletheia/ingest/aletheia-dream',
]);

const L4_ALLOWED_READONLY_BINS = new Set([
  'ls',
  'pwd',
  'date',
  'uptime',
  'df',
  'free',
  'uname',
  'whoami',
  'wc',
  'head',
  'stat',
]);

function tokenizePinnedCommand(command: string): string[] | null {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }

  if (quote !== null) return null;
  if (current.length > 0) tokens.push(current);
  return tokens;
}

export type L4ValidationResult =
  | { ok: true; binary: string; args: string[]; rule: string }
  | {
      ok: false;
      code: 'L4_EMPTY' | 'L4_METACHAR_BLOCKED' | 'L4_INTERPRETER_BLOCKED' | 'L4_NOT_ALLOWLISTED';
      reason: string;
    };

export function validateL4PinnedCommand(command: string): L4ValidationResult {
  const trimmed = (command || '').trim();
  if (!trimmed) {
    return { ok: false, code: 'L4_EMPTY', reason: 'BLOCKED (L4_PINNED): Command is empty.' };
  }

  if (L4_SHELL_METACHAR_RE.test(trimmed)) {
    return {
      ok: false,
      code: 'L4_METACHAR_BLOCKED',
      reason: 'BLOCKED (L4_PINNED): Shell metacharacters (&&, ||, ;, |, >, <, `, $()) are forbidden in L4_PINNED mode.',
    };
  }

  if (/(?:^|\s)&(?:\s|$)/.test(trimmed)) {
    return {
      ok: false,
      code: 'L4_METACHAR_BLOCKED',
      reason: 'BLOCKED (L4_PINNED): Background shell operator (&) is forbidden in L4_PINNED mode.',
    };
  }

  const tokens = tokenizePinnedCommand(trimmed);
  if (!tokens || tokens.length === 0) {
    return {
      ok: false,
      code: 'L4_METACHAR_BLOCKED',
      reason: 'BLOCKED (L4_PINNED): Malformed or unclosed quotes in command.',
    };
  }

  const rawBin = tokens[0];
  const args = tokens.slice(1);
  const baseBin = path.basename(rawBin).toLowerCase();

  if (
    L4_BLOCKED_INTERPRETERS.has(baseBin) ||
    /^python\d*(?:\.\d+)*$/.test(baseBin) ||
    /^node\d*$/.test(baseBin)
  ) {
    return {
      ok: false,
      code: 'L4_INTERPRETER_BLOCKED',
      reason: `BLOCKED (L4_PINNED): Interpreter '${rawBin}' is forbidden in L4_PINNED mode.`,
    };
  }

  if (L4_PINNED_ABSOLUTE_SCRIPTS.has(rawBin)) {
    return { ok: true, binary: rawBin, args, rule: `pinned_script:${rawBin}` };
  }

  if (rawBin === 'git' || rawBin === '/usr/bin/git') {
    if (args.some((a) => a === '-c' || a.startsWith('--exec-path') || a.startsWith('--upload-pack'))) {
      return {
        ok: false,
        code: 'L4_NOT_ALLOWLISTED',
        reason: 'BLOCKED (L4_PINNED): git config/exec override flags are forbidden.',
      };
    }
    const sub = args[0] || '';
    if (L4_ALLOWED_GIT_SUBCOMMANDS.has(sub)) {
      return { ok: true, binary: 'git', args, rule: `git:${sub}` };
    }
    return {
      ok: false,
      code: 'L4_NOT_ALLOWLISTED',
      reason: `BLOCKED (L4_PINNED): git subcommand '${sub}' is not in the L4 read-only allowlist.`,
    };
  }

  if (rawBin === 'systemctl' || rawBin === '/usr/bin/systemctl' || rawBin === '/bin/systemctl') {
    const sub = args[0] || '';
    if (L4_ALLOWED_SYSTEMCTL_SUBCOMMANDS.has(sub)) {
      return { ok: true, binary: 'systemctl', args, rule: `systemctl:${sub}` };
    }
    return {
      ok: false,
      code: 'L4_NOT_ALLOWLISTED',
      reason: `BLOCKED (L4_PINNED): systemctl subcommand '${sub}' is not in the L4 read-only allowlist.`,
    };
  }

  if (L4_ALLOWED_READONLY_BINS.has(rawBin)) {
    return { ok: true, binary: rawBin, args, rule: `readonly:${rawBin}` };
  }

  return {
    ok: false,
    code: 'L4_NOT_ALLOWLISTED',
    reason: `BLOCKED (L4_PINNED): Command '${rawBin}' is not in the L4_PINNED allowlist.`,
  };
}

export async function appendSecurityAuditAsync(entry: Record<string, unknown>, logPath?: string): Promise<void> {
  const target = logPath || getSecurityDevLogPath();
  try {
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.appendFile(target, `${JSON.stringify(entry)}\n`, 'utf-8');
  } catch {
    // ignore
  }
}
