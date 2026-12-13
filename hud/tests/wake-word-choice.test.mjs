// A103: the last first-run screen only promises the wake word when it is on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { wakeLine, readWakeWord, withWakeWord } from '../app/lib/wakeWordChoice.ts';

test('with the wake word off, the line does not tell the user to say "Jarvis"', () => {
  assert.equal(wakeLine(false), 'Tap the core to talk to him.');
  assert.ok(!/say/i.test(wakeLine(false)));
});

test('with the wake word on, the line says to say "Jarvis"', () => {
  assert.match(wakeLine(true), /^Say “Jarvis”/);
});

test('missing, empty or damaged settings read as off', () => {
  assert.equal(readWakeWord(null), false);
  assert.equal(readWakeWord(''), false);
  assert.equal(readWakeWord('{not json'), false);
  assert.equal(readWakeWord('[]'), false);
  assert.equal(readWakeWord('{"wakeWordEnabled":"yes"}'), false);
  assert.equal(readWakeWord('{"wakeWordEnabled":true}'), true);
});

test('a switch left alone saves nothing', () => {
  assert.equal(withWakeWord(null, false), null);
  assert.equal(withWakeWord('{"theme":"midnight"}', false), null);
  assert.equal(withWakeWord('{"wakeWordEnabled":true}', true), null);
});

test('switching it on keeps every other saved setting', () => {
  const saved = JSON.stringify({ theme: 'midnight', wakeWordSensitivity: 0.7, wakeWordEnabled: false });
  assert.deepEqual(JSON.parse(withWakeWord(saved, true)), {
    theme: 'midnight',
    wakeWordSensitivity: 0.7,
    wakeWordEnabled: true,
  });
});

test('switching it on with nothing saved writes only the choice', () => {
  assert.deepEqual(JSON.parse(withWakeWord(null, true)), { wakeWordEnabled: true });
  assert.deepEqual(JSON.parse(withWakeWord('{broken', true)), { wakeWordEnabled: true });
});

test('switching it off on a replay keeps the rest', () => {
  const saved = JSON.stringify({ theme: 'crimson', wakeWordEnabled: true });
  assert.deepEqual(JSON.parse(withWakeWord(saved, false)), { theme: 'crimson', wakeWordEnabled: false });
});
