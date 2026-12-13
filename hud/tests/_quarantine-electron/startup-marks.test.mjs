import test from 'node:test';
import assert from 'node:assert/strict';
import { createStartupMarks, isMarkName, MILESTONES } from '../electron/startup-marks.ts';
import { redactSecrets } from '../electron/log-file.ts';

function setup(startedAt = 1000) {
  const lines = [];
  let clock = startedAt;
  const marks = createStartupMarks({ startedAt, now: () => clock, write: (l) => lines.push(l) });
  return { lines, marks, at: (t) => { clock = t; } };
}

test('a milestone is written once, with the time since start', () => {
  const { lines, marks, at } = setup();
  at(1850);
  assert.equal(marks.mark('app-ready'), 850);
  at(2500);
  assert.equal(marks.mark('app-ready'), null);
  assert.deepEqual(lines, ['[startup] app-ready +850 ms']);
  assert.deepEqual(marks.summary(), { 'app-ready': 850 });
});

test('visibility marks are written every time and stay out of the summary', () => {
  const { lines, marks, at } = setup();
  at(1100);
  marks.mark('page-hidden');
  at(1200);
  marks.mark('page-visible');
  at(1300);
  marks.mark('page-hidden');
  assert.equal(lines.length, 3);
  assert.deepEqual(marks.summary(), {});
});

test('a name that is not on the list is dropped, whatever the window sends', () => {
  const { lines, marks } = setup();
  for (const bad of ['made-up', '', 42, null, undefined, { name: 'app-ready' }, 'app-ready\n[jarvis] forged line']) {
    assert.equal(marks.mark(bad), null);
    assert.equal(isMarkName(bad), false);
  }
  assert.deepEqual(lines, []);
});

test('a clock that went backwards never gives a negative time', () => {
  const { marks, at } = setup(5000);
  at(4000);
  assert.equal(marks.mark('server-ready'), 0);
});

test('every mark line survives the log file redaction unchanged', () => {
  const { lines, marks, at } = setup();
  at(4321);
  for (const name of MILESTONES) marks.mark(name);
  assert.equal(lines.length, MILESTONES.length);
  for (const line of lines) assert.equal(redactSecrets(line), line);
});
