import test from 'node:test';
import assert from 'node:assert/strict';
import { computeThreadProgress, normalizeSwarmMentions } from '../app/lib/aletheia/swarm-plan.ts';

test('computeThreadProgress handles Spine members-only thread without tasks array', () => {
  const res = computeThreadProgress(
    { id: 't1', title: 'Smoke Thread', members: ['smoke-worker'], done: 0, total: 1 },
    { goal: { title: 'Smoke Check', line: 'Verify swarm creation' }, tasks: {}, threads: [] },
    [{ name: 'smoke-worker', status: 'waiting' }],
  );
  assert.deepEqual(res, {
    done: 0,
    total: 1,
    unit: 'members',
    memberNames: ['smoke-worker'],
  });
});

test('computeThreadProgress computes tasks-based thread progress from plan.tasks', () => {
  const res = computeThreadProgress(
    { id: 't2', title: 'Build', tasks: ['a', 'b'] },
    { tasks: { a: 'done', b: 'working' } },
    [],
  );
  assert.deepEqual(res, {
    done: 1,
    total: 2,
    unit: 'tasks',
    memberNames: [],
  });
});

test('computeThreadProgress handles completely empty or partial thread safely', () => {
  const res = computeThreadProgress({ id: 't3', title: 'Empty' }, undefined, undefined);
  assert.deepEqual(res, {
    done: 0,
    total: 0,
    unit: 'tasks',
    memberNames: [],
  });
});

test('normalizeSwarmMentions returns empty array when mentions is undefined or non-array', () => {
  assert.deepEqual(normalizeSwarmMentions(undefined), []);
  assert.deepEqual(normalizeSwarmMentions(null), []);
  assert.deepEqual(normalizeSwarmMentions(['coordinator', '', 42]), ['coordinator']);
});
