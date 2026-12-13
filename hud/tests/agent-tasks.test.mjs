// The agent tracker: what it says about a coding or 3D model task.
import test from 'node:test';
import assert from 'node:assert/strict';
import { taskPhase, taskProgress, taskTitle } from '../app/lib/agentTasks.ts';

test('with no plan there is no percentage, only that work is going on', () => {
  assert.deepEqual(taskProgress({ plan: [], status: 'running' }), { done: 0, total: 0, share: null, current: undefined });
});

test('progress is counted from the agent\'s own plan', () => {
  const plan = [
    { step: 'Read the code', status: 'completed' },
    { step: 'Write the fix', status: 'inProgress' },
    { step: 'Run the tests', status: 'pending' },
    { step: 'Report', status: 'pending' },
  ];
  const p = taskProgress({ plan, status: 'running' });
  assert.equal(p.done, 1);
  assert.equal(p.total, 4);
  assert.equal(p.current, 'Write the fix');
  assert.equal(p.share, 1.5 / 4);
});

test('a finished task is full, whatever its plan said', () => {
  assert.equal(taskProgress({ plan: [{ step: 'a', status: 'pending' }], status: 'completed' }).share, 1);
  assert.equal(taskProgress({ plan: [], status: 'completed' }).share, 1);
});

test('a task waiting for an OK says so, even while its status is still running', () => {
  assert.equal(taskPhase('running', 0), 'working');
  assert.equal(taskPhase('running', 1), 'waiting');
  assert.equal(taskPhase('waiting', 0), 'waiting');
  assert.equal(taskPhase('completed', 1), 'done');
  assert.equal(taskPhase('failed', 0), 'failed');
  assert.equal(taskPhase('stopped', 0), 'stopped');
});

test('a task is called by its model or project, then its folder, then the request', () => {
  assert.equal(taskTitle({ title: 'Vending machine', project: 'x', folder: '/a/b', task: 't' }), 'Vending machine');
  assert.equal(taskTitle({ project: 'Holomat', folder: '/a/b', task: 't' }), 'Holomat');
  assert.equal(taskTitle({ folder: '/Users/k/code/jarvis-web', task: 't' }), 'jarvis-web');
  assert.equal(taskTitle({ folder: 'C:\\code\\thing\\', task: 't' }), 'thing');
  assert.equal(taskTitle({ folder: '', task: 'Fix   the login page' }), 'Fix the login page');
  assert.equal(taskTitle({ folder: '', task: '', kind: 'cad' }), '3D model');
  assert.ok(taskTitle({ folder: '', task: 'x'.repeat(200) }).length <= 48);
});
