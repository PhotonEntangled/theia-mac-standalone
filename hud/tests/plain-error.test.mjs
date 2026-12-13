// Plain-language errors with a next step, and toasts that can carry a button (A117).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DEFAULT_TOAST_MS, looksPlain, plainError, plainMessage, rawErrorText, taskFailureToast, toastDuration } from '../app/lib/plainError.ts';

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('a dropped connection says to check the internet and offers Try again, with the raw text kept for Details', () => {
  const p = plainError(new TypeError('Failed to fetch'), { service: 'Home Assistant' });
  assert.equal(p.cause, 'offline');
  assert.match(p.message, /could not reach Home Assistant/);
  assert.match(p.message, /Check your internet connection/);
  assert.deepEqual(p.action, { kind: 'retry', label: 'Try again' });
  assert.equal(p.details, 'Failed to fetch');
  assert.doesNotMatch(p.message, /fetch/i);
});

test('a status code never reaches the message; it is kept in Details', () => {
  for (const [input, cause] of [['HTTP 502', 'service'], [503, 'service'], [{ status: 500 }, 'service'], ['Jarvis could not reply (HTTP 502).', 'service'], [404, 'not-found'], [429, 'busy'], [504, 'timeout']]) {
    const p = plainError(input);
    assert.equal(p.cause, cause, JSON.stringify(input));
    assert.doesNotMatch(p.message, /\d{3}|HTTP/, p.message);
    assert.match(p.details, /\d{3}/);
    assert.ok(p.action, 'has a next step');
  }
  const given = plainError('Bad Gateway', { status: 502 });
  assert.equal(given.cause, 'service');
  assert.equal(given.details, 'Bad Gateway · HTTP 502');
});

test('an expired sign-in asks to sign in again; a plan limit points at Settings', () => {
  assert.deepEqual(plainError(401).action, { kind: 'sign-in', label: 'Sign in again' });
  assert.equal(plainError(new Error('JWT expired')).cause, 'signed-out');
  assert.deepEqual(plainError({ status: 402, error: 'quota' }).action, { kind: 'settings', label: 'Open Settings' });
});

test('timeouts, permissions and missing things each get their own words', () => {
  assert.equal(plainError(new Error('The operation was aborted')).cause, 'timeout');
  assert.equal(plainError('ETIMEDOUT').cause, 'timeout');
  assert.equal(plainError('NotAllowedError: Permission denied').cause, 'permission');
  assert.equal(plainError('ENOENT: no such file or directory').cause, 'not-found');
});

test('a sentence already written for a person is kept as it is, with nothing to hide behind Details', () => {
  const p = plainError('Your voice minutes could not be confirmed.');
  assert.equal(p.cause, 'plain');
  assert.equal(p.message, 'Your voice minutes could not be confirmed.');
  assert.equal(p.details, '');
  assert.equal(plainError('The printer is busy with another job').cause, 'busy');
  assert.equal(looksPlain('He stopped because the page never loaded'), true);
  for (const dev of ['TypeError: x is undefined', 'Check the log for [Bambu] lines.', 'Set JARVIS_SUPABASE_URL before launching.', 'Blocked by WebRTC (UDP) firewall', 'spawn python ENOENT', 'Unexpected token < in JSON']) {
    assert.equal(looksPlain(dev), false, dev);
  }
});

test('anything else gets the general message, never the raw text, and never throws', () => {
  for (const odd of [undefined, null, '', {}, [], Symbol.iterator, new Error(''), 'x9!{', 'Wake word: porcupine init failed rc=-3']) {
    const p = plainError(odd);
    assert.ok(p.message.length > 10);
    assert.ok(p.action);
    if (p.details) assert.ok(!p.message.includes(p.details));
  }
  assert.equal(plainError('x9!{').cause, 'unknown');
  assert.match(plainMessage('x9!{'), /Something went wrong\. Try again/);
});

test('"what" names the thing that was being tried', () => {
  assert.match(plainMessage(500, { what: 'load the map', service: 'the map service' }), /^Jarvis could not load the map\. The map service had a problem/);
});

test('an unconfigured build is told to reinstall, not to set an environment variable', () => {
  const p = plainError('Set JARVIS_SUPABASE_URL and JARVIS_SUPABASE_PUBLISHABLE_KEY before launching.');
  assert.equal(p.cause, 'setup');
  assert.doesNotMatch(p.message, /SUPABASE|_KEY/);
  assert.equal(p.action, null);
});

test('raw text is found in the shapes servers and catch blocks give', () => {
  assert.equal(rawErrorText({ error: { message: 'deep' } }), 'deep');
  assert.equal(rawErrorText({ error: 'flat' }), 'flat');
  assert.equal(rawErrorText(new Error('boom')), 'boom');
  assert.equal(rawErrorText(418), 'HTTP 418');
});

test('agent and computer-control failures get an on-screen title and a plain message', () => {
  const a = taskFailureToast('agent', 'Failed to fetch');
  assert.equal(a.title, 'Task did not start');
  assert.match(a.plain.message, /could not reach the Jarvis agent/);
  assert.equal(taskFailureToast('computer', 'boom {').title, 'Computer control stopped');
});

test('a toast with a button stays until dismissed; one without keeps the 6 s default; a given time wins', () => {
  assert.equal(toastDuration(undefined, true), 0);
  assert.equal(toastDuration(undefined, false), DEFAULT_TOAST_MS);
  assert.equal(DEFAULT_TOAST_MS, 6000);
  assert.equal(toastDuration(4000, true), 4000);
  assert.equal(toastDuration(0, false), 0);
});

test('the toast layer draws the button, the Details link and a close mark on a toast that stays', () => {
  const layer = read('app/components/NotificationLayer.tsx');
  assert.match(layer, /n\.action\.label/);
  assert.match(layer, /'Hide details' : 'Details'/);
  assert.match(layer, /n\.duration === 0 &&/);
  assert.doesNotMatch(layer, /<motion\.button/, 'a button cannot hold the action button');
  const bus = read('app/lib/notify.ts');
  assert.match(bus, /toastDuration\(duration, !!extras\.action\)/);
  assert.match(bus, /export function notifyError/);
});

test('the three texts named in the task are gone from what users are shown', () => {
  assert.doesNotMatch(read('app/components/pages/PrinterPage.tsx'), /Check the log for/);
  const gate = read('app/components/SignInGate.tsx');
  const at = gate.indexOf('JARVIS_SUPABASE_URL');
  assert.ok(at > 0 && gate.lastIndexOf("process.env.NODE_ENV === 'production' ?", at) > 0, 'the variable name is in the developer branch only');
  assert.match(gate, /Download Jarvis again from the official site/);
});

test('a task that cannot start is shown on screen as well as spoken', () => {
  const tools = read('app/lib/agent-tools.ts');
  assert.equal((tools.match(/notifyError\('Task did not start'/g) ?? []).length, 2);
});

// JarvisAssistant.tsx, functions.ts, CodingWidget.tsx and message/Thread.tsx hold the owner's
// uncommitted work, so this task's lines in them are not in the commit (see TASKS-app.md, A117).
test('wiring in the files that could not be committed: "Link error", the home readout, typed chat, the coding widget, computer control', { todo: 'owner commits those four files' }, () => {
  assert.doesNotMatch(read('app/components/JarvisAssistant.tsx'), /Link error/);
  assert.match(read('app/components/JarvisAssistant.tsx'), /plainError\(lastError/);
  assert.match(read('app/lib/functions.ts'), /notifyError\('Computer control did not finish'/);
  assert.match(read('app/components/HUD/widgets/CodingWidget.tsx'), /plainError\(session\.error\)/);
  assert.match(read('app/components/message/Thread.tsx'), /plainError\(item\.text\)/);
});
