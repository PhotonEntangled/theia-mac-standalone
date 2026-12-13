// A102: the microphone is asked for when it is needed, once, and never at launch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMicAccess } from '../electron/mic-access.ts';

/** A stand-in for the system: records how often the prompt was raised. */
function fakeSystem({ platform = 'darwin', status = 'not-determined', answer = true } = {}) {
  const system = {
    platform,
    asked: 0,
    current: status,
    release: null,
    getMediaAccessStatus() {
      return system.current;
    },
    askForMediaAccess() {
      system.asked += 1;
      return new Promise((resolve, reject) => {
        system.release = () => {
          if (answer instanceof Error) return reject(answer);
          system.current = answer ? 'granted' : 'denied';
          resolve(answer);
        };
      });
    },
  };
  return system;
}

test('creating the gate and reading the status never raise the prompt', () => {
  const system = fakeSystem();
  const gate = createMicAccess(system);
  assert.equal(gate.status(), 'unknown');
  assert.equal(system.asked, 0);
});

test('the first ask raises the prompt and reports the answer', async () => {
  const system = fakeSystem({ answer: true });
  const gate = createMicAccess(system);
  const pending = gate.ensure();
  system.release();
  assert.equal(await pending, 'granted');
  assert.equal(system.asked, 1);
  assert.equal(gate.status(), 'granted');
});

test('a refusal is reported as denied', async () => {
  const system = fakeSystem({ answer: false });
  const gate = createMicAccess(system);
  const pending = gate.ensure();
  system.release();
  assert.equal(await pending, 'denied');
});

test('two callers at once share one prompt', async () => {
  const system = fakeSystem({ answer: true });
  const gate = createMicAccess(system);
  const first = gate.ensure();
  const second = gate.ensure();
  assert.equal(system.asked, 1);
  system.release();
  assert.deepEqual(await Promise.all([first, second]), ['granted', 'granted']);
});

test('an answer already given is not asked for again', async () => {
  for (const [status, expected] of [
    ['granted', 'granted'],
    ['denied', 'denied'],
    ['restricted', 'denied'],
  ]) {
    const system = fakeSystem({ status });
    const gate = createMicAccess(system);
    assert.equal(await gate.ensure(), expected);
    assert.equal(system.asked, 0, status);
  }
});

test('off macOS nothing is asked and the microphone is left to answer for itself', async () => {
  const system = fakeSystem({ platform: 'win32', status: 'not-determined' });
  const gate = createMicAccess(system);
  assert.equal(await gate.ensure(), 'unknown');
  assert.equal(gate.status(), 'unknown');
  assert.equal(system.asked, 0);
});

test('a prompt that fails does not block the call, and can be tried again', async () => {
  const system = fakeSystem({ answer: new Error('no prompt') });
  const gate = createMicAccess(system);
  const pending = gate.ensure();
  system.release();
  assert.equal(await pending, 'unknown');
  const again = gate.ensure();
  assert.equal(system.asked, 2);
  system.release();
  assert.equal(await again, 'unknown');
});
