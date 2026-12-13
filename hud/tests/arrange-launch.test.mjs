// A41: arranging windows launches an app that is not running instead of failing with launch_failed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { arrangeLaunchFailedDetail } from '../app/lib/server/skillsEngine/appWaits.ts';

const actions = readFileSync(new URL('../app/lib/server/skillsEngine/actions.ts', import.meta.url), 'utf8');

test('a failed start names the app and keeps the reason', () => {
  const d = arrangeLaunchFailedDetail('Discord', 'open -a failed: no such app');
  assert.match(d, /^Discord /);
  assert.match(d, /open -a failed: no such app/);
  assert.match(arrangeLaunchFailedDetail('Discord'), /^Discord was not open and could not be started/);
});

test('tile_windows starts both apps that are not running before arranging', () => {
  const step = actions.slice(actions.indexOf("case 'tile_windows'"), actions.indexOf("case 'move_to_display'"));
  assert.match(step, /ensureRunning\(ctx, left\)/);
  assert.match(step, /ensureRunning\(ctx, right\)/);
  const helper = actions.slice(actions.indexOf('async function ensureRunning'), actions.indexOf('async function moveToDisplay'));
  assert.match(helper, /launch\(app, 'default'\)/);
  assert.match(helper, /APP_START_WAIT_MS/);
  assert.match(helper, /arrangeLaunchFailedDetail\(app\.name/);
});
