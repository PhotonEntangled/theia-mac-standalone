import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  applyRealtimeEvent, emptySignals, phaseLabel, phaseOf, phaseReadout, settlePhase, shownPhase,
  toolEnded, toolStarted, PHASE_HOLD_MS,
} from '../app/lib/callPhase.ts';

test('with nothing happening Jarvis is listening', () => {
  assert.equal(phaseOf(emptySignals()), 'listening');
  assert.equal(phaseOf(null), 'listening');
});

test('a reply being worked out is thinking; audio coming out is speaking', () => {
  assert.equal(phaseOf({ playing: false, replying: true }), 'thinking');
  assert.equal(phaseOf({ playing: true, replying: false }), 'speaking');
  // One sentence is out loud while the next is being written.
  assert.equal(phaseOf({ playing: true, replying: true }), 'speaking');
});

test('a cloud-voice turn goes listening, thinking, speaking, listening', () => {
  let s = emptySignals();
  const seen = [];
  for (const type of [
    'input_audio_buffer.speech_stopped',
    'response.created',
    'output_audio_buffer.started',
    'response.done',                 // the words are written but still being said
    'output_audio_buffer.stopped',
  ]) {
    s = applyRealtimeEvent(s, type);
    seen.push(phaseOf(s));
  }
  assert.deepEqual(seen, ['listening', 'thinking', 'speaking', 'speaking', 'listening']);
});

test('being talked over stops the speaking state', () => {
  let s = applyRealtimeEvent(applyRealtimeEvent(emptySignals(), 'response.created'), 'output_audio_buffer.started');
  s = applyRealtimeEvent(s, 'output_audio_buffer.cleared');
  s = applyRealtimeEvent(s, 'response.done');
  assert.equal(phaseOf(s), 'listening');
});

test('an event that says nothing about the phase changes nothing', () => {
  const s = emptySignals();
  assert.equal(applyRealtimeEvent(s, 'response.output_audio_transcript.done'), s);
  assert.equal(applyRealtimeEvent(s, 'session.updated'), s);
});

test('a tool running between two replies still counts as thinking', () => {
  let s = applyRealtimeEvent(emptySignals(), 'response.created');
  s = toolStarted(s);
  s = applyRealtimeEvent(s, 'response.done');
  assert.equal(phaseOf(s), 'thinking');
  s = toolEnded(s);
  assert.equal(phaseOf(s), 'listening');
  assert.equal(toolEnded(s).working, 0); // never below zero
});

test('moving towards speaking shows at once', () => {
  let shown = shownPhase();
  shown = settlePhase(shown, 'thinking', 0);
  assert.equal(shown.phase, 'thinking');
  shown = settlePhase(shown, 'speaking', 10);
  assert.equal(shown.phase, 'speaking');
});

test('a short gap between sentences does not flicker back', () => {
  let shown = shownPhase('speaking');
  shown = settlePhase(shown, 'thinking', 1000);
  assert.equal(shown.phase, 'speaking');
  shown = settlePhase(shown, 'thinking', 1000 + PHASE_HOLD_MS - 1);
  assert.equal(shown.phase, 'speaking');
  shown = settlePhase(shown, 'speaking', 1000 + PHASE_HOLD_MS + 50); // the next sentence started
  assert.equal(shown.phase, 'speaking');
  assert.equal(shown.pending, null);
});

test('a gap that lasts is shown', () => {
  let shown = shownPhase('speaking');
  shown = settlePhase(shown, 'listening', 1000);
  shown = settlePhase(shown, 'listening', 1000 + PHASE_HOLD_MS);
  assert.equal(shown.phase, 'listening');
});

test('the hold restarts when what is seen changes', () => {
  let shown = shownPhase('speaking');
  shown = settlePhase(shown, 'thinking', 0);
  shown = settlePhase(shown, 'listening', PHASE_HOLD_MS - 10);
  shown = settlePhase(shown, 'listening', PHASE_HOLD_MS + 10);
  assert.equal(shown.phase, 'speaking');
  shown = settlePhase(shown, 'listening', PHASE_HOLD_MS * 2);
  assert.equal(shown.phase, 'listening');
});

test('nothing changing gives the same object back, so the screen is not redrawn', () => {
  const shown = shownPhase('thinking');
  assert.equal(settlePhase(shown, 'thinking', 5), shown);
});

test('the words: three states, and muted is said plainly instead of "Listening"', () => {
  assert.equal(phaseLabel('listening', false), 'Listening');
  assert.equal(phaseLabel('thinking', false), 'Thinking');
  assert.equal(phaseLabel('speaking', false), 'Speaking');
  assert.equal(phaseLabel('listening', true), 'Muted');
  // Muted does not hide that he is still answering.
  assert.equal(phaseLabel('speaking', true), 'Speaking');
  assert.match(phaseReadout('listening', true), /muted/i);
  assert.match(phaseReadout('thinking', false), /^Thinking/);
  assert.match(phaseReadout('speaking', false), /^Speaking/);
});

test('the styles for the core ring and the muted badge exist', () => {
  const css = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
  for (const rule of ['.jv-core-phase[data-phase="thinking"]', '.jv-core-phase[data-phase="speaking"]', '.jv-muted-badge {']) {
    assert.ok(css.includes(rule), rule);
  }
});

// Passes in the working folder. Marked todo because the two files it reads are
// not in the A114 commit: they also hold the owner's uncommitted work, and
// staging only this task's lines was refused. Remove the todo once they are committed.
test('the home screen and both voices are wired to it', { todo: 'JarvisAssistant.tsx and localVoice.ts are not committed yet' }, () => {
  const home = readFileSync(new URL('../app/components/JarvisAssistant.tsx', import.meta.url), 'utf8');
  assert.ok(home.includes('phaseLabel(callPhase, micMuted)'));
  assert.ok(home.includes('phaseReadout(callPhase, micMuted)'));
  assert.ok(home.includes('className="jv-core-phase" data-phase={callPhase}'));
  assert.ok(home.includes('jv-muted-badge'));
  assert.ok(home.includes('applyRealtimeEvent(cloudSignalsRef.current, type)'));
  assert.ok(home.includes('localVoiceRef.current.signals()'));
  assert.ok(!home.includes("'Listening · tap to end'"));
  const local = readFileSync(new URL('../app/lib/localVoice.ts', import.meta.url), 'utf8');
  assert.ok(local.includes('signals(): { playing: boolean; replying: boolean }'));
});
