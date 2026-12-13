// K5/K6/K7/K9: how a Claude CLI run ends, and when "not installed" may be remembered.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isSpawnFailure, exitReason, shouldCacheAsMissing } from '../app/lib/server/claude/recovery.ts';

const sysErr = (code, syscall = 'spawn /x/claude') => Object.assign(new Error(`${syscall} ${code}`), { code, syscall });

test('K5: a process that never started is a spawn failure', () => {
  assert.equal(isSpawnFailure(sysErr('ENOENT')), true);
  assert.equal(isSpawnFailure(sysErr('EACCES')), true);
  assert.equal(isSpawnFailure(sysErr('EPERM')), true);
  assert.equal(isSpawnFailure(sysErr('EMFILE')), true, 'any spawn syscall error with a code');
});

test('K5: other errors are not spawn failures', () => {
  assert.equal(isSpawnFailure(new Error('boom')), false);
  assert.equal(isSpawnFailure(sysErr('EPIPE', 'write')), false);
  assert.equal(isSpawnFailure(null), false);
  assert.equal(isSpawnFailure('ENOENT'), false);
  assert.equal(isSpawnFailure(undefined), false);
});

test('K6: a kill by signal records the signal', () => {
  const r = exitReason(null, 'SIGKILL', false, '', false);
  assert.equal(r.status, 'failed');
  assert.match(r.message, /Claude stopped unexpectedly \(SIGKILL\)/);
  assert.doesNotMatch(r.message, /continue/);
});

test('K6: the continue offer appears only when a session is known', () => {
  assert.match(exitReason(null, 'SIGKILL', false, '', true).message, /Say continue to pick it up\./);
  assert.match(exitReason(2, null, false, '', true).message, /Say continue/);
  assert.doesNotMatch(exitReason(2, null, false, '', false).message, /continue/);
});

test('K6: a non-zero exit keeps its code and detail', () => {
  const r = exitReason(3, null, false, 'bad flag', false);
  assert.equal(r.status, 'failed');
  assert.equal(r.message, 'Claude Code exited with code 3. bad flag');
  assert.equal(exitReason(3, null).message, 'Claude Code exited with code 3.');
});

test('K6: a clean exit has no message and is not a failure', () => {
  assert.deepEqual(exitReason(0, null), { status: 'completed' });
  assert.deepEqual(exitReason(null, null), { status: 'completed' });
});

test('K9: the time limit is a stop, not a failure', () => {
  const r = exitReason(null, 'SIGTERM', true, '', true);
  assert.equal(r.status, 'stopped');
  assert.equal(r.message, 'Stopped at the 30 minute limit. Say continue to pick it up.');
});

test('K9: without a session the limit message does not offer continue', () => {
  assert.equal(exitReason(null, null, true).message, 'Stopped at the 30 minute limit.');
});

test('K7: only a definite "not present" is cached', () => {
  assert.equal(shouldCacheAsMissing({ installed: false }), true);
  assert.equal(shouldCacheAsMissing({ installed: false, uncertain: false }), true);
  assert.equal(shouldCacheAsMissing({ installed: false, uncertain: true }), false);
  assert.equal(shouldCacheAsMissing({ installed: true }), false);
});
