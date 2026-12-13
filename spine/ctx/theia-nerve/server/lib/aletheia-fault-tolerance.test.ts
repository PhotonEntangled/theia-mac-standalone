import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BudgetCapExceededError,
  checkSpendBudget,
  dismissDeadLetter,
  executeIdempotentStep,
  getDeadLetterCount,
  getSpendBudgetStatus,
  isNtfyConfigured,
  listDeadLetters,
  markDeadLetterRetrying,
  NoDeliverableError,
  oversizedSpecMessage,
  recordDeadLetter,
  recordSpendUsd,
  sendNtfyNotification,
  updateSpendBudgetCaps,
} from './aletheia-fault-tolerance.js';
import { LoopDetector } from './aletheia-loop-detector.js';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-slice2-'));
}

describe('LoopDetector (3-signal graduated ladder)', () => {
  it('detects exact_repeat and escalates Inform -> Constrain -> Escalate', () => {
    const tmpDir = makeTempDir();
    const logPath = path.join(tmpDir, 'theia-dev.jsonl');
    const detector = new LoopDetector({
      sessionKey: 'test-session',
      runId: 'run-loop-1',
      logPath,
      writeLog: true,
    });

    // Step 1: baseline call (no trigger)
    const s1 = detector.recordStep({
      toolName: 'search_vault',
      normalizedArgs: { query: 'aristotle' },
      output: 'hit-1',
    });
    expect(s1.triggered).toBe(false);
    expect(s1.rung).toBe('none');

    // Step 2: exact repeat -> Rung 1 (inform)
    const s2 = detector.recordStep({
      toolName: 'search_vault',
      normalizedArgs: { query: 'aristotle' },
      output: 'hit-2',
    });
    expect(s2.triggered).toBe(true);
    expect(s2.signals).toContain('exact_repeat');
    expect(s2.rung).toBe('inform');
    expect(s2.hint).toContain('Rung 1 Inform');
    expect(detector.isBlocked('search_vault', { query: 'aristotle' }).blocked).toBe(false);

    // Step 3: repeated again -> Rung 2 (constrain)
    const s3 = detector.recordStep({
      toolName: 'search_vault',
      normalizedArgs: { query: 'aristotle' },
      output: 'hit-3',
    });
    expect(s3.triggered).toBe(true);
    expect(s3.rung).toBe('constrain');
    expect(s3.blockedForTurn).toBe(true);
    expect(detector.isBlocked('search_vault', { query: 'aristotle' }).blocked).toBe(true);

    // Step 4: escalated -> Rung 3 (escalate)
    const s4 = detector.recordStep({
      toolName: 'search_vault',
      normalizedArgs: { query: 'aristotle' },
      output: 'hit-4',
    });
    expect(s4.triggered).toBe(true);
    expect(s4.rung).toBe('escalate');
    expect(s4.escalated).toBe(true);
    expect(detector.hasEscalated()).toBe(true);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('detects progress_stagnation on zero net output change or identical error signatures', () => {
    const detector = new LoopDetector({ writeLog: false });

    const s1 = detector.recordStep({
      toolName: 'run_server_cmd',
      normalizedArgs: { command: 'ls -la /tmp/a' },
      output: '{"ok":false,"error":"ENOENT at line 12"}',
      errorMessage: 'ENOENT at line 12',
    });
    expect(s1.triggered).toBe(false);

    const s2 = detector.recordStep({
      toolName: 'run_server_cmd',
      normalizedArgs: { command: 'ls -la /tmp/b' },
      output: '{"ok":false,"error":"ENOENT at line 99"}',
      errorMessage: 'ENOENT at line 99',
    });
    expect(s2.triggered).toBe(true);
    expect(s2.signals).toContain('progress_stagnation');
    expect(s2.rung).toBe('inform');
  });

  it('detects state_cycling on alternating A -> B -> A -> B tool patterns', () => {
    const detector = new LoopDetector({
      writeLog: false,
      exactRepeatThreshold: 5, // isolate state_cycling signal
      stagnationThreshold: 5,
    });

    const a = { toolName: 'read_vault_note', normalizedArgs: { path: 'A.md' } };
    const b = { toolName: 'read_vault_note', normalizedArgs: { path: 'B.md' } };

    expect(detector.recordStep({ ...a, output: 'out-1' }).triggered).toBe(false);
    expect(detector.recordStep({ ...b, output: 'out-2' }).triggered).toBe(false);
    expect(detector.recordStep({ ...a, output: 'out-3' }).triggered).toBe(false);

    const fourth = detector.recordStep({ ...b, output: 'out-4' });
    expect(fourth.triggered).toBe(true);
    expect(fourth.signals).toContain('state_cycling');
    expect(fourth.rung).toBe('inform');
  });
});

describe('Spend Budget Circuit Breakers (HTTP 429)', () => {
  it('enforces daily and per-run USD caps and fails closed with HTTP 429', () => {
    const tmpDir = makeTempDir();
    const storePath = path.join(tmpDir, 'spend-budget.json');
    const logPath = path.join(tmpDir, 'theia-dev.jsonl');

    updateSpendBudgetCaps({ dailyCapUsd: 1.0, perRunCapUsd: 0.25 }, storePath);
    const initial = getSpendBudgetStatus(storePath);
    expect(initial.dailyCapUsd).toBe(1.0);
    expect(initial.perRunCapUsd).toBe(0.25);
    expect(initial.dailySpentUsd).toBe(0);

    // Per-run cap breach
    let perRunErr: unknown = null;
    try {
      checkSpendBudget({
        runSpendUsd: 0.26,
        runId: 'run-over',
        storePath,
        logPath,
        writeLog: false,
      });
    } catch (err) {
      perRunErr = err;
    }
    expect(perRunErr).toBeInstanceOf(BudgetCapExceededError);
    expect((perRunErr as BudgetCapExceededError).statusCode).toBe(429);
    expect((perRunErr as BudgetCapExceededError).code).toBe('BUDGET_CAP_EXCEEDED');
    expect((perRunErr as BudgetCapExceededError).scope).toBe('per_run');

    // Record spend up to daily cap
    recordSpendUsd({ amountUsd: 0.6, model: 'deepseek/deepseek-v4.1-flash-1017', storePath });
    recordSpendUsd({ amountUsd: 0.45, model: 'z-ai/glm-5.3-flash', storePath });

    const after = getSpendBudgetStatus(storePath);
    expect(after.dailySpentUsd).toBeCloseTo(1.05, 4);
    expect(after.capReached).toBe(true);

    let dailyErr: unknown = null;
    try {
      checkSpendBudget({
        runSpendUsd: 0,
        runId: 'run-daily-over',
        storePath,
        logPath,
        writeLog: false,
      });
    } catch (err) {
      dailyErr = err;
    }
    expect(dailyErr).toBeInstanceOf(BudgetCapExceededError);
    expect((dailyErr as BudgetCapExceededError).statusCode).toBe(429);
    expect((dailyErr as BudgetCapExceededError).scope).toBe('daily');

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});

describe('step_id Idempotency & Dead-Letter Queue (DLQ)', () => {
  it('deduplicates repeated step_id executions and returns cached outcome', async () => {
    const tmpDir = makeTempDir();
    const dlqPath = path.join(tmpDir, 'dlq.json');
    let executions = 0;

    const first = await executeIdempotentStep(
      'step-alpha-001',
      async () => {
        executions += 1;
        return { taskId: 'task-42', status: 'queued' };
      },
      { storePath: dlqPath },
    );
    expect(first.deduplicated).toBe(false);
    expect(first.outcome).toEqual({ taskId: 'task-42', status: 'queued' });
    expect(executions).toBe(1);

    const second = await executeIdempotentStep(
      'step-alpha-001',
      async () => {
        executions += 1;
        return { taskId: 'task-99', status: 'duplicate' };
      },
      { storePath: dlqPath },
    );
    expect(second.deduplicated).toBe(true);
    expect(second.outcome).toEqual({ taskId: 'task-42', status: 'queued' });
    expect(executions).toBe(1);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('records, lists, retries, and dismisses DLQ items cleanly', () => {
    const tmpDir = makeTempDir();
    const dlqPath = path.join(tmpDir, 'dlq.json');

    const item = recordDeadLetter(
      {
        stepId: 'step-fail-1',
        workerLabel: 'Research Worker',
        runId: 'run-fail-1',
        error: 'durable-pi HTTP 502 upstream timeout',
      },
      dlqPath,
      undefined,
      false,
    );
    expect(item.status).toBe('dead_letter');
    expect(getDeadLetterCount(dlqPath)).toBe(1);
    expect(listDeadLetters(dlqPath).items).toHaveLength(1);

    const retried = markDeadLetterRetrying(item.id, dlqPath);
    expect(retried.ok).toBe(true);
    if (retried.ok) {
      expect(retried.item.status).toBe('retrying');
      expect(retried.item.attempts).toBe(2);
    }

    const dismissed = dismissDeadLetter(item.id, 'Resolved manually', dlqPath);
    expect(dismissed.ok).toBe(true);
    if (dismissed.ok) {
      expect(dismissed.item.status).toBe('dismissed');
      expect(dismissed.activeCount).toBe(0);
    }
    expect(getDeadLetterCount(dlqPath)).toBe(0);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});

describe('ntfy Mobile Push Notifications', () => {
  const prevUrl = process.env.ALETHEIA_NTFY_URL;

  afterEach(() => {
    if (prevUrl === undefined) {
      delete process.env.ALETHEIA_NTFY_URL;
    } else {
      process.env.ALETHEIA_NTFY_URL = prevUrl;
    }
    vi.restoreAllMocks();
  });

  it('gracefully no-ops when ALETHEIA_NTFY_URL is unconfigured', async () => {
    delete process.env.ALETHEIA_NTFY_URL;
    expect(isNtfyConfigured()).toBe(false);
    const res = await sendNtfyNotification({
      title: 'Test',
      message: 'Should no-op cleanly',
    });
    expect(res.ok).toBe(true);
    expect(res.sent).toBe(false);
    expect(res.skipped).toBe(true);
  });

  it('sends non-blocking HTTP POST when configured', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('ok', { status: 200 }));

    const res = await sendNtfyNotification({
      title: 'Stop-Briefing Ready',
      message: 'Run run-123 awaiting Gate A decision',
      ntfyUrl: 'https://ntfy.sh/aletheia-test-topic',
      priority: 'high',
      tags: ['bell'],
    });
    expect(res.ok).toBe(true);
    expect(res.sent).toBe(true);
    expect(res.statusCode).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe('deliverable gate helpers', () => {
  it('rejects a spec over 12000 characters with a split instruction', () => {
    expect(oversizedSpecMessage('x'.repeat(12000))).toBeNull();
    const message = oversizedSpecMessage('x'.repeat(12001));
    expect(message).toContain('SPEC_TOO_LARGE');
    expect(message).toContain('12001');
    expect(message).toContain('Split it into smaller cards');
  });

  it('stores the last events on a NO_DELIVERABLE dead letter', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dlq-events-'));
    const dlqPath = path.join(dir, 'dlq.json');
    const err = new NoDeliverableError([
      { at: '2026-12-06T00:00:00.000Z', kind: 'user', text: 'do the work' },
      { at: '2026-12-06T00:00:01.000Z', kind: 'dpi', text: 'empty answer' },
    ]);
    const item = recordDeadLetter({
      stepId: 'step-empty',
      workerLabel: 'worker',
      error: err.message,
      code: err.code,
      events: err.events,
      attempts: 2,
    }, dlqPath, path.join(dir, 'log.jsonl'), false);
    expect(item.code).toBe('NO_DELIVERABLE');
    expect(item.attempts).toBe(2);
    expect(item.events).toHaveLength(2);
    expect(item.error).toContain('bail_out');
    expect(item.error).toContain('worker_deliverable');
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
