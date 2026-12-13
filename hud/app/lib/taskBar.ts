/**
 * What the working bar and the result panel say about a background task.
 *
 * The Agent Engine already records what it is doing (`activity`) and each step
 * it takes; this turns that into the words shown while it works and the card
 * left on screen when it ends. No imports, so it can be tested on its own.
 */

export interface BarTask {
  id: string;
  objective: string;
  status: string;
  activity?: string;
  steps?: unknown[];
  approval?: unknown;
  summary?: string;
  verified?: boolean;
  startedAt?: string;
  endedAt?: string;
}

const squash = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

/**
 * The task the bar is showing. The bar knows a task by its wording, not its id,
 * so match on that; with one task running there is nothing to choose between.
 * Two different tasks running and neither matching: say nothing instead of guessing.
 */
export function matchRunning<T extends BarTask>(tasks: T[], shownTask: string): T | null {
  const live = tasks.filter((t) => t.status === 'running');
  const wanted = squash(shownTask);
  const same = live.filter((t) => squash(t.objective) === wanted);
  if (same.length) return same[0];
  return live.length === 1 ? live[0] : null;
}

/** "Step 3 · Opening Safari". No step number before the first step, and nothing at all when the engine has said nothing. */
export function progressLine(task: Pick<BarTask, 'activity' | 'steps'> | null): string {
  if (!task) return '';
  const activity = squash(task.activity);
  const steps = Array.isArray(task.steps) ? task.steps.length : 0;
  if (!steps) return activity;
  return activity ? `Step ${steps} · ${activity}` : `Step ${steps}`;
}

/** How long a first press of Esc stays armed, waiting for the second. */
export const ESC_CONFIRM_MS = 2000;

/**
 * Esc stops a running task on the second press. One press is too easy to make
 * while closing something else, and a stopped task cannot be picked up again.
 */
export function escPress(armedAt: number, now: number): 'arm' | 'stop' {
  return armedAt > 0 && now >= armedAt && now - armedAt <= ESC_CONFIRM_MS ? 'stop' : 'arm';
}

export type ResultTone = 'good' | 'warn' | 'bad';

export interface ResultCard {
  id: string;
  tone: ResultTone;
  title: string;
  objective: string;
  body: string;
}

/** The card for a task that has ended, or null while it is still running. */
export function resultCard(task: BarTask): ResultCard | null {
  if (task.status === 'running') return null;
  const body = (task.summary ?? '').trim();
  const base = { id: task.id, objective: squash(task.objective) };
  if (task.status === 'completed') {
    return task.verified
      ? { ...base, tone: 'good', title: 'Done', body: body || 'Finished and checked.' }
      : { ...base, tone: 'warn', title: 'Done, not confirmed', body: body || 'It ran, but Jarvis could not confirm the result.' };
  }
  if (task.status === 'blocked') return { ...base, tone: 'warn', title: 'Needs you', body: body || 'Jarvis needs something from you to go on.' };
  if (task.status === 'cancelled') return { ...base, tone: 'warn', title: 'Did not run', body: body || 'The task was stopped.' };
  return { ...base, tone: 'bad', title: 'Did not work', body: body || 'The task ended without a result.' };
}

/** How many result cards stay up at once; older ones give way. */
export const MAX_RESULTS = 3;

/**
 * The cards to show: tasks that ended at or after `since` and have not been
 * dismissed, newest first. A task with no end time is left out, because when
 * it ended is not known.
 */
export function resultsToShow(tasks: BarTask[], since: number, dismissed: ReadonlySet<string>): ResultCard[] {
  return tasks
    .filter((t) => t.status !== 'running' && !dismissed.has(t.id))
    .map((t) => ({ task: t, ended: t.endedAt ? Date.parse(t.endedAt) : NaN }))
    .filter((e) => Number.isFinite(e.ended) && e.ended >= since)
    .sort((a, b) => b.ended - a.ended)
    .slice(0, MAX_RESULTS)
    .map((e) => resultCard(e.task))
    .filter((c): c is ResultCard => c !== null);
}

/**
 * True for a task the user ended with their own tap or key just now (Stop or
 * Deny): they know what happened, so it gets no card.
 */
export function endedByOwnStop(task: BarTask, stoppedAt: number): boolean {
  if (task.status !== 'cancelled' || !stoppedAt || !task.endedAt) return false;
  const ended = Date.parse(task.endedAt);
  return Number.isFinite(ended) && ended >= stoppedAt - 2000 && ended <= stoppedAt + 10_000;
}
