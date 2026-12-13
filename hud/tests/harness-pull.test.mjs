import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCardCommandPlan,
  buildHarnessResult,
  executeHarnessCard,
  guardChangedPaths,
  SELF_MODIFICATION_GUARD_PATHS,
} from '../app/lib/server/coder/harnessPull.ts';

const card = {
  id: 'card-1',
  task: 'repair the harness',
  checkout: '/tmp/checkout',
  changedPaths: ['src/ordinary.ts'],
  commitMessage: 'harness: repair',
};

test('self-modification guard rejects executor and poller changes', () => {
  const blocked = SELF_MODIFICATION_GUARD_PATHS.filter((file) => file !== 'instrumentation.ts');
  assert.ok(blocked.length >= 5);
  for (const file of blocked) {
    assert.throws(
      () => guardChangedPaths([file]),
      (error) => error instanceof Error && error.message.includes(file) && /self-modification/i.test(error.message),
    );
  }
});

test('self-modification guard allows an ordinary changed path', () => {
  assert.deepEqual(guardChangedPaths(card.changedPaths), ['src/ordinary.ts']);
});

test('the poll loop command plan never issues a push, branch switch, stash, or rebase', () => {
  const commands = buildCardCommandPlan(card);
  const words = commands.flatMap((command) => [command.file, ...command.args]).join(' ');
  assert.ok(commands.some((command) => command.name === 'test'));
  assert.ok(commands.some((command) => command.name === 'commit'));
  assert.doesNotMatch(words, /\b(push|switch|stash|rebase)\b/i);
});

test('a card result includes the diff and local commit hash', () => {
  const result = buildHarnessResult({
    pass: true,
    diff: 'diff --git a/src/ordinary.ts b/src/ordinary.ts\n',
    commitHash: 'abc123',
    testCommand: 'node --test tests/*.test.mjs',
    testOutput: 'ok',
  });
  assert.equal(result.status, 'result');
  assert.equal(result.pass, true);
  assert.match(result.diff, /ordinary\.ts/);
  assert.equal(result.commitHash, 'abc123');
});

test('the executed card reports the diff and hash produced by its local plan', async () => {
  const reports = [];
  let started = false;
  const result = await executeHarnessCard(card, {
    resolveServer: async () => ({ baseURL: 'https://aletheia-server.example/api/aletheia/v1', apiKey: 'test' }),
    preflight: async () => ({ ok: true }),
    startCoder: async () => { started = true; return { id: 'session-1' }; },
    waitForCoder: async () => ({ status: 'completed' }),
    reportStatus: async (_server, _id, body) => { reports.push(body); },
    runCommand: async (command) => {
      if (command.args.includes('--name-only')) return { code: 0, stdout: 'src/ordinary.ts\n', stderr: '' };
      if (command.args[0] === 'ls-files') return { code: 0, stdout: '', stderr: '' };
      if (command.args.includes('--cached')) return { code: 0, stdout: 'cached diff\n', stderr: '' };
      if (command.name === 'show') return { code: 0, stdout: 'committed diff\n', stderr: '' };
      if (command.name === 'hash') return { code: 0, stdout: 'abc123\n', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    },
  });
  assert.equal(started, true);
  assert.equal(result.pass, true);
  assert.equal(result.diff, 'committed diff\n');
  assert.equal(result.commitHash, 'abc123');
  assert.deepEqual(reports.map((body) => body.status), ['claimed', 'running', 'result']);
});

test('a preflight failure aborts before the coder is started', async () => {
  let started = false;
  const result = await executeHarnessCard(card, {
    resolveServer: async () => ({ baseURL: 'https://aletheia-server.example/api/aletheia/v1', apiKey: 'test' }),
    preflight: async () => ({ ok: false, message: 'write probe failed for resolved checkout /tmp/checkout' }),
    startCoder: async () => { started = true; return { id: 'session-1' }; },
    waitForCoder: async () => ({ status: 'completed' }),
    reportStatus: async () => {},
  });
  assert.equal(started, false);
  assert.equal(result.pass, false);
  assert.match(result.error, /resolved checkout \/tmp\/checkout/);
});
