/**
 * A40: when a task only looked things up and its last look-up came back with
 * "nothing there", that is the answer to the question, not a failed task.
 *
 * The engine refuses "completed" when the last step did not succeed, which is
 * right for a task that changes something (a failed check means the change did
 * not take). It is wrong for a pure question: `grep` exits 1 when there is no
 * match, so "are there any Python files here?" could only ever end as failed.
 *
 * Deliberately narrow: every step of the task must be a look-up, so a task that
 * wrote, launched, clicked or ran anything else keeps the strict rule.
 * No imports, so it can be tested on its own.
 */

export interface StepLike {
  tool: string;
  args?: Record<string, unknown>;
  result?: {
    success: boolean;
    error_code?: string;
    data?: Record<string, unknown>;
  };
}

/** Tools that never change anything. */
const LOOKUP_TOOLS = new Set(['read_file', 'list_directory', 'web_search', 'fetch_url', 'list_windows', 'find_applications', 'inspect_system']);

/** Commands that only read. A command line counts as a look-up when every part of it starts with one of these. */
const LOOKUP_COMMANDS = new Set([
  'grep', 'egrep', 'fgrep', 'rg', 'ag', 'find', 'fd', 'mdfind', 'locate', 'ls', 'dir', 'tree', 'stat', 'file', 'test', '[', '[[',
  'pgrep', 'which', 'where', 'whereis', 'type', 'cat', 'head', 'tail', 'wc', 'sort', 'uniq', 'cut', 'diff', 'cmp', 'du', 'df',
  'cd', 'pwd', 'echo', 'true', 'findstr', 'select-string', 'test-path', 'get-childitem', 'get-item', 'get-process', 'get-content',
]);

/** Anything here means the line may change something or is too clever to judge. */
const NOT_A_LOOKUP = /[>`]|\$\(|-delete\b|-exec(dir)?\b|-ok\b|\bxargs\b|\bsudo\b|\btee\b/i;

export function isLookupCommand(command: string): boolean {
  // Throwing away error text is not a change; any other redirect is treated as one.
  const line = command.replace(/\s2>\s*(\/dev\/null|&1|\$null)/g, ' ').trim();
  if (!line || NOT_A_LOOKUP.test(line)) return false;
  const parts = line.split(/\|\||&&|[|;\n]/).map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return false;
  return parts.every((part) => {
    const first = part.split(/\s+/)[0].toLowerCase();
    return LOOKUP_COMMANDS.has(first.replace(/^.*[\\/]/, ''));
  });
}

export function isLookupStep(step: StepLike): boolean {
  if (LOOKUP_TOOLS.has(step.tool)) return true;
  if (step.tool === 'run_shell_command') return isLookupCommand(String(step.args?.command ?? ''));
  if (step.tool === 'desktop_action') return step.args?.action === 'locate_file';
  return false;
}

/** The look-up ran and said "no": no match, no such file. Not a crash, a timeout or a refusal. */
export function saidNothingThere(step: StepLike): boolean {
  const r = step.result;
  if (!r || r.success) return false;
  if (step.tool === 'run_shell_command') {
    // Exit 1 with nothing on stderr is how grep, test, pgrep, diff and find-with-a-test say "no".
    return r.error_code === 'COMMAND_FAILED' && r.data?.exit_code === 1 && !String(r.data?.stderr ?? '').trim();
  }
  if (step.tool === 'read_file' || step.tool === 'list_directory') return r.error_code === 'NOT_FOUND';
  return false;
}

/**
 * True when "completed" may be accepted although the last step did not succeed:
 * the whole task was look-ups, and the last one answered "nothing there".
 */
export function isNegativeAnswer(steps: StepLike[]): boolean {
  if (!steps.length) return false;
  return steps.every(isLookupStep) && saidNothingThere(steps[steps.length - 1]);
}
