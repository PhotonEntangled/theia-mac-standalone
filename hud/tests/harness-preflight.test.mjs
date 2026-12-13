import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PREFLIGHT_COMMAND, preflightHarness } from '../app/lib/server/coder/harnessPreflight.ts';

const checkout = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-harness-preflight-'));
const serverBaseUrl = 'https://aletheia-server.example/api/aletheia/v1';

test('harness preflight probes write, host resolution, and shell execution', async () => {
  const result = await preflightHarness({
    checkout,
    serverBaseUrl,
    lookup: async () => [{ address: '100.64.0.1', family: 4 }],
    exec: async () => ({ code: 0, stdout: PREFLIGHT_COMMAND.expectedOutput, stderr: '' }),
  });
  assert.equal(result.ok, true);
  assert.equal(result.checkout, path.resolve(checkout));
  assert.equal(result.host, 'aletheia-server.example');
  assert.equal(result.command, PREFLIGHT_COMMAND.display);
});

test('harness preflight names the resolved checkout when the write probe fails', async () => {
  const missing = path.join(checkout, 'missing-checkout');
  const result = await preflightHarness({
    checkout: missing,
    serverBaseUrl,
    lookup: async () => [{ address: '100.64.0.1', family: 4 }],
    exec: async () => ({ code: 0, stdout: PREFLIGHT_COMMAND.expectedOutput, stderr: '' }),
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /write probe failed/i);
  assert.ok(result.message.includes(path.resolve(missing)));
});

test('harness preflight names the resolved aletheia host when DNS fails', async () => {
  const result = await preflightHarness({
    checkout,
    serverBaseUrl,
    lookup: async () => { throw new Error('DNS unavailable'); },
    exec: async () => ({ code: 0, stdout: PREFLIGHT_COMMAND.expectedOutput, stderr: '' }),
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /host probe failed/i);
  assert.ok(result.message.includes('aletheia-server.example'));
  assert.ok(result.message.includes(serverBaseUrl));
});

test('harness preflight names the resolved command and checkout when shell probing fails', async () => {
  const result = await preflightHarness({
    checkout,
    serverBaseUrl,
    lookup: async () => [{ address: '100.64.0.1', family: 4 }],
    exec: async () => ({ code: 1, stdout: '', stderr: 'shell denied' }),
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /shell probe failed/i);
  assert.ok(result.message.includes(PREFLIGHT_COMMAND.display));
  assert.ok(result.message.includes(path.resolve(checkout)));
});

test.after(() => fs.rmSync(checkout, { recursive: true, force: true }));
