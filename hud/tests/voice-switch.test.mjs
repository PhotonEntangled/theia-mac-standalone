// A71: when the Jarvis voice (the local helper) is left for the backup voice
// mid-call. The decisions, and where the session and the window use them.
// Run with `npm test`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  HEALTHY_CALL_MS,
  HELPER_RESTART_WAITS_MS,
  HelperHealth,
  LocalVoiceHelperError,
  MAX_HELPER_RESTARTS,
  MIC_FAILURES_MEAN_STOPPED,
  SPEAK_FAILURES_MEAN_STOPPED,
  afterHelperEnded,
  detectorNotice,
  startFailedOnHelper,
} from '../app/lib/voiceSwitch.ts';

test('F2: /speak failures in a row are reported as the helper having stopped, once', () => {
  const health = new HelperHealth();
  for (let i = 1; i < SPEAK_FAILURES_MEAN_STOPPED; i++) assert.equal(health.note('/speak', false, 503), null);
  const reason = health.note('/speak', false, 503);
  assert.match(reason, /stopped speaking/);
  assert.match(reason, /503/);
  assert.equal(health.note('/speak', false, 503), null, 'not reported a second time');
});

test('F2: one lost /mic request is nothing; a run of them is the helper having stopped', () => {
  const health = new HelperHealth();
  for (let i = 1; i < MIC_FAILURES_MEAN_STOPPED; i++) assert.equal(health.note('/mic', false), null);
  assert.match(health.note('/mic', false), /stopped listening \(did not answer/);
});

test('F2: a request that works starts the count again, and the two kinds are counted apart', () => {
  const health = new HelperHealth();
  for (let round = 0; round < 5; round++) {
    for (let i = 1; i < MIC_FAILURES_MEAN_STOPPED; i++) assert.equal(health.note('/mic', false), null);
    assert.equal(health.note('/mic', true, 204), null);
  }
  assert.equal(health.note('/speak', false), null, 'the /mic failures did not count towards /speak');
  assert.equal(health.note('/speak', true, 200), null);
  assert.equal(health.note('/speak', false), null);
});

test('F3: three restarts, each after a longer wait, then the backup voice', () => {
  let restarts = 0;
  const waits = [];
  for (let i = 0; i < MAX_HELPER_RESTARTS; i++) {
    const next = afterHelperEnded(restarts, 2_000);
    assert.equal(next.action, 'restart');
    waits.push(next.delayMs);
    restarts = next.restarts;
  }
  assert.equal(MAX_HELPER_RESTARTS, 3);
  assert.deepEqual(waits, [...HELPER_RESTART_WAITS_MS]);
  assert.ok(waits[0] < waits[1] && waits[1] < waits[2], 'each wait is longer than the last');
  const fourth = afterHelperEnded(restarts, 2_000);
  assert.equal(fourth.action, 'backup');
  assert.equal(afterHelperEnded(fourth.restarts, 0).action, 'backup', 'and it stays on the backup');
});

test('F3: a call that worked for a while gets the three tries again; a short one does not', () => {
  assert.deepEqual(afterHelperEnded(3, HEALTHY_CALL_MS), { action: 'restart', restarts: 1, delayMs: HELPER_RESTART_WAITS_MS[0] });
  assert.equal(afterHelperEnded(3, HEALTHY_CALL_MS - 1).action, 'backup');
  assert.equal(afterHelperEnded(-5, 0).restarts, 1, 'a nonsense count is treated as none');
});

test('F4: a start that failed on the helper is told from one that failed on the microphone', () => {
  assert.equal(startFailedOnHelper(new LocalVoiceHelperError('The local voice helper answered 503 to /settings.')), true);
  assert.equal(startFailedOnHelper({ name: 'LocalVoiceHelperError', message: 'from another copy of the module' }), true);
  for (const name of ['NotAllowedError', 'NotFoundError', 'NotReadableError', 'OverconstrainedError', 'AbortError']) {
    const error = new Error('microphone');
    error.name = name;
    assert.equal(startFailedOnHelper(error), false, name);
  }
  assert.equal(startFailedOnHelper(new Error('anything else')), false);
  assert.equal(startFailedOnHelper(null), false);
  assert.equal(startFailedOnHelper('text'), false);
});

test('F6: the loudness gate gets a Trace line; the proper detector gets none', () => {
  assert.match(detectorNotice({ detector: 'loudness' }), /loudness/);
  assert.equal(detectorNotice({ detector: 'Silero VAD' }), null);
  assert.equal(detectorNotice({}), null);
});

// The session and the window cannot be loaded here (they need a browser and the
// microphone), so these read the source for the lines that use the decisions.
const session = readFileSync(new URL('../app/lib/localVoice.ts', import.meta.url), 'utf8');
const assistant = readFileSync(new URL('../app/components/JarvisAssistant.tsx', import.meta.url), 'utf8');
const helper = readFileSync(new URL('../scripts/local_voice.py', import.meta.url), 'utf8');

test('wiring: the session counts /mic and /speak answers and ends once', () => {
  assert.match(session, /this\.noteHelper\('\/mic', ok, status\)/);
  assert.match(session, /if \(path === '\/speak'\) this\.noteHelper\('\/speak', ok, status\)/);
  assert.match(session, /if \(this\.ended \|\| this\.status !== 'connected'\) return;/);
  assert.equal(session.match(/this\.options\.onEnded\(/g).length, 1, 'every ending goes through end()');
});

test('wiring: a helper that refuses the first two requests of a call fails the start as a helper fault', () => {
  assert.match(session, /await this\.post\('\/stop', \{\}, true\)/);
  assert.match(session, /await this\.post\('\/settings', \{[^\n]*\}, true\)/);
  assert.match(session, /throw new LocalVoiceHelperError\(/);
});

test('wiring: the window caps the restarts, skips the Jarvis voice after them, and tries the backup on a helper fault', () => {
  assert.match(assistant, /afterHelperEnded\(helperRestartsRef\.current,/);
  assert.match(assistant, /if \(!options\?\.skipLocal && await startLocal\(currentSettings, options\)\) return;/);
  const fault = assistant.indexOf('if (startFailedOnHelper(error)) {');
  assert.ok(fault > 0);
  assert.match(assistant.slice(fault, fault + 400), /return false;/);
  assert.match(assistant, /onNotice: \(message\) => traceVoice\(message, 'warn'\)/);
  assert.doesNotMatch(assistant, /startRef\.current\(settingsRef\.current, \{ suppressGreeting: true \}\), 600\)/, 'the uncapped 600 ms restart is gone');
});

test('wiring: the helper still names its detector in the status the session reads', () => {
  assert.match(helper, /"detector": DETECTOR\.kind/);
  assert.match(helper, /self\.kind = "loudness"/);
  assert.match(helper, /yield json\.dumps\(\{"type": "status", \*\*overall_status\(\)\}\)/);
});
