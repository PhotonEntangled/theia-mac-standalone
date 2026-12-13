// The working bar, the result panel and the notes kept for the next call (A115).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  endedByOwnStop, escPress, ESC_CONFIRM_MS, matchRunning, MAX_RESULTS, progressLine, resultCard, resultsToShow,
} from '../app/lib/taskBar.ts';
import { addHeld, dueNotes, LATE_AFTER_MS, LATE_MARK, MAX_AGE_MS, MAX_HELD, plainNote, worthHolding } from '../app/lib/heldNotes.ts';

const at = (ms) => new Date(ms).toISOString();

test('the bar shows the step number and what the engine says it is doing', () => {
  assert.equal(progressLine({ activity: 'Opening Safari', steps: [{}, {}, {}] }), 'Step 3 · Opening Safari');
});

test('before the first step there is no step number, and with nothing known the bar says nothing', () => {
  assert.equal(progressLine({ activity: 'Planning', steps: [] }), 'Planning');
  assert.equal(progressLine({ activity: '', steps: [] }), '');
  assert.equal(progressLine(null), '');
});

test('the bar finds its task by wording, and by being the only one running', () => {
  const tasks = [
    { id: 'a', objective: 'Rename  the files', status: 'running' },
    { id: 'b', objective: 'Open Safari', status: 'running' },
    { id: 'c', objective: 'Open Safari', status: 'completed' },
  ];
  assert.equal(matchRunning(tasks, 'Open Safari').id, 'b');
  assert.equal(matchRunning(tasks, 'Rename the files').id, 'a');
  assert.equal(matchRunning([tasks[0], tasks[2]], 'something else').id, 'a');
});

test('with two tasks running and neither matching, the bar does not guess', () => {
  const tasks = [{ id: 'a', objective: 'One', status: 'running' }, { id: 'b', objective: 'Two', status: 'running' }];
  assert.equal(matchRunning(tasks, 'Three'), null);
  assert.equal(matchRunning([], 'Three'), null);
});

test('Esc stops on the second press, only inside the window', () => {
  assert.equal(escPress(0, 1000), 'arm');
  assert.equal(escPress(1000, 1000 + ESC_CONFIRM_MS), 'stop');
  assert.equal(escPress(1000, 1001 + ESC_CONFIRM_MS), 'arm');
});

test('a finished task gets a card that says how it ended', () => {
  const base = { id: 't', objective: 'Tidy the desktop' };
  assert.equal(resultCard({ ...base, status: 'running' }), null);
  assert.deepEqual(resultCard({ ...base, status: 'completed', verified: true, summary: 'Moved 12 files.' }),
    { id: 't', objective: 'Tidy the desktop', tone: 'good', title: 'Done', body: 'Moved 12 files.' });
  assert.equal(resultCard({ ...base, status: 'completed', verified: false, summary: 'Ran it.' }).title, 'Done, not confirmed');
  assert.equal(resultCard({ ...base, status: 'blocked', summary: 'Which folder?' }).title, 'Needs you');
  assert.equal(resultCard({ ...base, status: 'failed', summary: 'No such app.' }).tone, 'bad');
  assert.equal(resultCard({ ...base, status: 'cancelled', summary: 'Nobody approved it on screen, so I left the computer alone.' }).title, 'Did not run');
});

test('a card always has words, even when the task left no summary', () => {
  for (const status of ['completed', 'blocked', 'failed', 'cancelled', 'something-new']) {
    assert.ok(resultCard({ id: 't', objective: 'x', status }).body.length > 0, status);
  }
});

test('the panel shows tasks that ended since it began, newest first, without the dismissed or the running', () => {
  const tasks = [
    { id: 'old', objective: 'o', status: 'completed', endedAt: at(500) },
    { id: 'one', objective: 'o', status: 'completed', endedAt: at(2000) },
    { id: 'two', objective: 'o', status: 'failed', endedAt: at(3000) },
    { id: 'gone', objective: 'o', status: 'completed', endedAt: at(4000) },
    { id: 'live', objective: 'o', status: 'running' },
    { id: 'undated', objective: 'o', status: 'completed' },
  ];
  assert.deepEqual(resultsToShow(tasks, 1000, new Set(['gone'])).map((c) => c.id), ['two', 'one']);
});

test('the panel holds a few cards at most', () => {
  const tasks = Array.from({ length: MAX_RESULTS + 2 }, (_, i) => ({ id: `t${i}`, objective: 'o', status: 'completed', endedAt: at(1000 + i) }));
  const shown = resultsToShow(tasks, 0, new Set());
  assert.equal(shown.length, MAX_RESULTS);
  assert.equal(shown[0].id, `t${MAX_RESULTS + 1}`);
});

test('a task the user has just stopped gets no card; one that lapsed by itself does', () => {
  const stopped = { id: 's', objective: 'o', status: 'cancelled', endedAt: at(10_500) };
  assert.equal(endedByOwnStop(stopped, 10_000), true);
  assert.equal(endedByOwnStop(stopped, 0), false);
  assert.equal(endedByOwnStop({ ...stopped, endedAt: at(60_000) }, 10_000), false);
  assert.equal(endedByOwnStop({ ...stopped, status: 'failed' }, 10_000), false);
});

test('a note with no call open is kept, once, and only the newest few', () => {
  let q = addHeld([], ' The task "x" has ended (completed). ', undefined, 1000);
  q = addHeld(q, 'The task "x" has ended (completed).', undefined, 2000);
  assert.equal(q.length, 1);
  assert.equal(q[0].heldAt, 1000);
  for (let i = 0; i < MAX_HELD + 2; i++) q = addHeld(q, `note ${i}`, undefined, 3000 + i);
  assert.equal(q.length, MAX_HELD);
  assert.equal(q.at(-1).note, `note ${MAX_HELD + 1}`);
  assert.equal(addHeld([], '   ', undefined, 1).length, 0);
});

test('a note asking for an answer on screen is not kept for later', () => {
  assert.equal(worthHolding('The task "x" is paused: it needs the user\'s approval because it deletes files.'), false);
  assert.equal(worthHolding('Sending the email is waiting on the user: sign in first.'), false);
  assert.equal(worthHolding('The task "x" has ended (failed). No such app.'), true);
  assert.equal(addHeld([], 'The task "x" is paused: it needs approval.', undefined, 1).length, 0);
});

test('the next call gets the kept notes with their owner, marked when they are old news, and not when stale', () => {
  const owner = { conversation: null };
  const q = [
    { note: 'stale', heldAt: 0 },
    { note: 'late', owner, heldAt: MAX_AGE_MS },
    { note: 'fresh', heldAt: MAX_AGE_MS + LATE_AFTER_MS },
  ];
  const due = dueNotes(q, MAX_AGE_MS + LATE_AFTER_MS + 1);
  assert.deepEqual(due.map((d) => d.note), [`late ${LATE_MARK}`, 'fresh']);
  assert.equal(due[0].owner, owner);
});

test('a note handed back late and missed again is held as the same note', () => {
  const q = addHeld([], 'done', undefined, 1000);
  const [late] = dueNotes(q, 1000 + LATE_AFTER_MS);
  assert.equal(plainNote(late.note), 'done');
  assert.equal(addHeld(q, late.note, undefined, 9999).length, 1);
});

// The wiring, read from the source: these components cannot be loaded here.
const gate = fs.readFileSync(new URL('../app/components/ComputerGate.tsx', import.meta.url), 'utf8');

test('the bar draws the progress line and the Esc hint, and the gate shows the result panel', () => {
  assert.match(gate, /progressLine\(shownTask\)/);
  assert.match(gate, /\{progress\}/);
  assert.match(gate, /Esc twice to stop/);
  assert.match(gate, /escPress\(escArmed\.current, at\) === 'stop'/);
  assert.match(gate, /<TaskResultPanel cards=\{results\} onDismiss=\{dismiss\} \/>/);
  assert.match(gate, /deliverHeldNotesOnConnect\(\)/);
});

// JarvisAssistant.tsx holds the owner's uncommitted work too, so this task's two
// lines in it are not committed yet. Remove the todo once that file is committed.
test('a note that finds no call open is held, not dropped', { todo: 'JarvisAssistant.tsx is not committed with this task' }, () => {
  const assistant = fs.readFileSync(new URL('../app/components/JarvisAssistant.tsx', import.meta.url), 'utf8');
  assert.match(assistant, /status !== 'connected'\) \{ holdNote\(note, detail\?\.owner\); return; \}/);
});
