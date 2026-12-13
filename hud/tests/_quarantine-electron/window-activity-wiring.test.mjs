// The window show/hide signal is wired from the main process to the page, and Classic Rings uses it (A77).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { VISIBILITY_CHANNEL, VISIBILITY_QUERY } from '../electron/windowActivity.ts';

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('the bridge uses the channel names the main process sends on', () => {
  const preload = read('electron/preload.ts');
  assert.ok(preload.includes(`'${VISIBILITY_CHANNEL}'`));
  assert.ok(preload.includes(`'${VISIBILITY_QUERY}'`));
  const types = read('app/window-electron.d.ts');
  assert.ok(types.includes('onWindowVisibility?') && types.includes('getWindowVisibility?'));
});

test('the main window and the desktop windows are wired, and a page can ask', () => {
  const main = read('electron/main.ts');
  assert.equal(main.split('wireWindowVisibility(').length - 1, 2);
  assert.ok(main.includes('registerWindowVisibilityQuery('));
});

test('Classic Rings turns on the paced loop, with no loop of its own', () => {
  const src = read('app/components/JarvisAssistant.tsx');
  assert.ok(src.includes("pacedLoop(rotate, () => statusRef.current === 'idle')"));
  assert.ok(!src.includes('requestAnimationFrame(rotate)'));
});
