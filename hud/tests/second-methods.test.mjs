// A61 (the concrete form of A23): every single-method capability has a second, command-based method.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { validateSkill } from '../app/lib/skillsEngine/types.ts';
import {
  MAC_APP_WINDOWS,
  MAC_QUIT_BY_EVENT,
  openUrlAlternate,
  setVolumeAlternate,
} from '../app/lib/server/skillsEngine/alternates.ts';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const builtins = read('../app/lib/server/skillsEngine/builtins.ts');
const actions = read('../app/lib/server/skillsEngine/actions.ts');

// The list is plain data, so it can be read without the app's import alias.
const rawText = builtins.slice(builtins.indexOf('const RAW = ') + 'const RAW = '.length, builtins.indexOf('\n];') + 2);
const RAW = new Function(`return ${rawText}`)();
const skills = RAW.map((raw) => validateSkill(raw, 'builtin'));

test('every built-in skill, old and new, passes validation', () => {
  assert.equal(RAW.length, 15);
  RAW.forEach((raw, i) => assert.ok(skills[i], `${raw.slug} is invalid`));
  assert.equal(new Set(RAW.map((r) => r.slug)).size, RAW.length);
});

test('the five capabilities named in A61 have two methods on macOS, the first one unchanged and first', () => {
  for (const [capability, first, second] of [
    ['close_app', 'close_app.graceful', 'close_app.apple_event'],
    ['arrange_windows', 'arrange_windows.side_by_side', 'arrange_windows.app_scripting'],
    ['switch_monitor', 'switch_monitor.move_window', 'switch_monitor.app_scripting'],
    ['open_url', 'open_url.default_browser', 'open_url.open_location'],
    ['set_volume', 'set_volume.system', 'set_volume.second_tool'],
  ]) {
    const mine = skills.filter((s) => s.capability === capability && s.platforms.includes('darwin'));
    assert.deepEqual(mine.map((s) => s.slug), [first, second]);
    assert.ok(mine[0].steps.every((s) => s.via === undefined), `${first} must keep its first route`);
    assert.equal(mine[1].steps.filter((s) => s.via === 'alternate').length, 1);
    assert.deepEqual(mine[1].verification, mine[0].verification);
    assert.deepEqual(mine[1].parameters, mine[0].parameters);
  }
});

test('a second method is only offered on a system that has one', () => {
  const on = (slug) => skills.find((s) => s.slug === slug).platforms;
  assert.deepEqual(on('close_app.apple_event'), ['darwin']);
  assert.deepEqual(on('arrange_windows.app_scripting'), ['darwin']);
  assert.deepEqual(on('switch_monitor.app_scripting'), ['darwin']);
  assert.deepEqual(on('open_url.open_location'), ['darwin', 'win32', 'linux']);
  assert.deepEqual(on('set_volume.second_tool'), ['darwin', 'linux']);
  assert.equal(setVolumeAlternate('win32', 30), null);
});

test('a step with an unknown route is refused; one with none is accepted as before', () => {
  const base = RAW.find((r) => r.slug === 'set_volume.system');
  const withVia = (via) => validateSkill({ ...base, steps: [{ tool: 'set_volume', param: 'level', via }] }, 'builtin');
  assert.ok(withVia('alternate'));
  assert.ok(withVia('default'));
  assert.equal(withVia('screen'), null);
  assert.equal(validateSkill({ ...base, steps: [{ tool: 'set_volume', param: 'level', extra: 1 }] }, 'builtin'), null);
});

test('values reach the commands as arguments, never inside script text', () => {
  const url = 'https://example.com/a?b=1&c="x"';
  for (const platform of ['darwin', 'win32', 'linux']) {
    const cmd = openUrlAlternate(platform, url);
    assert.equal(cmd.args.at(-1), url);
    assert.ok(cmd.args.slice(0, -1).every((a) => !a.includes('example.com')));
  }
  assert.equal(openUrlAlternate('darwin', 'file:///etc/passwd'), null);
  assert.equal(openUrlAlternate('win32', 'javascript:alert(1)'), null);
  assert.deepEqual(setVolumeAlternate('linux', 30).args, ['set-volume', '@DEFAULT_AUDIO_SINK@', '30%']);
  assert.equal(setVolumeAlternate('darwin', 250).args.at(-1), '100');
  assert.equal(setVolumeAlternate('darwin', -4).args.at(-1), '0');
  assert.equal(setVolumeAlternate('darwin', Number.NaN), null);
});

test('each action takes the second route when the step asks for it', () => {
  const fn = (name, next) => actions.slice(actions.indexOf(`async function ${name}(`), actions.indexOf(`async function ${next}(`));
  assert.match(fn('quit', 'tile'), /via === 'alternate'[\s\S]*MAC_QUIT_BY_EVENT/);
  assert.match(fn('tile', 'ensureRunning'), /via === 'alternate'[\s\S]*MAC_APP_WINDOWS, \['tile'/);
  assert.match(fn('moveToDisplay', 'openUrl'), /via === 'alternate'[\s\S]*MAC_APP_WINDOWS, \['move'/);
  assert.match(fn('openUrl', 'searchFiles'), /via === 'alternate'[\s\S]*openUrlAlternate/);
  assert.match(fn('setVolume', 'runStep'), /via === 'alternate'[\s\S]*setVolumeAlternate/);
  const steps = actions.slice(actions.indexOf('export async function runStep'));
  for (const call of ['quit(appParam(ctx, step.param), step.via)', 'tile(left, right, step.via)', "'next'), step.via)", 'openUrl(String(ctx.params.url), step.via)', 'setVolume(Number(ctx.params.level), step.via)']) {
    assert.ok(steps.includes(call), call);
  }
  // Both tile calls (straight away, and the retry after a launch) pass it on.
  assert.equal(steps.split('tile(left, right, step.via)').length - 1, 2);
});

// Real runs of the two scripts, on macOS only, in ways that change nothing:
// an identifier that belongs to no app cannot be running, so nothing is quit
// or moved.
const NOBODY = 'com.jarvis.test.no-such-app';
const mac = process.platform === 'darwin';

test('the quit script answers not_running and starts nothing', { skip: !mac }, () => {
  const out = execFileSync('/usr/bin/osascript', ['-e', MAC_QUIT_BY_EVENT, NOBODY], { encoding: 'utf8', timeout: 20_000 });
  assert.equal(out.trim(), 'not_running');
});

test('the window script reads the displays and stops at an app that is not running', { skip: !mac }, () => {
  for (const args of [['tile', NOBODY, NOBODY], ['move', NOBODY, 'next']]) {
    assert.throws(
      () => execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', MAC_APP_WINDOWS, ...args], { encoding: 'utf8', timeout: 20_000, stdio: 'pipe' }),
      (e) => /not running: com\.jarvis\.test\.no-such-app/.test(String(e.stderr)),
    );
  }
});
