// A49: state files are written atomically, and a file that cannot be read is
// never mistaken for an empty one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DamagedStateFile,
  isPlainObject,
  isUnsafeKey,
  readJsonFile,
  writeJsonAtomic,
} from '../app/lib/server/jsonFile.ts';

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-jsonfile-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('a missing file reads as the fallback', (t) => {
  const file = path.join(tempDir(t), 'state.json');
  assert.deepEqual(readJsonFile(file, { fresh: true }), { fresh: true });
});

test('a file with nothing in it reads as the fallback', (t) => {
  const file = path.join(tempDir(t), 'state.json');
  fs.writeFileSync(file, '');
  assert.deepEqual(readJsonFile(file, []), []);
});

test('a cut-off file throws and is left exactly as it was', (t) => {
  const file = path.join(tempDir(t), 'state.json');
  const cutOff = '{"kevin":[{"id":"1","text":"likes te';
  fs.writeFileSync(file, cutOff);
  assert.throws(() => readJsonFile(file, {}), DamagedStateFile);
  assert.equal(fs.readFileSync(file, 'utf-8'), cutOff);
});

test('valid JSON of the wrong shape throws', (t) => {
  const file = path.join(tempDir(t), 'state.json');
  fs.writeFileSync(file, '[1,2,3]');
  assert.throws(() => readJsonFile(file, {}, isPlainObject), DamagedStateFile);
  fs.writeFileSync(file, 'null');
  assert.throws(() => readJsonFile(file, {}, isPlainObject), DamagedStateFile);
});

test('a write replaces the file and reads back, leaving no temp file', (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'state.json');
  writeJsonAtomic(file, { a: 1 });
  writeJsonAtomic(file, { a: 2, b: ['x'] });
  assert.deepEqual(readJsonFile(file, {}), { a: 2, b: ['x'] });
  assert.deepEqual(fs.readdirSync(dir), ['state.json']);
});

test('a write that fails leaves the old file intact and no temp file', (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'state.json');
  writeJsonAtomic(file, { keep: 'me' });
  const loop = {};
  loop.self = loop; // cannot be turned into JSON
  assert.throws(() => writeJsonAtomic(file, loop));
  assert.deepEqual(readJsonFile(file, {}), { keep: 'me' });

  // A target that cannot be renamed over (it is a folder with something in it).
  const blocked = path.join(dir, 'blocked.json');
  fs.mkdirSync(blocked);
  fs.writeFileSync(path.join(blocked, 'inside'), 'x');
  assert.throws(() => writeJsonAtomic(blocked, { a: 1 }));
  assert.deepEqual(fs.readdirSync(dir).sort(), ['blocked.json', 'state.json']);
});

test('the requested file mode is applied, and an existing mode is kept', { skip: process.platform === 'win32' }, (t) => {
  const file = path.join(tempDir(t), 'secret.json');
  writeJsonAtomic(file, { token: 't' }, { mode: 0o600 });
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  writeJsonAtomic(file, { token: 'u' });
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('prototype keys are flagged as unsafe account ids', () => {
  assert.equal(isUnsafeKey('__proto__'), true);
  assert.equal(isUnsafeKey('constructor'), true);
  assert.equal(isUnsafeKey('prototype'), true);
  assert.equal(isUnsafeKey('default'), false);
  assert.equal(isUnsafeKey('kevin'), false);
});
