// Drawing loops slow down when idle and stop when the window is out of sight (A77).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { CALM_FRAME_MS, frameDue, pacedLoop } from '../app/lib/windowActivity.ts';
import {
  VISIBILITY_CHANNEL, VISIBILITY_QUERY, registerWindowVisibilityQuery, windowIsVisible, wireWindowVisibility,
} from '../electron/windowActivity.ts';

// A display that ticks every 1000/60 ms, with a window that can be hidden.
function fakeDisplay() {
  let shown = true;
  let next = 1;
  let now = 0;
  const pending = new Map();
  const listeners = new Set();
  return {
    env: {
      request: (cb) => { const id = next++; pending.set(id, cb); return id; },
      cancel: (id) => { pending.delete(id); },
      shown: () => shown,
      onShown: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    },
    setShown(v) { shown = v; for (const fn of [...listeners]) fn(v); },
    run(frames) {
      for (let i = 0; i < frames; i++) {
        now += 1000 / 60;
        const due = [...pending.values()];
        pending.clear();
        for (const cb of due) cb(now);
      }
    },
    waiting: () => pending.size,
    listening: () => listeners.size,
  };
}

test('a busy loop draws every frame', () => {
  const d = fakeDisplay();
  let draws = 0;
  pacedLoop(() => { draws++; }, () => false, d.env);
  d.run(60);
  assert.equal(draws, 60);
});

test('a calm loop draws about 20 times a second, a third of the frames', () => {
  const d = fakeDisplay();
  let draws = 0;
  pacedLoop(() => { draws++; }, () => true, d.env);
  d.run(60);
  assert.equal(draws, 20);
  assert.equal(frameDue(true, 100, 100 - CALM_FRAME_MS + 1), false);
  assert.equal(frameDue(true, 100, 100 - CALM_FRAME_MS), true);
  assert.equal(frameDue(false, 100, 99), true);
});

test('the frame after a loop stops being calm is drawn at once', () => {
  const d = fakeDisplay();
  let calm = true;
  let draws = 0;
  pacedLoop(() => { draws++; }, () => calm, d.env);
  d.run(1);
  calm = false;
  d.run(3);
  assert.equal(draws, 4);
});

test('a hidden window draws nothing and asks for no frames; it picks up again when shown', () => {
  const d = fakeDisplay();
  let draws = 0;
  pacedLoop(() => { draws++; }, () => false, d.env);
  d.run(5);
  d.setShown(false);
  d.run(1);
  assert.equal(d.waiting(), 0);
  d.run(600);
  assert.equal(draws, 5);
  d.setShown(true);
  d.setShown(true);
  assert.equal(d.waiting(), 1);
  d.run(5);
  assert.equal(draws, 10);
});

test('a loop started while hidden waits for the window', () => {
  const d = fakeDisplay();
  d.setShown(false);
  let draws = 0;
  pacedLoop(() => { draws++; }, () => false, d.env);
  d.run(10);
  assert.equal(draws, 0);
  d.setShown(true);
  d.run(2);
  assert.equal(draws, 2);
});

test('stopping a loop cancels its frame and stops listening, shown or hidden', () => {
  const d = fakeDisplay();
  let draws = 0;
  const stop = pacedLoop(() => { draws++; }, () => false, d.env);
  d.run(2);
  stop();
  assert.equal(d.waiting(), 0);
  assert.equal(d.listening(), 0);
  d.setShown(false);
  d.setShown(true);
  d.run(5);
  assert.equal(draws, 2);
});

function fakeWindow() {
  const handlers = {};
  const sent = [];
  const win = {
    visible: true, minimized: false, destroyed: false,
    isDestroyed: () => win.destroyed,
    isVisible: () => win.visible,
    isMinimized: () => win.minimized,
    on: (event, fn) => { handlers[event] = fn; },
    webContents: { isDestroyed: () => win.destroyed, send: (channel, value) => sent.push([channel, value]) },
  };
  return { win, sent, emit: (event) => handlers[event]() };
}

test('the main process counts a window as seen only when shown and not minimised', () => {
  const { win } = fakeWindow();
  assert.equal(windowIsVisible(win), true);
  win.minimized = true;
  assert.equal(windowIsVisible(win), false);
  win.minimized = false; win.visible = false;
  assert.equal(windowIsVisible(win), false);
  win.visible = true; win.destroyed = true;
  assert.equal(windowIsVisible(win), false);
  assert.equal(windowIsVisible(null), false);
});

test('the page is told on minimise, restore, hide and show, once per change', () => {
  const { win, sent, emit } = fakeWindow();
  wireWindowVisibility(win);
  win.minimized = true; emit('minimize');
  win.minimized = false; emit('restore');
  emit('show');
  win.visible = false; emit('hide');
  win.visible = true; emit('show');
  assert.deepEqual(sent, [
    [VISIBILITY_CHANNEL, false], [VISIBILITY_CHANNEL, true], [VISIBILITY_CHANNEL, false], [VISIBILITY_CHANNEL, true],
  ]);
  win.destroyed = true; emit('hide');
  assert.equal(sent.length, 4);
});

test('a page can ask for the state of its own window', () => {
  const { win } = fakeWindow();
  let handler;
  registerWindowVisibilityQuery({ handle: (channel, fn) => { assert.equal(channel, VISIBILITY_QUERY); handler = fn; } },
    (sender) => (sender === 'mine' ? win : null));
  assert.equal(handler({ sender: 'mine' }), true);
  win.minimized = true;
  assert.equal(handler({ sender: 'mine' }), false);
  assert.equal(handler({ sender: 'other' }), false);
});

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

// The main-process, bridge and Classic Rings wiring is checked in window-activity-wiring.test.mjs.
test('the cores and the particles go through the shared signal', () => {
  for (const file of ['app/components/visualizers/VoiceCoreVisualizer.tsx', 'app/components/visualizers/coreKit.tsx']) {
    const src = read(file);
    assert.ok(src.includes('pacedLoop('), `${file} uses the paced loop`);
    assert.ok(!src.includes('requestAnimationFrame'), `${file} has no loop of its own`);
  }
  for (const file of ['app/lib/fx.ts', 'app/components/fx/ParticleLayer.tsx', 'app/components/HUD/widgets/SystemStatusWidget.tsx']) {
    assert.ok(!read(file).includes('document.hidden'), `${file} no longer reads document.hidden`);
  }
});
