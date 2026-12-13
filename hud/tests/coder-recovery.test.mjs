import test from 'node:test';
import assert from 'node:assert/strict';
import {
  probeVerdict, cacheMsFor, worthAnotherStart, gitFailureNote,
  SURE_CACHE_MS, UNSURE_CACHE_MS,
} from '../app/lib/server/coder/recovery.ts';

const ran = (out, code = 0) => ({ code, out, timedOut: false });
const hung = { code: null, out: '', timedOut: true };

test('an engine that answers both questions is usable', () => {
  assert.equal(probeVerdict(ran('jarvis-coder 0.50.0'), ran('Usage: jarvis-coder app-server [OPTIONS]')).kind, 'ok');
});

test('an engine that runs but hangs on app-server is too old, for certain', () => {
  assert.equal(probeVerdict(ran('codex 0.1.0'), hung).kind, 'too_old');
});

test('an engine that gave no answer at all is slow, not missing', () => {
  assert.equal(probeVerdict(hung, hung).kind, 'slow');
});

test('an engine without the app-server command is unusable', () => {
  assert.equal(probeVerdict(ran('codex 0.1.0'), ran('error: unrecognized subcommand', 2)).kind, 'unusable');
  assert.equal(probeVerdict(ran('codex 0.1.0'), ran('Usage: codex [OPTIONS]')).kind, 'unusable');
});

test('a search is kept ten minutes when it found an engine or was sure there is none', () => {
  assert.equal(cacheMsFor({ engine: { path: '/x' }, rejected: [{ unsure: true }] }), SURE_CACHE_MS);
  assert.equal(cacheMsFor({ engine: null, rejected: [] }), SURE_CACHE_MS);
  assert.equal(cacheMsFor({ engine: null, rejected: [{}] }), SURE_CACHE_MS);
});

test('a search that gave up on a slow copy is asked again soon', () => {
  assert.equal(cacheMsFor({ engine: null, rejected: [{}, { unsure: true }] }), UNSURE_CACHE_MS);
  assert.ok(UNSURE_CACHE_MS < SURE_CACHE_MS / 10);
});

test('an engine that died or never answered is started once more', () => {
  assert.equal(worthAnotherStart(new Error('The coding engine did not answer "initialize" in time.'), false), true);
  assert.equal(worthAnotherStart(Object.assign(new Error('closed'), { code: undefined }), false), true);
});

test('a refusal, one of Jarvis\'s own errors, or a stop is not tried again', () => {
  assert.equal(worthAnotherStart(Object.assign(new Error('no such thread'), { code: -32600 }), false), false);
  assert.equal(worthAnotherStart(Object.assign(new Error('signed out'), { status: 503 }), false), false);
  assert.equal(worthAnotherStart(new Error('The coding engine closed.'), true), false);
  assert.equal(worthAnotherStart('boom', false), false);
  assert.equal(worthAnotherStart(null, false), false);
});

test('a git failure is said in plain words', () => {
  assert.match(gitFailureNote('spawn git ENOENT\n'), /not installed/);
  assert.match(gitFailureNote('Command failed: git -C /x diff\nfatal: not a git repository (or any of the parent directories): .git\n'), /not a git repository/);
  assert.match(gitFailureNote('Command failed\nfatal: bad revision'), /fatal: bad revision/);
  assert.equal(gitFailureNote(''), 'Git could not read the changes.');
});
