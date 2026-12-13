/**
 * A40: a file search that ran and matched nothing is an answer, not a failure.
 * Only a search that could not run is a failure. No imports, so it can be
 * tested on its own.
 */

export const NOTHING_FOUND_DETAIL = 'The search ran and no file with that name was found.';

export interface SearchRun {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/** Errors `find` prints for folders it may not read; the rest of the search still ran. */
const SKIPPED_FOLDER = /(permission denied|operation not permitted|no such file or directory)\s*$/i;

/**
 * True when the search command looked through the folders, whatever it found.
 * False when it could not run or was cut off with nothing to show, in which
 * case "nothing found" would be a guess.
 */
export function searchCompleted(run: SearchRun, platform: string): boolean {
  if (run.exitCode === 0) return true;
  if (run.stdout.trim()) return true;
  if (platform === 'darwin' || platform === 'win32') return false;
  return findCompleted(run);
}

/** The same question for a `find` walk, on any system: unreadable folders do not spoil it. */
export function findCompleted(run: SearchRun): boolean {
  if (run.exitCode === 0) return true;
  if (run.stdout.trim()) return true;
  const complaints = run.stderr.split('\n').map((l) => l.trim()).filter(Boolean);
  return run.exitCode === 1 && complaints.length > 0 && complaints.every((l) => SKIPPED_FOLDER.test(l));
}

/**
 * A60: the second search on macOS, for when Spotlight is off, cut short or
 * finds nothing. Walks the home folder by name, leaving out the Library,
 * hidden folders and `node_modules`.
 */
export function macFindArgs(home: string, query: string): string[] {
  const skipped = ['(', '-path', `${home}/Library`, '-o', '-name', '.*', '-o', '-name', 'node_modules', ')', '-prune'];
  return [home, '-maxdepth', '6', ...skipped, '-o', '-iname', `*${query}*`, '-print'];
}

/**
 * What two searches add up to. Matches from either one are an answer. With no
 * matches, it is "nothing found" if at least one search ran to the end, and
 * "could not search" only if neither did.
 */
export function twoSearches(
  first: { ran: boolean; lines: string[] },
  second: { ran: boolean; lines: string[] },
): { lines: string[]; ran: boolean } {
  if (first.lines.length) return { lines: first.lines, ran: true };
  if (second.lines.length) return { lines: second.lines, ran: true };
  return { lines: [], ran: first.ran || second.ran };
}

export function searchFailedDetail(run: SearchRun): string {
  const why = (run.stderr.trim().split('\n')[0] || `exit ${run.exitCode}`).slice(0, 200);
  return `The file search could not finish, so whether the file exists is not known: ${why}`;
}
