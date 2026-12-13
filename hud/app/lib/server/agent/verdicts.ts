/**
 * When the agent's own verdict is sent back for another try (A59, from A4 G3
 * and G4). Decided in code from the steps on record; the only cost is the one
 * extra model call the pushback itself leads to, and only for a task that was
 * about to stop early.
 */

export interface StepTried {
  tool: string;
  args?: Record<string, unknown>;
  status: string;
}

/**
 * Tools that only look at this computer. The same list as LOCAL_LOOKUPS in
 * loopEdges.ts (a test keeps the two equal).
 */
export const LOOKING_ONLY: ReadonlySet<string> = new Set([
  'list_windows',
  'list_directory',
  'read_file',
  'inspect_system',
  'find_applications',
]);

/**
 * How many different things the task has really tried. A look-up that worked
 * is finding out, not trying: only steps that acted, or that failed or were
 * refused, count. The same tool with the same arguments counts once.
 */
export function attemptsMade(steps: readonly StepTried[]): number {
  const tried = new Set<string>();
  for (const s of steps) {
    if (s.status === 'succeeded' && LOOKING_ONLY.has(s.tool)) continue;
    tried.add(`${s.tool}:${JSON.stringify(s.args ?? {})}`);
  }
  return tried.size;
}

export type Pushback = 'failed_too_soon' | 'blocked_without_looking';

export interface VerdictState {
  /** The outcome the model gave to finish_task. */
  outcome: unknown;
  steps: readonly StepTried[];
  /** A verdict is sent back at most once per attempt. */
  alreadyPushedBack: boolean;
  /** Whether the task has enough of its limits left to act on a pushback. */
  budgetLeft: boolean;
  /** Different things to have tried before "failed" is taken at its word. */
  attemptsBeforeGivingUp: number;
}

/**
 * Whether a finish_task verdict should be sent back once before it is accepted:
 * "failed" with too little tried, or "blocked" before any tool was used at all.
 * A "blocked" that comes after even one step is taken at its word, because the
 * model has then seen something that told it the user is needed.
 */
export function pushbackFor(v: VerdictState): Pushback | null {
  if (v.alreadyPushedBack || !v.budgetLeft) return null;
  if (v.outcome === 'failed' && attemptsMade(v.steps) < v.attemptsBeforeGivingUp) return 'failed_too_soon';
  if (v.outcome === 'blocked' && v.steps.length === 0) return 'blocked_without_looking';
  return null;
}

/** What the model is told when its verdict is sent back. */
export const PUSHBACK_TEXT: Record<Pushback, string> = {
  failed_too_soon:
    'Not accepted yet: too little has been tried to call this a failure. Try at least two other approaches first ' +
    '(a different command or tool, the real name or path, or web_search for how it is done on this system). ' +
    'If it truly cannot be done here, call finish_task again with outcome "failed" and say what you tried.',
  blocked_without_looking:
    'Not accepted yet: nothing has been looked at or tried. Use the tools first to check whether this really needs the user ' +
    '(is the app or file there, is it already signed in, is there another way to do it on this computer). ' +
    'If it still needs the user, call finish_task again with outcome "blocked" and say exactly what they must do.',
};
