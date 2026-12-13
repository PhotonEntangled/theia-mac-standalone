// A40: a true "nothing found" is an answer, not a failure.
import test from 'node:test';
import assert from 'node:assert/strict';
import { searchCompleted, searchFailedDetail, NOTHING_FOUND_DETAIL } from '../app/lib/server/skillsEngine/fileSearch.ts';
import { isLookupCommand, isLookupStep, saidNothingThere, isNegativeAnswer } from '../app/lib/server/agent/negativeFinding.ts';

const shell = (command, exit_code, stderr = '', stdout = '') => ({
  tool: 'run_shell_command',
  args: { command },
  result:
    exit_code === 0
      ? { success: true, verified: true, data: { exit_code, stdout, stderr } }
      : { success: false, error_code: exit_code === 124 ? 'TIMEOUT' : 'COMMAND_FAILED', data: { exit_code, stdout, stderr } },
});

test('a search that ran and matched nothing counts as completed', () => {
  assert.equal(searchCompleted({ exitCode: 0, stdout: '', stderr: '' }, 'darwin'), true);
  assert.equal(searchCompleted({ exitCode: 0, stdout: '\n', stderr: '' }, 'win32'), true);
  assert.match(NOTHING_FOUND_DETAIL, /no file/i);
});

test('a search that could not run is not "nothing found"', () => {
  const run = { exitCode: 1, stdout: '', stderr: 'mdfind: Spotlight server is disabled' };
  assert.equal(searchCompleted(run, 'darwin'), false);
  assert.equal(searchCompleted({ exitCode: 124, stdout: '', stderr: '' }, 'linux'), false);
  assert.match(searchFailedDetail(run), /not known/);
  assert.match(searchFailedDetail(run), /Spotlight/);
});

test('find skipping folders it may not read still counts; partial output is kept', () => {
  const denied = { exitCode: 1, stdout: '', stderr: 'find: /home/a/x: Permission denied\nfind: /home/a/y: Permission denied\n' };
  assert.equal(searchCompleted(denied, 'linux'), true);
  assert.equal(searchCompleted({ exitCode: 1, stdout: '', stderr: 'find: unknown predicate' }, 'linux'), false);
  assert.equal(searchCompleted({ exitCode: 1, stdout: '/home/a/report.pdf\n', stderr: 'boom' }, 'darwin'), true);
});

test('read-only command lines are look-ups; anything that may change something is not', () => {
  for (const ok of ['grep -ril todo .', 'ls *.py 2>/dev/null', 'cd src && find . -name "*.ts" | head -5', '/usr/bin/pgrep -x Safari', 'test -f notes.txt']) {
    assert.equal(isLookupCommand(ok), true, ok);
  }
  for (const no of ['rm -f a.txt', 'grep x a > b', 'find . -name "*.tmp" -delete', 'ls | xargs rm', 'echo $(rm a)', 'grep -q x f || touch f', '']) {
    assert.equal(isLookupCommand(no), false, no);
  }
});

test('grep with no match after only look-ups is a negative answer', () => {
  const steps = [
    { tool: 'list_directory', args: { path: '~/proj' }, result: { success: true } },
    shell('find . -name "*.py" | grep -q .', 1),
  ];
  assert.equal(saidNothingThere(steps[1]), true);
  assert.equal(isNegativeAnswer(steps), true);
});

test('a missing file after only look-ups is a negative answer', () => {
  const steps = [{ tool: 'read_file', args: { path: '~/x.txt' }, result: { success: false, error_code: 'NOT_FOUND' } }];
  assert.equal(isNegativeAnswer(steps), true);
});

test('a failed check after a change keeps the strict rule', () => {
  const steps = [
    { tool: 'write_file', args: { path: '~/a.conf' }, result: { success: true } },
    shell('grep -q "port=8080" ~/a.conf', 1),
  ];
  assert.equal(isLookupStep(steps[0]), false);
  assert.equal(isNegativeAnswer(steps), false);
  assert.equal(isNegativeAnswer([shell('mkdir -p out', 0), shell('ls out/*.log', 1)]), false);
});

test('errors, timeouts and refusals are not negative answers', () => {
  assert.equal(isNegativeAnswer([shell('grep -r x /root', 2, 'grep: /root: Permission denied')]), false);
  assert.equal(isNegativeAnswer([shell('ls nothere', 1, 'ls: nothere: No such file or directory')]), false);
  assert.equal(isNegativeAnswer([shell('find / -name x', 124)]), false);
  assert.equal(isNegativeAnswer([{ tool: 'web_search', args: {}, result: { success: false, error_code: 'NOT_FOUND' } }]), false);
  assert.equal(isNegativeAnswer([{ tool: 'desktop_action', args: { action: 'close_app' }, result: { success: false, error_code: 'COMMAND_FAILED' } }]), false);
  assert.equal(isNegativeAnswer([]), false);
  assert.equal(isNegativeAnswer([shell('ls', 0)]), false);
});
