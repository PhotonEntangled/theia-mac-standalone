/**
 * A plain next step for the AppleScript errors on record (A20, A2 row 2).
 *
 * osascript reports a failure as a sentence and a number. The agent got the
 * sentence back unchanged and had to guess what to do, and one of them
 * (-128 on "quit") is not a script fault at all: the app asked the user
 * something. Only the four numbers seen in the local task log are covered;
 * any other error is passed through as it was. The hint is added to an error
 * already being sent, so it costs no model call. No imports.
 */

const HINTS: Array<[RegExp, string]> = [
  [
    /\(-128\)/,
    'The app put up a question (often "save changes?") and it was cancelled or is still waiting. Running the script again will not help: check what the app is asking, and if it needs the user\'s choice, finish and tell them what it is waiting for.',
  ],
  [
    /\(-1700\)/,
    'A value could not be turned into the type asked for. Read the value without "as …" first to see what it really is; a Finder window showing a search or Recents has no folder to turn into a path.',
  ],
  [
    /\(-1728\)/,
    'That object or property is not there to get. Check it exists first, and ask for a property of one item at a time rather than of "every" item.',
  ],
  [
    /\(-10006\)/,
    'That could not be set. Inside a "tell" block a variable name that the app also uses as a word (lines, name, items, windows) is read as the app\'s property: rename the variable.',
  ],
];

/** The hint for a known error number, or '' when there is none. */
export function appleScriptHint(stderr: string): string {
  for (const [pattern, hint] of HINTS) if (pattern.test(stderr)) return hint;
  return '';
}

/** The error text sent to the agent: what osascript said, then the hint if one applies. */
export function appleScriptError(stderr: string, exitCode: number): string {
  const said = stderr.trim() || `osascript exited with code ${exitCode}.`;
  const hint = appleScriptHint(stderr);
  return hint ? `${said} ${hint}` : said;
}
