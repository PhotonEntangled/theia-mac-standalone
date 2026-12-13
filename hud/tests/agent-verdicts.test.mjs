// A59 (A4 G3, G4): when the agent's "failed" or "blocked" verdict is sent back once. No model call is made here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { attemptsMade, pushbackFor, PUSHBACK_TEXT, LOOKING_ONLY } from '../app/lib/server/agent/verdicts.ts';
import { LOCAL_LOOKUPS } from '../app/lib/server/agent/loopEdges.ts';

const step = (tool, status, args = {}) => ({ tool, status, args });
const state = (over) => ({ outcome: 'failed', steps: [], alreadyPushedBack: false, budgetLeft: true, attemptsBeforeGivingUp: 3, ...over });

// ── G4: what counts as an attempt ───────────────────────────────────────────

test('look-ups that worked are not attempts', () => {
  const steps = [
    step('list_directory', 'succeeded', { path: '~' }),
    step('list_windows', 'succeeded'),
    step('read_file', 'succeeded', { path: 'a.txt' }),
    step('inspect_system', 'succeeded'),
    step('find_applications', 'succeeded', { name: 'Safari' }),
  ];
  assert.equal(attemptsMade(steps), 0);
});

test('a look-up that failed, and anything that acted, are attempts', () => {
  const steps = [
    step('read_file', 'failed', { path: 'missing.txt' }),
    step('run_shell_command', 'succeeded', { command: 'open -a Safari' }),
    step('run_shell_command', 'failed', { command: 'brew install x' }),
    step('run_applescript', 'refused', { script: 'x' }),
    step('list_windows', 'succeeded'),
  ];
  assert.equal(attemptsMade(steps), 4);
});

test('the same call twice is one attempt; different arguments are two', () => {
  const steps = [
    step('run_shell_command', 'failed', { command: 'a' }),
    step('run_shell_command', 'failed', { command: 'a' }),
    step('run_shell_command', 'failed', { command: 'b' }),
  ];
  assert.equal(attemptsMade(steps), 2);
});

test('a step with no arguments on record does not throw', () => {
  assert.equal(attemptsMade([{ tool: 'run_shell_command', status: 'failed' }]), 1);
});

test('the look-up list is the one the repeat guard uses', () => {
  assert.deepEqual([...LOOKING_ONLY].sort(), [...LOCAL_LOOKUPS].sort());
});

// ── "failed" too soon ───────────────────────────────────────────────────────

test('"failed" after three look-ups and one real try is sent back (before A59 it was accepted)', () => {
  const steps = [
    step('list_directory', 'succeeded', { path: '~' }),
    step('list_windows', 'succeeded'),
    step('find_applications', 'succeeded', { name: 'X' }),
    step('run_shell_command', 'failed', { command: 'open -a X' }),
  ];
  assert.equal(pushbackFor(state({ steps })), 'failed_too_soon');
});

test('"failed" after three different real tries is accepted', () => {
  const steps = ['a', 'b', 'c'].map((command) => step('run_shell_command', 'failed', { command }));
  assert.equal(pushbackFor(state({ steps })), null);
});

test('"failed" is sent back only once, and not when the limits are nearly used', () => {
  assert.equal(pushbackFor(state({ alreadyPushedBack: true })), null);
  assert.equal(pushbackFor(state({ budgetLeft: false })), null);
});

// ── G3: "blocked" with nothing looked at ────────────────────────────────────

test('"blocked" before any tool was used is sent back once', () => {
  assert.equal(pushbackFor(state({ outcome: 'blocked' })), 'blocked_without_looking');
  assert.equal(pushbackFor(state({ outcome: 'blocked', alreadyPushedBack: true })), null);
  assert.equal(pushbackFor(state({ outcome: 'blocked', budgetLeft: false })), null);
});

test('"blocked" after even one step is taken at its word', () => {
  assert.equal(pushbackFor(state({ outcome: 'blocked', steps: [step('list_windows', 'succeeded')] })), null);
  assert.equal(pushbackFor(state({ outcome: 'blocked', steps: [step('run_applescript', 'refused')] })), null);
});

test('"completed" and anything unknown are never sent back from here', () => {
  assert.equal(pushbackFor(state({ outcome: 'completed' })), null);
  assert.equal(pushbackFor(state({ outcome: undefined })), null);
});

test('each pushback tells the model how to give the same verdict again', () => {
  assert.match(PUSHBACK_TEXT.failed_too_soon, /finish_task again with outcome "failed"/);
  assert.match(PUSHBACK_TEXT.blocked_without_looking, /finish_task again with outcome "blocked"/);
});

// ── wiring ──────────────────────────────────────────────────────────────────

test('the agent loop asks pushbackFor and keeps one pushback per attempt', () => {
  const src = fs.readFileSync(new URL('../app/lib/server/agent/engine.ts', import.meta.url), 'utf8');
  assert.match(src, /const pushback = pushbackFor\(\{/);
  assert.match(src, /if \(pushback\) \{\s*pushedBack = true;/);
  assert.match(src, /error: PUSHBACK_TEXT\[pushback\]/);
  assert.doesNotMatch(src, /distinctAttempts/);
});
