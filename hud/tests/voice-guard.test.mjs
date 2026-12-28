import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  isProviderStreamFault,
  isUnfulfilledActionClaim,
  parseToolArgumentsSafe,
  shouldPreserveToolResults,
} from '../app/lib/voiceGuard.ts';
import { normalizeMemoryFileRef, resolveStoredMemoryPath } from '../app/lib/server/memoryFilePath.ts';

test('isUnfulfilledActionClaim flags narrated actions without tool calls', () => {
  assert.equal(
    isUnfulfilledActionClaim("I'm compiling the V1 RunPod & Prompting Playbook now. Let me extract the key details."),
    true,
  );
  assert.equal(
    isUnfulfilledActionClaim("Writing it to memory-files now — you won't see anything on screen."),
    true,
  );
  assert.equal(
    isUnfulfilledActionClaim('You are not being insane — I stalled. Doing it now.'),
    true,
  );
});

test('isUnfulfilledActionClaim ignores normal answers, questions, and honest blockers', () => {
  assert.equal(isUnfulfilledActionClaim('The file is saved and verified.'), false);
  assert.equal(isUnfulfilledActionClaim('Should I start writing it now?'), false);
  assert.equal(isUnfulfilledActionClaim('I cannot write the file because the path is blocked.'), false);
  assert.equal(isUnfulfilledActionClaim(''), false);
});

test('parseToolArgumentsSafe handles valid, empty, and truncated JSON safely', () => {
  assert.deepEqual(parseToolArgumentsSafe(''), { ok: true, args: {} });
  assert.deepEqual(parseToolArgumentsSafe('{"action":"write","name":"v1-runpod-spec.md"}'), {
    ok: true,
    args: { action: 'write', name: 'v1-runpod-spec.md' },
  });
  const bad = parseToolArgumentsSafe('{"action":"write","text":"# truncated');
  assert.equal(bad.ok, false);
  assert.match(bad.error, /truncated or invalid JSON/i);
  const arr = parseToolArgumentsSafe('[1, 2, 3]');
  assert.equal(arr.ok, false);
});

test('shouldPreserveToolResults returns true for length and error truncation', () => {
  assert.equal(shouldPreserveToolResults('length'), true);
  assert.equal(shouldPreserveToolResults('error'), true);
  assert.equal(shouldPreserveToolResults('stop'), false);
  assert.equal(shouldPreserveToolResults(null), false);
});

test('isProviderStreamFault detects upstream stream errors and empty zero-tool replies', () => {
  assert.equal(isProviderStreamFault('error', '', 0), true);
  assert.equal(isProviderStreamFault('error', 'partial text', 0), true);
  assert.equal(isProviderStreamFault('stop', '   ', 0), true);
  assert.equal(isProviderStreamFault('stop', 'Done.', 0), false);
  assert.equal(isProviderStreamFault('tool_calls', '', 1), false);
});

test('memoryFiles pathOf accepts safe slugs and rejects traversal, findFile strips memory-files/ prefix', () => {
  const rootDir = path.join(os.tmpdir(), 'memfiles-test-root');
  const resolved = resolveStoredMemoryPath(rootDir, 'civitai-research-inventory.md');
  assert.equal(resolved, path.join(rootDir, 'civitai-research-inventory.md'));
  assert.equal(normalizeMemoryFileRef('civitai-research-inventory'), 'civitai-research-inventory');
  assert.equal(normalizeMemoryFileRef('memory-files/civitai-research-inventory.md'), 'civitai-research-inventory.md');
  assert.equal(normalizeMemoryFileRef('memory-files\\civitai-research-inventory.md'), 'civitai-research-inventory.md');
  assert.throws(() => resolveStoredMemoryPath(rootDir, '../escape.md'), /bad stored name/);
  assert.throws(() => resolveStoredMemoryPath(rootDir, 'sub/escape.md'), /bad stored name/);
});
