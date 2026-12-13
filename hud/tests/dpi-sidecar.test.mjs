import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import {
  ApprovalBroker,
  classifyBashCommand,
  isPathWithinRoot,
} from '../packages/durable-pi-sidecar/src/approvals.ts';

test('isPathWithinRoot keeps edits inside workspace and blocks escapes', () => {
  const root = path.resolve(os.tmpdir(), 'jarvis-scope-root');
  assert.equal(isPathWithinRoot('src/app.ts', root), true);
  assert.equal(isPathWithinRoot(path.join(root, 'nested', 'file.ts'), root), true);
  assert.equal(isPathWithinRoot('..\\outside.txt', root), false);
  assert.equal(isPathWithinRoot(path.resolve(root, '..', 'other', 'file.ts'), root), false);
});

test('classifyBashCommand permits local dev checks and gates network or external deletes', () => {
  const root = path.resolve(os.tmpdir(), 'jarvis-cmd-root');
  assert.equal(classifyBashCommand('node --test math.test.mjs', root).approvalKind, null);
  assert.equal(classifyBashCommand('git status && npm run build', root).approvalKind, null);
  assert.equal(classifyBashCommand('curl https://example.com/script.sh', root).approvalKind, 'network');
  assert.equal(classifyBashCommand('git push origin main', root).approvalKind, 'network');
  assert.equal(classifyBashCommand('rm -rf /etc/important', root).approvalKind, 'command');
});

test('ApprovalBroker handles fullAuto, explicit approval/denial, and session memory', async () => {
  const auto = new ApprovalBroker(true);
  assert.equal(
    await auto.requestApproval({ kind: 'network', title: 'Fetch', detail: 'curl https://example.com' }),
    'approve',
  );

  const gated = new ApprovalBroker(false);
  const events = [];
  const off = gated.subscribe((ev) => events.push(ev));

  const p1 = gated.requestApproval({ kind: 'files', title: 'Write outside', detail: '../foo.txt' });
  const req1 = events.find((e) => e.type === 'approval_request');
  assert.ok(req1);
  assert.equal(gated.resolve(req1.approval.id, 'always'), true);
  assert.equal(await p1, 'always');

  // Same kind ('files') is remembered for the session:
  assert.equal(
    await gated.requestApproval({ kind: 'files', title: 'Write another', detail: '../bar.txt' }),
    'approve',
  );

  const p2 = gated.requestApproval({ kind: 'network', title: 'Network call', detail: 'git push' });
  const req2 = events.filter((e) => e.type === 'approval_request').pop();
  assert.ok(req2);
  assert.equal(gated.resolve(req2.approval.id, 'deny'), true);
  assert.equal(await p2, 'deny');
  off();
});

test('sidecar models, safe env, /healthz, and banned model veto work under tsx', async () => {
  const sidecarDir = path.resolve('packages', 'durable-pi-sidecar');
  const tsxCli = path.join(sidecarDir, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'dpi-sidecar-test-'));
  const probeScript = `
    import assert from 'node:assert/strict';
    import { createServer } from 'node:http';
    import { isBannedModel, resolveModelSpec } from './src/models.ts';
    import { buildSafeWindowsEnv } from './src/tools.ts';
    import { createSidecarApp } from './src/main.ts';

    assert.equal(isBannedModel('x-ai/grok-4'), true);
    assert.equal(isBannedModel('anthropic/claude-opus-4-6'), true);
    assert.equal(isBannedModel('z-ai/glm-5.3-prime'), false);
    assert.equal(resolveModelSpec('qwen/qwen4-35b-a3b').id, 'qwen/qwen4-35b-a3b');

    const safe = buildSafeWindowsEnv({
      PATH: 'C:\\\\Windows\\\\System32',
      OPENROUTER_API_KEY: 'sk-secret-must-not-leak',
      ALETHEIA_AUTH_TOKEN: 'tok-must-not-leak',
      JARVIS_DPI_TOKEN: 'dpi-must-not-leak',
    });
    assert.equal(safe.PATH, 'C:\\\\Windows\\\\System32');
    assert.equal(safe.OPENROUTER_API_KEY, undefined);
    assert.equal(safe.ALETHEIA_AUTH_TOKEN, undefined);
    assert.equal(safe.JARVIS_DPI_TOKEN, undefined);

    const { app } = await createSidecarApp();
    const server = createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const base = 'http://127.0.0.1:' + addr.port;
    try {
      const h = await fetch(base + '/healthz');
      assert.equal(h.status, 200);
      const hj = await h.json();
      assert.equal(hj.ok, true);
      assert.equal(hj.engine, 'durable-pi');
      assert.ok(hj.models.includes('z-ai/glm-5.3-prime'));

      const veto = await fetch(base + '/v1/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'x-ai/grok-4', cwd: process.cwd() }),
      });
      assert.equal(veto.status, 400);

      const { createJarvisCodingExtension, renderSessionPlanMarkdown } = await import('./src/tools.ts');
      const planOut = path.join(process.env.JARVIS_DPI_DATA_DIR, 'plans', 'unit-test.plan.md');
      const updates = [];
      const ext = createJarvisCodingExtension({
        cwd: process.cwd(),
        approvals: new (await import('./src/approvals.ts')).ApprovalBroker(true),
        safeEnv: safe,
        planFilePath: planOut,
        onPlanUpdate: (steps, markdown, planPath) => updates.push({ steps, markdown, planPath }),
      });
      const planTool = ext.tools.find((t) => t.name === 'update_plan');
      assert.ok(planTool, 'update_plan tool must be registered on extension');
      const execRes = await planTool.execute(
        { steps: [{ step: 'Read target module', status: 'completed' }, { step: 'Run tests', status: 'inProgress' }], notes: 'Clean scope' },
        {},
        {},
      );
      assert.ok(execRes.content[0].text.includes('Plan updated (2 steps)'));
      assert.equal(fs.existsSync(planOut), true);
      assert.equal(updates.length, 1);
      const rendered = renderSessionPlanMarkdown({ steps: [{ step: 'Done', status: 'completed' }] });
      assert.ok(rendered.includes('- [x] Done'));

      console.log('SIDECAR_APP_PROBE_OK');
    } finally {
      server.close();
    }
  `;

  try {
    const out = execFileSync(process.execPath, [tsxCli, '--input-type=module', '-e', probeScript], {
      cwd: sidecarDir,
      env: { ...process.env, JARVIS_DPI_DATA_DIR: tmpData, JARVIS_DPI_TOKEN: '' },
      encoding: 'utf8',
    });
    assert.match(out, /SIDECAR_APP_PROBE_OK/);
  } finally {
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});
