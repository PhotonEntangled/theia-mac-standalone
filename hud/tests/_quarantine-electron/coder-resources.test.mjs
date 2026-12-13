import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { coderResource, addCoderResources, engineFiles, missingEngineFiles, resourcesDirOf } =
  require('../electron-scripts/coder-resources.js');

test('each target copies its own platform folder to Resources/coder', () => {
  assert.deepEqual(coderResource('mac'), { from: 'vendor/coder/darwin-${arch}', to: 'coder' });
  assert.deepEqual(coderResource('win'), { from: 'vendor/coder/win32-${arch}', to: 'coder' });
  assert.deepEqual(coderResource('linux'), { from: 'vendor/coder/linux-${arch}', to: 'coder' });
  assert.throws(() => coderResource('bsd'));
});

test('the entry is appended once and existing resources are kept', () => {
  const existing = { from: 'scripts/dist', to: 'scripts/dist' };
  const config = { mac: { extraResources: [existing] }, win: {} };
  addCoderResources(config);
  addCoderResources(config);
  assert.deepEqual(config.mac.extraResources, [existing, coderResource('mac')]);
  assert.deepEqual(config.win.extraResources, [coderResource('win')]);
  assert.deepEqual(config.linux.extraResources, [coderResource('linux')]);
});

test('the real builder config carries the engine for all three targets', () => {
  const log = console.log;
  console.log = () => {};
  let config;
  try {
    config = require('../electron-scripts/builder-config.js');
  } finally {
    console.log = log;
  }
  for (const target of ['mac', 'win', 'linux']) {
    const hits = config[target].extraResources.filter((item) => item.to === 'coder');
    assert.equal(hits.length, 1, target);
    assert.deepEqual(hits[0], coderResource(target));
    // The compiled helpers that were there before are still there.
    assert.ok(config[target].extraResources.some((item) => item.from === 'scripts/dist'), target);
  }
});

test('engine file names per platform', () => {
  assert.deepEqual(engineFiles('darwin'), ['jarvis-coder', 'codex-code-mode-host']);
  assert.deepEqual(engineFiles('win32'), ['jarvis-coder.exe', 'codex-code-mode-host.exe']);
});

test('a packed app with no engine, half an engine, an empty file and a whole engine', () => {
  const resources = fs.mkdtempSync(path.join(os.tmpdir(), 'coder-res-'));
  try {
    assert.deepEqual(missingEngineFiles(resources, 'darwin'), ['jarvis-coder', 'codex-code-mode-host']);
    fs.mkdirSync(path.join(resources, 'coder'));
    fs.writeFileSync(path.join(resources, 'coder', 'jarvis-coder'), 'x');
    assert.deepEqual(missingEngineFiles(resources, 'darwin'), ['codex-code-mode-host']);
    fs.writeFileSync(path.join(resources, 'coder', 'codex-code-mode-host'), '');
    assert.deepEqual(missingEngineFiles(resources, 'darwin'), ['codex-code-mode-host']);
    fs.writeFileSync(path.join(resources, 'coder', 'codex-code-mode-host'), 'x');
    assert.deepEqual(missingEngineFiles(resources, 'darwin'), []);
    // The Mac names do not satisfy a Windows build.
    assert.deepEqual(missingEngineFiles(resources, 'win32'), ['jarvis-coder.exe', 'codex-code-mode-host.exe']);
  } finally {
    fs.rmSync(resources, { recursive: true, force: true });
  }
});

test('where a packed app keeps its resources', () => {
  assert.equal(resourcesDirOf('/out/mac-arm64', 'darwin', 'Jarvis'), path.join('/out/mac-arm64', 'Jarvis.app', 'Contents', 'Resources'));
  assert.equal(resourcesDirOf('/out/win-unpacked', 'win32', 'Jarvis'), path.join('/out/win-unpacked', 'resources'));
});
