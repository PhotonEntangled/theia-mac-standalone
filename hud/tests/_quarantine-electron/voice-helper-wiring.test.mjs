// A53: two pieces of main-process wiring that cannot be run outside Electron,
// checked by reading the source. These tests say the lines are there, not that
// the behaviour was seen in the app. Run with `npm test`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (file) => readFileSync(new URL(`../electron/${file}`, import.meta.url), 'utf8');

test('a local voice helper that cannot be launched is marked as given up', () => {
  const src = read('local-voice.ts');
  const start = src.indexOf("child.on('error'", src.indexOf('private spawnProcess'));
  const handler = src.slice(start, src.indexOf("child.on('exit'", start));
  assert.ok(start > 0 && handler.length > 0);
  assert.match(handler, /this\.gaveUp = true/);
  // info() only answers "unavailable" (the cue for the backup voice) once gaveUp is set.
  assert.match(src, /if \(!this\.gaveUp && !this\.stopped\) \{\s*return \{ available: false, starting: true/);
});

test('the main process hands the wake-word status to the window', () => {
  const src = read('main.ts');
  const start = src.indexOf('wakeWordService!.setCallbacks(');
  const call = src.slice(start, src.indexOf('let wakeWordWanted', start));
  assert.match(call, /\(status\) => \{[\s\S]*'hey-jarvis:status'[\s\S]*listening: status\.listening/);
});
