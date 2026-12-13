// A57: an agent task is authorized for its whole life but holds the screen only for a
// computer-use step, and a request that finds the gate taken waits before it is told "busy".
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BUSY_WAIT_MS, acquireScreen, cancel, decide, finishRun, gateState, isAuthorized, isRunning,
  releaseScreen, requestApproval, setGateRules, wasStopped,
} from '../app/lib/server/computerGate.ts';

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/** Starts a request and returns once it is on the prompt. */
async function ask(task, options) {
  const result = requestApproval(task, options);
  await tick();
  return { result, id: gateState().pending?.id };
}

async function approved(task, options) {
  const { result, id } = await ask(task, options);
  assert.ok(id, `"${task}" should be on the prompt`);
  assert.equal(decide(id, true), true);
  const gate = await result;
  assert.equal(gate.outcome, 'approved');
  return gate.id;
}

/** Leaves the gate empty for the next test. */
function reset() {
  for (let i = 0; i < 20 && cancel() !== 'nothing'; i += 1) {
    const { running } = gateState();
    if (running) finishRun(running.id);
  }
  assert.deepEqual(gateState(), { pending: null, running: null });
}

test('the wait before "busy" is about twenty seconds', () => {
  assert.ok(BUSY_WAIT_MS >= 15_000 && BUSY_WAIT_MS <= 30_000);
});

test('every agent task still has to be authorized on the prompt', async () => {
  const { result, id } = await ask('tidy the desktop', { kind: 'agent' });
  assert.equal(gateState().pending.task, 'tidy the desktop');
  assert.equal(gateState().pending.kind, 'agent');
  assert.equal(isAuthorized(id), false);
  decide(id, false);
  assert.equal((await result).outcome, 'declined');
  assert.equal(isAuthorized(id), false);
  assert.equal(await acquireScreen(id, { waitMs: 0 }), false);
  reset();
});

test('an authorized agent task does not hold the screen', async () => {
  const id = await approved('first task', { kind: 'agent' });
  assert.equal(isAuthorized(id), true);
  assert.equal(isRunning(id), false);
  // It still shows on the Stop bar, so it can be stopped.
  assert.equal(gateState().running.id, id);
  assert.equal(gateState().running.kind, 'agent');
  finishRun(id);
  reset();
});

test('a second agent task is asked about at once while the first works, and a third too', async () => {
  const first = await approved('first task', { kind: 'agent' });
  const second = await ask('second task', { kind: 'agent', waitMs: 0 });
  assert.equal(gateState().pending?.task, 'second task');
  decide(second.id, true);
  assert.equal((await second.result).outcome, 'approved');
  const third = await approved('third task', { kind: 'agent', waitMs: 0 });
  assert.equal(isAuthorized(first) && isAuthorized(second.id) && isAuthorized(third), true);
  for (const id of [first, second.id, third]) finishRun(id);
  reset();
});

test('the screen is held only for the step, one task at a time', async () => {
  const a = await approved('task a', { kind: 'agent' });
  const b = await approved('task b', { kind: 'agent' });
  assert.equal(await acquireScreen(a), true);
  assert.equal(isRunning(a), true);
  assert.equal(await acquireScreen(b, { waitMs: 0 }), false);
  releaseScreen(a);
  assert.equal(isRunning(a), false);
  assert.equal(isAuthorized(a), true);
  assert.equal(await acquireScreen(b, { waitMs: 0 }), true);
  releaseScreen(b);
  for (const id of [a, b]) finishRun(id);
  reset();
});

test('a step waits for the screen and gets it when the other step ends', async () => {
  const a = await approved('task a', { kind: 'agent' });
  const b = await approved('task b', { kind: 'agent' });
  assert.equal(await acquireScreen(a), true);
  let got = null;
  const waiting = acquireScreen(b, { waitMs: 5000 }).then((ok) => { got = ok; });
  await tick(50);
  assert.equal(got, null);
  releaseScreen(a);
  await waiting;
  assert.equal(got, true);
  assert.equal(isRunning(b), true);
  for (const id of [a, b]) finishRun(id);
  reset();
});

test('a step that cannot get the screen in time is told so, and a cancelled one stops waiting', async () => {
  const a = await approved('task a', { kind: 'agent' });
  const b = await approved('task b', { kind: 'agent' });
  assert.equal(await acquireScreen(a), true);
  const started = Date.now();
  assert.equal(await acquireScreen(b, { waitMs: 300 }), false);
  assert.ok(Date.now() - started >= 250);
  const controller = new AbortController();
  const waiting = acquireScreen(b, { waitMs: 60_000, signal: controller.signal });
  controller.abort();
  assert.equal(await waiting, false);
  assert.equal(isRunning(a), true);
  for (const id of [a, b]) finishRun(id);
  reset();
});

test('a request waits for the prompt instead of failing, and is busy only after the wait', async () => {
  const first = await ask('first', { kind: 'agent' });
  const second = requestApproval('second', { kind: 'agent', waitMs: 5000 });
  await tick(50);
  assert.equal(gateState().pending.task, 'first');
  decide(first.id, true);
  const firstId = (await first.result).id;
  await tick(400);
  assert.equal(gateState().pending?.task, 'second');
  decide(gateState().pending.id, false);
  assert.equal((await second).outcome, 'declined');

  const blocker = await ask('blocker', { kind: 'agent' });
  assert.equal((await requestApproval('late', { kind: 'agent', waitMs: 200 })).outcome, 'busy');
  decide(blocker.id, false);
  await blocker.result;
  finishRun(firstId);
  reset();
});

test('computer use by voice takes the screen with its approval, and waits for a step to end', async () => {
  const agent = await approved('agent task', { kind: 'agent' });
  // The agent task is working but not on the screen: voice is asked about at once.
  const voice = await approved('click the button', { kind: 'computer', waitMs: 0 });
  assert.equal(isRunning(voice), true);
  assert.equal(await acquireScreen(agent, { waitMs: 0 }), false);
  finishRun(voice);
  assert.equal(await acquireScreen(agent, { waitMs: 0 }), true);
  // While the step holds the screen, voice is not put on the prompt.
  assert.equal((await requestApproval('another click', { kind: 'computer', waitMs: 200 })).outcome, 'busy');
  assert.equal(gateState().pending, null);
  finishRun(agent);
  reset();
});

test('Stop ends the step on the screen, or else the oldest agent task', async () => {
  let stoppedA = 0;
  let stoppedB = 0;
  const a = await approved('task a', { kind: 'agent', onStop: () => { stoppedA += 1; } });
  const b = await approved('task b', { kind: 'agent', onStop: () => { stoppedB += 1; } });
  assert.equal(await acquireScreen(b), true);
  assert.equal(gateState().running.id, b);
  assert.equal(cancel(), 'stopped');
  assert.equal(wasStopped(b), true);
  assert.deepEqual([stoppedA, stoppedB], [0, 1]);
  finishRun(b);
  assert.equal(gateState().running.id, a);
  assert.equal(cancel(), 'stopped');
  assert.deepEqual([stoppedA, stoppedB], [1, 1]);
  assert.equal(isAuthorized(a), false);
  assert.equal(cancel(), 'nothing');
  reset();
});

test('a finished task is no longer authorized and frees the screen', async () => {
  const a = await approved('task a', { kind: 'agent' });
  assert.equal(await acquireScreen(a), true);
  finishRun(a);
  assert.equal(isAuthorized(a), false);
  assert.equal(isRunning(a), false);
  assert.equal(await acquireScreen(a, { waitMs: 0 }), false);
  assert.deepEqual(gateState(), { pending: null, running: null });
});

test('a request cancelled before it is asked about never reaches the prompt', async () => {
  const controller = new AbortController();
  controller.abort();
  assert.equal((await requestApproval('never', { kind: 'agent', signal: controller.signal })).outcome, 'aborted');
  assert.equal(gateState().pending, null);
});

// Full-Auto and Always allow: the gate asks its rules, and with none everything is asked about.
test('a kind the user chose not to be asked about starts with no prompt, and still shows on the Stop bar', async () => {
  const remembered = [];
  const allowed = new Set();
  setGateRules({ allowed: (kind) => allowed.has(kind), remember: (kind) => { remembered.push(kind); allowed.add(kind); } });
  try {
    // Nothing chosen yet: it asks. Always allow on that prompt is remembered for the kind on screen.
    const first = await ask('tidy the desktop', { kind: 'agent' });
    assert.ok(first.id);
    assert.equal(decide(first.id, true, true), true);
    const one = await first.result;
    assert.equal(one.outcome, 'approved');
    assert.deepEqual(remembered, ['agent']);
    finishRun(one.id);

    // From then on an agent task starts at once.
    const two = await requestApproval('sort the downloads', { kind: 'agent' });
    assert.equal(two.outcome, 'approved');
    assert.equal(gateState().pending, null);
    assert.equal(isAuthorized(two.id), true);
    assert.equal(gateState().running.id, two.id);
    finishRun(two.id);

    // Another kind still asks, and a refusal with Always allow remembers nothing.
    const mouse = await ask('click the button', { kind: 'computer' });
    assert.ok(mouse.id);
    decide(mouse.id, false, true);
    assert.equal((await mouse.result).outcome, 'declined');
    assert.deepEqual(remembered, ['agent']);

    // Chosen for the mouse and keyboard too: it takes the screen with no prompt, and Stop still ends it.
    allowed.add('computer');
    let stopped = false;
    const three = await requestApproval('click the button', { kind: 'computer', onStop: () => { stopped = true; } });
    assert.equal(three.outcome, 'approved');
    assert.equal(isRunning(three.id), true);
    assert.equal(cancel(), 'stopped');
    assert.equal(stopped, true);
    finishRun(three.id);
  } finally {
    setGateRules(null);
    reset();
  }
});

test('with no rules handed over, everything is asked about', async () => {
  setGateRules(null);
  const { result, id } = await ask('anything', { kind: 'agent' });
  assert.ok(id);
  decide(id, false);
  assert.equal((await result).outcome, 'declined');
  reset();
});
