import fs from 'fs';
import path from 'path';
import { setGateRules } from './computerGate';
import { resolveJarvisDataDir } from './dataDir';

/**
 * What Jarvis may do without asking first.
 *
 * Normally everything that takes over the computer, and every destructive step
 * inside a task, waits for a tap on screen. Two things change that, and both
 * are set only by the user, on this computer, in the app:
 *
 *  - Full-Auto (Settings): nothing asks. Jarvis starts and carries on.
 *  - Always allow (a button on the prompt): that one kind of request stops asking.
 *
 * Neither reaches the things that are refused outright (administrator rights,
 * erasing a disk, reading saved passwords and the rest of the list in
 * agent/policy.ts): those never ran with approval, and still never run.
 *
 * This is kept in its own file, away from the general settings file, because
 * that one can be read and written by phones on the network. This one can only
 * be changed through /api/approvals, which answers the app on this computer
 * alone, and the agent's own commands are not allowed to touch it.
 */

export interface ApprovalRules {
  fullAuto: boolean;
  /** Kinds of request that no longer ask, e.g. "gate:agent", "shell:it deletes files", "tool:write_file". */
  always: string[];
}

const FILE = 'jarvis-approvals.json';
const MAX_ALWAYS = 200;

function file(): string {
  return path.join(resolveJarvisDataDir(), FILE);
}

let cache: { mtime: number; rules: ApprovalRules } | null = null;

export function approvalRules(): ApprovalRules {
  const p = file();
  let mtime = -1;
  try {
    mtime = fs.statSync(p).mtimeMs;
  } catch {
    // No file yet: everything asks.
    return { fullAuto: false, always: [] };
  }
  if (cache && cache.mtime === mtime) return cache.rules;
  let rules: ApprovalRules = { fullAuto: false, always: [] };
  try {
    const raw = JSON.parse(fs.readFileSync(p, 'utf-8')) as Partial<ApprovalRules> | null;
    rules = {
      // Only a literal true counts; a damaged file means everything asks.
      fullAuto: raw?.fullAuto === true,
      always: Array.isArray(raw?.always) ? raw.always.filter((k): k is string => typeof k === 'string' && k.length <= 300).slice(0, MAX_ALWAYS) : [],
    };
  } catch {
    /* unreadable: everything asks */
  }
  cache = { mtime, rules };
  return rules;
}

function save(rules: ApprovalRules): void {
  const p = file();
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(rules, null, 2), 'utf-8');
  fs.renameSync(tmp, p);
  cache = null;
}

/** True when a request of this kind should go ahead without a prompt. */
export function allowedWithoutAsking(key: string): boolean {
  const rules = approvalRules();
  return rules.fullAuto || rules.always.includes(key);
}

export function setFullAuto(on: boolean): ApprovalRules {
  const rules = { ...approvalRules(), fullAuto: on };
  save(rules);
  return rules;
}

/** The user tapped Always allow on a prompt of this kind. */
export function alwaysAllow(key: string): void {
  const rules = approvalRules();
  if (!key || rules.always.includes(key)) return;
  save({ ...rules, always: [...rules.always, key].slice(-MAX_ALWAYS) });
}

/** Go back to asking: for one kind, or (no key) for every kind. Full-Auto is left as it is. */
export function askAgain(key?: string): ApprovalRules {
  const rules = approvalRules();
  const next = { ...rules, always: key ? rules.always.filter((k) => k !== key) : [] };
  save(next);
  return next;
}

// The Authorize prompt asks here. Handed over when this file loads, which every route that
// can raise or answer that prompt makes sure of by importing it.
setGateRules({
  allowed: (kind) => allowedWithoutAsking(`gate:${kind}`),
  remember: (kind) => alwaysAllow(`gate:${kind}`),
});

// ── Naming the kinds ────────────────────────────────────────────────────────

export const gateKey = (kind: string) => `gate:${kind}`;

/** A step inside an agent task. Commands are grouped by why they need approval; other tools by name. */
export function actionKey(tool: string, reason: string): string {
  return tool === 'run_shell_command' || tool === 'run_applescript' ? `shell:${reason}` : `tool:${tool}`;
}

const GATE_LABEL: Record<string, string> = {
  computer: 'Control your mouse and keyboard',
  agent: 'Work on your computer (commands, apps and files)',
  claude: 'Hand work to Claude',
};

const TOOL_LABEL: Record<string, string> = {
  write_file: 'Replace a file that already exists',
};

/** How a remembered kind reads in Settings. */
export function labelOf(key: string): string {
  const [type, ...rest] = key.split(':');
  const what = rest.join(':');
  if (type === 'gate') return GATE_LABEL[what] ?? what;
  if (type === 'shell') return `Run a command, even when ${what}`;
  if (type === 'tool') return TOOL_LABEL[what] ?? `Use ${what.replace(/_/g, ' ')}`;
  return key;
}
