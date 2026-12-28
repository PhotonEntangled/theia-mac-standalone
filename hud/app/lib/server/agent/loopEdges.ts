/**
 * The edges of the agent loop (A58): what Jarvis says when a task is cut off,
 * when the same look-up may run again, what a computer_use step that did not
 * work tells the model, and what is answered for a task id nobody remembers.
 *
 * All of it is plain code. No model call is made here.
 * No imports, so the tests can load this file directly.
 */

// ── What was done, said in code (G1, G6) ────────────────────────────────────

export type CutOff = 'steps' | 'time' | 'unreachable' | 'stopped';

export interface StepSeen {
  label: string;
  status: 'running' | 'succeeded' | 'failed' | 'refused';
}

const OPENING: Record<CutOff, { none: string; some: string }> = {
  steps: {
    none: 'I ran out of steps before I got anything done.',
    some: 'I ran out of steps before I could finish that.',
  },
  time: {
    none: 'That took too long, so I stopped before anything was done.',
    some: 'That took too long, so I stopped.',
  },
  unreachable: {
    none: "I can't reach the AI service right now, so I haven't started on that. Check the internet connection, then ask me again and I'll have another go.",
    some: 'I lost the connection to the AI service partway through, so I stopped.',
  },
  stopped: {
    none: 'I stopped before finishing that task.',
    some: 'I stopped before finishing that task.',
  },
};

/** A step's HUD line, made fit to sit inside a spoken sentence. */
function said(label: string): string {
  const flat = label.replace(/\s+/g, ' ').trim().replace(/[.:;,\s]+$/, '');
  return flat.length > 70 ? `${flat.slice(0, 69).trimEnd()}…` : flat;
}

/**
 * The summary for a task that was cut off: how many steps went through, the
 * last one that did, and what was in progress. Built from the task's own
 * record, so it costs nothing and cannot claim more than happened.
 */
export function cutOffSummary(reason: CutOff, steps: StepSeen[]): string {
  const worked = steps.filter((s) => s.status === 'succeeded');
  if (!worked.length) {
    // Tried things, none worked: say that rather than "nothing was done".
    const tried = steps.length;
    if (!tried) return OPENING[reason].none;
    const check = reason === 'unreachable' ? " Check the internet connection, then ask me again and I'll have another go." : '';
    return `${OPENING[reason].some} I tried ${tried} ${tried === 1 ? 'step' : 'steps'} and none of them worked.${check}`;
  }
  const parts = [OPENING[reason].some];
  const last = said(worked[worked.length - 1].label);
  parts.push(
    worked.length === 1
      ? `One step went through: ${last}.`
      : `${worked.length} steps went through; the last was: ${last}.`,
  );
  const final = steps[steps.length - 1];
  if (final.status === 'running') parts.push(`I was in the middle of: ${said(final.label)}.`);
  else if (final.status !== 'succeeded') parts.push(`The step after that did not work: ${said(final.label)}.`);
  if (reason === 'unreachable') parts.push("Check the internet connection, then ask me again and I'll pick it up.");
  return parts.join(' ');
}

// ── Looking again after something changed (G5) ──────────────────────────────

/** Tools that only look at this computer. Looking again makes sense once something on it has changed. */
export const LOCAL_LOOKUPS: ReadonlySet<string> = new Set([
  'list_windows',
  'list_directory',
  'read_file',
  'inspect_system',
  'find_applications',
]);

/** Tools that never change this computer, whatever their arguments. */
const NEVER_CHANGES: ReadonlySet<string> = new Set([...LOCAL_LOOKUPS, 'web_search', 'fetch_url']);

/**
 * Whether a step that ran may have changed the computer. A shell command that
 * only looks (`ls`, `cat`, …) does not; `isLookup` decides that.
 */
export function stepChangesState(tool: string, args: Record<string, unknown>, isLookup: (command: string) => boolean): boolean {
  if (NEVER_CHANGES.has(tool)) return false;
  if (tool === 'run_shell_command' && typeof args.command === 'string' && isLookup(args.command)) return false;
  return true;
}

/**
 * Counts identical calls within one attempt. A call is refused once it has
 * run `limit` times with the same arguments, except that a local look-up
 * starts counting afresh when something changed the computer since it last ran.
 */
export class RepeatGuard {
  private changes = 0;
  private readonly seen = new Map<string, { count: number; changesAt: number }>();
  private lastRefusedTool: string | null = null;
  private consecutiveRefusals = 0;

  private readonly limit: number;

  // Written out (no parameter property) so Node can load this file with its types stripped.
  constructor(limit: number) {
    this.limit = limit;
  }

  /** Records the call and says whether it may run. */
  allow(tool: string, args: Record<string, unknown>): boolean {
    const key = `${tool}:${JSON.stringify(args)}`;
    const entry = this.seen.get(key) ?? { count: 0, changesAt: this.changes };
    if (LOCAL_LOOKUPS.has(tool) && this.changes > entry.changesAt) entry.count = 0;
    entry.count += 1;
    entry.changesAt = this.changes;
    this.seen.set(key, entry);
    const allowed = entry.count <= this.limit;
    if (allowed) {
      this.lastRefusedTool = null;
      this.consecutiveRefusals = 0;
    } else {
      this.consecutiveRefusals = this.lastRefusedTool === tool ? this.consecutiveRefusals + 1 : 1;
      this.lastRefusedTool = tool;
    }
    return allowed;
  }

  /** How many times in a row `allow` has refused (optionally for a specific tool name). */
  consecutiveRefusalCount(tool?: string): number {
    if (tool !== undefined && this.lastRefusedTool !== tool) return 0;
    return this.consecutiveRefusals;
  }

  /** A step that may have changed the computer has run. */
  stateChanged(): void {
    this.changes += 1;
  }
}

// ── A computer_use step that did not work (G8, G9) ──────────────────────────

/** The same shape as the engine's ToolResult, kept here so this file needs no import. */
export interface EdgeResult {
  success: boolean;
  verified?: boolean;
  data?: Record<string, unknown>;
  error_code?: 'BUSY' | 'INTERNAL' | 'NOT_VERIFIED';
  error?: string;
  recoverable?: boolean;
  suggested_next_tool?: string;
}

/** The screen helper's own words when it stopped at its turn limit (`scripts/computer_use.py`). */
export function hitTurnLimit(report: string): boolean {
  return /may be incomplete|max turns/i.test(report);
}

/**
 * Turns the screen helper's answer into a tool result. A helper error is not
 * the end of the task: a script or command may still do the job, so the model
 * is pointed at one. Stopping at the turn limit is not success.
 */
export function computerUseResult(
  r: { error?: unknown; busy?: unknown; result?: unknown; turns?: unknown },
  platform: string,
): EdgeResult {
  const scriptTool = platform === 'darwin' ? 'run_applescript' : 'run_shell_command';
  if (typeof r.error === 'string') {
    if (r.busy === true) return { success: false, error_code: 'BUSY', error: r.error, recoverable: true };
    return {
      success: false,
      error_code: 'INTERNAL',
      error: `${r.error.slice(0, 600)} Screen control did not work for this step. Do it with ${scriptTool} instead.`,
      recoverable: true,
      suggested_next_tool: scriptTool,
    };
  }
  const report = (typeof r.result === 'string' ? r.result : '').slice(0, 2000);
  if (hitTurnLimit(report)) {
    return {
      success: false,
      error_code: 'NOT_VERIFIED',
      error:
        'Screen control stopped at its turn limit, so this step may be half done. ' +
        `Check what actually changed with another tool, then finish the rest with ${scriptTool}.`,
      recoverable: true,
      suggested_next_tool: scriptTool,
      data: { report, turns: r.turns },
    };
  }
  // The helper reports in its own words; it watched the screen, but that is
  // still a claim, so the agent should confirm with another tool when it can.
  return { success: true, verified: false, data: { report, turns: r.turns } };
}

// ── A task id nobody remembers (G12) ────────────────────────────────────────

export const INTERRUPTED_SUMMARY = 'That task was interrupted when Jarvis restarted, so it did not finish. Ask me again and I will start it over.';

/** The shape the engine gives its ids: `at_` and twelve URL-safe characters. */
export function looksLikeTaskId(id: string): boolean {
  return /^at_[A-Za-z0-9_-]{12}$/.test(id);
}

/** The newest record of a task in the task log's text, or null. Lines that do not parse are skipped. */
export function findLoggedTask<T extends { id?: unknown }>(logText: string, id: string): T | null {
  const lines = logText.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.includes(id)) continue;
    try {
      const row = JSON.parse(line) as T | null;
      if (row && typeof row === 'object' && row.id === id) return row;
    } catch {
      // A line cut in half by the tail read, or a damaged one.
    }
  }
  return null;
}

/** What is answered for a task that was running when the server went away. */
export function interruptedTask<P extends string>(id: string, platform: P, now = new Date()) {
  const at = now.toISOString();
  return {
    id,
    deviceId: '',
    platform,
    objective: 'an earlier request',
    status: 'failed' as const,
    activity: 'Interrupted',
    steps: [],
    summary: INTERRUPTED_SUMMARY,
    verified: false,
    usage: { model: '', modelCalls: 0, toolCalls: 0, inputTokens: 0, outputTokens: 0, escalated: false },
    startedAt: at,
    endedAt: at,
    durationMs: 0,
  };
}
