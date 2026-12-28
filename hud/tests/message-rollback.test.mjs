import test from 'node:test';
import assert from 'node:assert/strict';
import { computeLocalRollback } from '../app/lib/message/rollback.ts';

test('computeLocalRollback on user message truncates items + history from that user turn and restores prompt', () => {
  const items = [
    { id: 'u1', kind: 'user', text: 'First prompt' },
    { id: 'a1', kind: 'jarvis', text: 'First answer' },
    { id: 'u2', kind: 'user', text: 'Second prompt' },
    { id: 'act1', kind: 'action', text: '' },
    { id: 'a2', kind: 'jarvis', text: 'Second answer' },
  ];
  const history = [
    { role: 'user', content: 'First prompt' },
    { role: 'assistant', content: 'First answer' },
    { role: 'user', content: 'Second prompt' },
    { role: 'assistant', content: '', tool_calls: [] },
    { role: 'tool', content: 'ok' },
    { role: 'assistant', content: 'Second answer' },
  ];

  const res = computeLocalRollback(items, history, 'u2');
  assert.equal(res.ok, true);
  assert.equal(res.restoredPrompt, 'Second prompt');
  assert.deepEqual(res.items.map((i) => i.id), ['u1', 'a1']);
  assert.deepEqual(res.history.map((h) => h.role), ['user', 'assistant']);
});

test('computeLocalRollback on assistant message removes reply + tool calls while keeping the user turn', () => {
  const items = [
    { id: 'u1', kind: 'user', text: 'First prompt' },
    { id: 'a1', kind: 'jarvis', text: 'First answer' },
    { id: 'u2', kind: 'user', text: 'Second prompt' },
    { id: 'a2', kind: 'jarvis', text: 'Second answer' },
  ];
  const history = [
    { role: 'user', content: 'First prompt' },
    { role: 'assistant', content: 'First answer' },
    { role: 'user', content: 'Second prompt' },
    { role: 'assistant', content: 'Second answer' },
  ];

  const res = computeLocalRollback(items, history, 'a2');
  assert.equal(res.ok, true);
  assert.equal(res.restoredPrompt, null);
  assert.deepEqual(res.items.map((i) => i.id), ['u1', 'a1', 'u2']);
  assert.deepEqual(res.history.map((h) => h.role), ['user', 'assistant', 'user']);
});
