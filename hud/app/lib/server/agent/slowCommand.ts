/**
 * What to tell the agent when a shell command hit its time limit (A43, A2 row 3).
 *
 * The three timeouts on record were all the same thing: a search walking a
 * whole folder tree (`find "$HOME" …`, `grep -R … .`), each time with a limit
 * the model had set itself (30, 60 and 120 seconds). "Give it longer" was the
 * wrong advice for those: the fix is to ask the file index, or to look in one
 * folder. This costs no model call; it only changes the words of an error
 * that was already being sent. No imports, so it can be tested on its own.
 */

/** A `find` or a recursive `grep` that starts at the home folder, the disk root or "here". */
export function isWholeTreeSearch(command: string): boolean {
  const c = command.replace(/\s+/g, ' ');
  const wideRoot = String.raw`(?:"?\$HOME"?|~|\/|\.|\/Users(?:\/[^\s/]+)?|"?\$env:USERPROFILE"?|[A-Za-z]:\\?)\/?`;
  if (new RegExp(String.raw`(?:^|[;&|(]\s*)find ${wideRoot}(?= |$)`).test(c)) return true;
  if (/(?:^|[;&|(]\s*)(?:e|f)?grep\s+(?:-\S+\s+)*-[A-Za-z]*[rR]/.test(c)) return true;
  if (/Get-ChildItem\b[^|;]*-Recurse/i.test(c) && new RegExp(String.raw`Get-ChildItem\s+(?:-Path\s+)?${wideRoot}(?= |$)`, 'i').test(c)) return true;
  return false;
}

export function timeoutAdvice(command: string, seconds: number, maxSeconds: number, platform: string): string {
  const stopped = `Still running after ${seconds}s, so it was stopped.`;
  if (isWholeTreeSearch(command)) {
    const index =
      platform === 'darwin'
        ? 'To find a file by name use Spotlight\'s index instead of walking the disk: mdfind -name "part of the name" (add -onlyin <folder> to narrow it). '
        : platform === 'win32'
          ? 'To find a file by name, search one likely folder (Desktop, Documents, Downloads) rather than the whole profile. '
          : 'To find a file by name use the index if there is one (locate), or search one likely folder. ';
    return `${stopped} It was searching a whole folder tree, which is slow however long it is given. ${index}To search inside files, name the one folder that matters and leave out node_modules, .git and build folders.`;
  }
  const longer = seconds < maxSeconds ? `Give it a longer timeout_seconds (up to ${maxSeconds}), narrow` : `That is the longest allowed, so narrow`;
  return `${stopped} ${longer} what it does, or run it in the background.`;
}
