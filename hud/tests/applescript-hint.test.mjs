// A20 (A2 row 2): the AppleScript errors on record come back with a next step.
// The error lines are the ones in the local task log.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { appleScriptHint, appleScriptError } from '../app/lib/server/agent/appleScriptHint.ts';

test('a quit that the app answered with a question is not treated as a script fault', () => {
  const hint = appleScriptHint('30:34: execution error: PreForm got an error: User canceled. (-128)');
  assert.match(hint, /save changes/);
  assert.match(hint, /again will not help/);
});

test('the three script errors on record each get their own hint', () => {
  assert.match(appleScriptHint('80:85: execution error: Can’t make «class fvtg» of «class brow» 1 of application "Finder" into type alias. (-1700)'), /without "as …"/);
  assert.match(appleScriptHint('64:68: execution error: Finder got an error: Can’t get name of target of every Finder window. (-1728)'), /one item at a time/);
  assert.match(appleScriptHint('114:119: execution error: System Events got an error: Can’t set every line of process "Electron" to {}. (-10006)'), /rename the variable/);
});

test('an error with no known number is passed through unchanged', () => {
  const raw = '12:20: syntax error: Expected end of line but found identifier. (-2741)';
  assert.equal(appleScriptHint(raw), '');
  assert.equal(appleScriptError(raw, 1), raw);
  assert.equal(appleScriptError('', 3), 'osascript exited with code 3.');
});

test('the hint follows what osascript said, it does not replace it', () => {
  const raw = '30:34: execution error: PreForm got an error: User canceled. (-128)\n';
  const out = appleScriptError(raw, 1);
  assert.ok(out.startsWith(raw.trim() + ' '));
  assert.ok(out.length > raw.length + 40);
});

test('the AppleScript tool uses it, and the permission message still comes first', () => {
  const tool = fs.readFileSync(new URL('../app/lib/server/agent/moreTools.ts', import.meta.url), 'utf8');
  assert.match(tool, /needsAccess\s*\?[^:]+: appleScriptError\(r\.stderr, r\.exitCode\)/);
});
