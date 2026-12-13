// A43 (A2 row 3): a shell command stopped at its time limit gets advice that
// fits what it was doing. The commands are the shapes of the three on record.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { isWholeTreeSearch, timeoutAdvice } from '../app/lib/server/agent/slowCommand.ts';

test('the three recorded timeouts are recognised as whole-tree searches', () => {
  assert.equal(isWholeTreeSearch(`find "$HOME" -type f \\( -iname '*a*.pdf' -o -iname '*b*.pdf' \\) -print 2>/dev/null | head -50`), true);
  assert.equal(isWholeTreeSearch(`grep -RinE 'one|two' --exclude-dir=node_modules --exclude-dir=.git . 2>/dev/null | head -30; ls -la`), true);
  assert.equal(isWholeTreeSearch(`grep -Ril 'word' --exclude-dir=node_modules . 2>/dev/null`), true);
});

test('other wide searches are recognised, narrow ones and other commands are not', () => {
  assert.equal(isWholeTreeSearch('cd /tmp && find ~ -name "*.txt"'), true);
  assert.equal(isWholeTreeSearch('find / -name hosts'), true);
  assert.equal(isWholeTreeSearch('Get-ChildItem -Path $env:USERPROFILE -Recurse -Filter *.pdf'), true);
  assert.equal(isWholeTreeSearch('find ~/Desktop/Projects/site -name "*.ts"'), false);
  assert.equal(isWholeTreeSearch('grep -n "port" package.json'), false);
  assert.equal(isWholeTreeSearch('npm install'), false);
  assert.equal(isWholeTreeSearch('brew upgrade && echo find / done'), false);
});

test('a whole-tree search is pointed at the index, not at a longer wait', () => {
  const mac = timeoutAdvice('find "$HOME" -iname "*x*.pdf"', 30, 300, 'darwin');
  assert.match(mac, /^Still running after 30s, so it was stopped\./);
  assert.match(mac, /mdfind -name/);
  assert.doesNotMatch(mac, /longer timeout_seconds/);
  assert.doesNotMatch(timeoutAdvice('find ~ -name x', 30, 300, 'win32'), /mdfind/);
  assert.match(timeoutAdvice('grep -R x .', 60, 300, 'linux'), /node_modules/);
});

test('any other command keeps the old advice, and is not told to go past the limit', () => {
  assert.equal(
    timeoutAdvice('npm install', 60, 300, 'darwin'),
    'Still running after 60s, so it was stopped. Give it a longer timeout_seconds (up to 300), narrow what it does, or run it in the background.',
  );
  const atMax = timeoutAdvice('npm install', 300, 300, 'darwin');
  assert.doesNotMatch(atMax, /longer timeout_seconds/);
  assert.match(atMax, /longest allowed/);
});

test('the shell tool uses it', () => {
  const tool = fs.readFileSync(new URL('../app/lib/server/agent/tools.ts', import.meta.url), 'utf8');
  assert.match(tool, /error: timeoutAdvice\(command, seconds, SHELL_MAX_SECS, ctx\.platform\)/);
});
