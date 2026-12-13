// A58: the edges of the agent loop, all decided in code with no model call.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  cutOffSummary,
  RepeatGuard,
  stepChangesState,
  computerUseResult,
  hitTurnLimit,
  looksLikeTaskId,
  findLoggedTask,
  interruptedTask,
  INTERRUPTED_SUMMARY,
} from '../app/lib/server/agent/loopEdges.ts';
import { isLookupCommand } from '../app/lib/server/agent/negativeFinding.ts';
import { UNREACHABLE_SUMMARY } from '../app/lib/server/agent/modelRetry.ts';

const step = (label, status) => ({ label, status });

// ── G1, G6: the summary of a task that was cut off ──────────────────────────

test('out of steps: says how many went through and which was last', () => {
  const s = cutOffSummary('steps', [
    step('Checking open windows', 'succeeded'),
    step('Running: brew install ffmpeg', 'failed'),
    step('Opening Safari', 'succeeded'),
  ]);
  assert.match(s, /^I ran out of steps before I could finish that\./);
  assert.match(s, /2 steps went through; the last was: Opening Safari\./);
  assert.doesNotMatch(s, /did not work|in the middle/);
});

test('one step is "one step", and a failed last step is named', () => {
  const s = cutOffSummary('steps', [step('Opening Notes', 'succeeded'), step('Controlling an app', 'failed')]);
  assert.match(s, /One step went through: Opening Notes\./);
  assert.match(s, /The step after that did not work: Controlling an app\./);
});

test('out of time: names the step that was still running', () => {
  const s = cutOffSummary('time', [step('Reading ~/notes.txt', 'succeeded'), step('Working on screen: export the chart', 'running')]);
  assert.match(s, /^That took too long, so I stopped\./);
  assert.match(s, /One step went through: Reading ~\/notes\.txt\./);
  assert.match(s, /I was in the middle of: Working on screen: export the chart\./);
});

test('lost the AI service midway: what was done, then what to do', () => {
  const s = cutOffSummary('unreachable', [step('Opening Safari', 'succeeded')]);
  assert.match(s, /^I lost the connection to the AI service partway through/);
  assert.match(s, /One step went through: Opening Safari\./);
  assert.match(s, /Check the internet connection/);
});

test('lost the AI service before anything ran: the same line as before', () => {
  assert.equal(cutOffSummary('unreachable', []), UNREACHABLE_SUMMARY);
});

test('nothing done is not dressed up', () => {
  assert.equal(cutOffSummary('steps', []), 'I ran out of steps before I got anything done.');
  assert.equal(cutOffSummary('time', []), 'That took too long, so I stopped before anything was done.');
  const s = cutOffSummary('steps', [step('Running: foo', 'failed'), step('Running: bar', 'refused')]);
  assert.match(s, /I tried 2 steps and none of them worked\./);
  assert.doesNotMatch(s, /went through/);
});

test('a refused or failed step never counts as done', () => {
  const s = cutOffSummary('steps', [step('a', 'refused'), step('b', 'failed'), step('c', 'succeeded'), step('d', 'refused')]);
  assert.match(s, /One step went through: c\./);
});

test('a long label is clipped and stays one line', () => {
  const s = cutOffSummary('steps', [step(`Running: ${'x'.repeat(300)}\nrm`, 'succeeded')]);
  assert.ok(s.length < 220, String(s.length));
  assert.doesNotMatch(s, /\n/);
});

// ── G5: a look-up may repeat once something changed ─────────────────────────

test('the same call is refused the third time when nothing changed', () => {
  const g = new RepeatGuard(2);
  assert.equal(g.allow('list_windows', {}), true);
  assert.equal(g.allow('list_windows', {}), true);
  assert.equal(g.allow('list_windows', {}), false);
});

test('a look-up counts afresh after a state change', () => {
  const g = new RepeatGuard(2);
  g.allow('list_windows', {});
  g.allow('list_windows', {});
  g.stateChanged();
  assert.equal(g.allow('list_windows', {}), true);
  assert.equal(g.allow('list_windows', {}), true);
  assert.equal(g.allow('list_windows', {}), false);
  g.stateChanged();
  assert.equal(g.allow('list_windows', {}), true);
});

test('a state change does not excuse repeating an action or a web look-up', () => {
  const g = new RepeatGuard(2);
  for (const [tool, args] of [['run_shell_command', { command: 'open -a Safari' }], ['web_search', { query: 'x' }], ['computer_use', { task: 't' }]]) {
    g.allow(tool, args);
    g.allow(tool, args);
    g.stateChanged();
    assert.equal(g.allow(tool, args), false, tool);
  }
});

test('different arguments are different calls', () => {
  const g = new RepeatGuard(2);
  g.allow('read_file', { path: 'a' });
  g.allow('read_file', { path: 'a' });
  assert.equal(g.allow('read_file', { path: 'b' }), true);
  assert.equal(g.allow('read_file', { path: 'a' }), false);
});

test('what counts as a state change', () => {
  const changes = (tool, args = {}) => stepChangesState(tool, args, isLookupCommand);
  for (const t of ['list_windows', 'list_directory', 'read_file', 'inspect_system', 'find_applications', 'web_search', 'fetch_url']) {
    assert.equal(changes(t), false, t);
  }
  for (const t of ['write_file', 'open_application', 'run_applescript', 'desktop_action', 'computer_use']) {
    assert.equal(changes(t), true, t);
  }
  assert.equal(changes('run_shell_command', { command: 'ls -la' }), false);
  assert.equal(changes('run_shell_command', { command: 'mv a b' }), true);
  assert.equal(changes('run_shell_command', {}), true);
});

// ── G8, G9: a computer_use step that did not work ───────────────────────────

test('a helper error is recoverable and points at a script tool', () => {
  const mac = computerUseResult({ error: 'The screen helper crashed.' }, 'darwin');
  assert.equal(mac.success, false);
  assert.equal(mac.recoverable, true);
  assert.equal(mac.error_code, 'INTERNAL');
  assert.equal(mac.suggested_next_tool, 'run_applescript');
  assert.match(mac.error, /^The screen helper crashed\./);
  assert.equal(computerUseResult({ error: 'x' }, 'win32').suggested_next_tool, 'run_shell_command');
});

test('busy stays busy, with the helper\'s own words', () => {
  assert.deepEqual(computerUseResult({ error: 'Something else has the screen.', busy: true }, 'darwin'), {
    success: false,
    error_code: 'BUSY',
    error: 'Something else has the screen.',
    recoverable: true,
  });
});

test('the turn limit is not success', () => {
  // The helper's exact words, read from the script so the check cannot drift from it.
  const script = fs.readFileSync(new URL('../scripts/computer_use.py', import.meta.url), 'utf8');
  const line = script.match(/result_text = f"(Reached max turns[^"]*)"/);
  assert.ok(line, 'the helper still has its turn-limit line');
  assert.equal(hitTurnLimit(line[1]), true);

  const r = computerUseResult({ result: 'Reached max turns (30). Task may be incomplete.', turns: 30 }, 'darwin');
  assert.equal(r.success, false);
  assert.equal(r.recoverable, true);
  assert.equal(r.error_code, 'NOT_VERIFIED');
  assert.equal(r.suggested_next_tool, 'run_applescript');
  assert.equal(r.data.turns, 30);
});

test('an ordinary report is success, unverified', () => {
  assert.deepEqual(computerUseResult({ result: 'Clicked Export and the file appeared.', turns: 6 }, 'darwin'), {
    success: true,
    verified: false,
    data: { report: 'Clicked Export and the file appeared.', turns: 6 },
  });
  assert.equal(computerUseResult({ result: 'x'.repeat(5000) }, 'darwin').data.report.length, 2000);
});

// ── G12: a task id nobody remembers ─────────────────────────────────────────

test('only ids shaped like the engine\'s are answered', () => {
  assert.equal(looksLikeTaskId('at_AbC123_-xyZ0'), true);
  for (const id of ['', 'at_short', 'at_AbC123_-xyZ0extra', 'xx_AbC123_-xyZ0', 'at_AbC123/..xyZ', '__proto__']) {
    assert.equal(looksLikeTaskId(id), false, id);
  }
});

test('a task that ended is found in the log, newest record first, past damaged lines', () => {
  const id = 'at_AbC123_-xyZ0';
  const log = [
    '{"id":"at_000000000000","status":"completed","summary":"other"}',
    `{"id":"${id}","status":"failed","summary":"old"}`,
    `{"id":"${id}","status":"completed","summary":"new"}`,
    `{"id":"at_111111111111","objective":"mentions ${id}","status":"completed"}`,
    `{"id":"${id}","status":"comp`,
  ].join('\n');
  assert.equal(findLoggedTask(log, id).summary, 'new');
  assert.equal(findLoggedTask(log, 'at_zzzzzzzzzzzz'), null);
  assert.equal(findLoggedTask('', id), null);
});

test('an unknown task is answered as interrupted, ended and failed', () => {
  const t = interruptedTask('at_AbC123_-xyZ0', 'darwin', new Date('2026-11-29T10:00:00Z'));
  assert.equal(t.status, 'failed');
  assert.equal(t.summary, INTERRUPTED_SUMMARY);
  assert.match(t.summary, /restarted/);
  assert.equal(t.verified, false);
  assert.deepEqual(t.steps, []);
  assert.equal(t.endedAt, '2026-11-29T10:00:00.000Z');
  assert.equal('userId' in t, false);
});
