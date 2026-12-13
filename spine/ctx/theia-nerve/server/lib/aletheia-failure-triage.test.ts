import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_FAILURE_TRIAGE_MODEL,
  FAILURE_TRIAGE_MAX_TOKENS,
  FailureTriageCoordinator,
  isTerminalFailureTriageTrigger,
  parseWorkerBailOutSignal,
  type FailureTriageModelCaller,
} from './aletheia-failure-triage.js';
import { LoopDetector } from './aletheia-loop-detector.js';
import { StormBreaker } from './aletheia-tool-middleware.js';

describe('aletheia-failure-triage: bounded once-per-stage 8-scenario suite', () => {
  const validRecoveredJson = JSON.stringify({
    status: 'recovered_plan',
    reason: 'Target endpoint returned HTTP 404 due to stale route path.',
    evidence_refs: ['tool:fetch_url:err'],
    could_not_verify: ['Mutation state is unknown; no verified receipt.'],
    what_would_unblock_me: ['Confirm the canonical API route path before retrying.'],
    one_next_step: 'Ask the coordinator to verify the updated route path in server/routes/.',
  });

  it('Scenario 1: 1 transient error -> NO triage triggered (inform/constrain are non-terminal)', () => {
    const storm = new StormBreaker({ maxStrikes: 3, sessionKey: 's1', runId: 'r1' });
    const strike1 = storm.recordError('fetch_url', { url: 'https://example.com' }, 'HTTP 502 Bad Gateway');
    expect(strike1.tripped).toBe(false);

    const loop = new LoopDetector({ sessionKey: 's1', runId: 'r1' });
    const step1 = loop.recordStep({
      toolName: 'fetch_url',
      normalizedArgs: { url: 'https://example.com' },
      output: '{"ok":false}',
      errorMessage: 'HTTP 502 Bad Gateway',
    });
    expect(step1.escalated).toBe(false);

    expect(isTerminalFailureTriageTrigger('inform')).toBe(false);
    expect(isTerminalFailureTriageTrigger('constrain')).toBe(false);
    expect(isTerminalFailureTriageTrigger('storm_breaker_tripped')).toBe(true);
    expect(isTerminalFailureTriageTrigger('loop_detector_escalated')).toBe(true);
    expect(isTerminalFailureTriageTrigger('worker_bail_out')).toBe(true);
  });

  it('Scenario 2: repeated identical failure -> StormBreaker trips on strike 3 -> exactly 1 tool-free triage call', async () => {
    const caller = vi.fn<FailureTriageModelCaller>(async (params) => {
      expect(params.model).toBe(DEFAULT_FAILURE_TRIAGE_MODEL);
      expect(params.maxTokens).toBeLessThanOrEqual(FAILURE_TRIAGE_MAX_TOKENS);
      // Bounded to <= 5 tool summaries and secrets redacted
      expect(params.userPrompt).not.toContain('sk-or-v1-secret123');
      expect(params.userPrompt).toContain('[REDACTED]');
      return validRecoveredJson;
    });
    const coordinator = new FailureTriageCoordinator({ callModel: caller });
    const storm = new StormBreaker({ maxStrikes: 3, sessionKey: 's2', runId: 'run-storm' });

    const s1 = storm.recordError('fetch_url', { url: 'https://example.com' }, 'HTTP 404 Not Found sk-or-v1-secret123');
    const s2 = storm.recordError('fetch_url', { url: 'https://example.com' }, 'HTTP 404 Not Found sk-or-v1-secret123');
    const s3 = storm.recordError('fetch_url', { url: 'https://example.com' }, 'HTTP 404 Not Found sk-or-v1-secret123');
    expect(s1.tripped).toBe(false);
    expect(s2.tripped).toBe(false);
    expect(s3.tripped).toBe(true);

    const outcome = await coordinator.triageStageFailure({
      runId: 'run-storm',
      stageId: 'stage-fetch',
      trigger: 'storm_breaker_tripped',
      errorCategory: 'storm_breaker:fetch_url',
      errorFingerprint: 'HTTP 404 Not Found sk-or-v1-secret123',
      toolSummaries: Array.from({ length: 8 }, (_, idx) => ({
        tool: 'fetch_url',
        ok: false,
        summary: `Attempt ${idx + 1} failed with 404`,
      })),
      objective: 'Inspect primary documentation URL',
      remainingBudgetUsd: 1.5,
    });

    expect(caller).toHaveBeenCalledTimes(1);
    expect(outcome.llmCalled).toBe(true);
    expect(outcome.fromCache).toBe(false);
    expect(outcome.output.status).toBe('recovered_plan');
    expect(outcome.output.one_next_step).toBeTruthy();
  });

  it('Scenario 3: LoopDetector cycling to escalation -> 0 triage on inform/constrain, exactly 1 triage on escalate', async () => {
    const caller = vi.fn<FailureTriageModelCaller>(async () => validRecoveredJson);
    const coordinator = new FailureTriageCoordinator({ callModel: caller });
    const loop = new LoopDetector({ sessionKey: 's3', runId: 'run-loop' });

    let escalated = false;
    let triageInvocations = 0;
    for (let i = 0; i < 12; i++) {
      const ev = loop.recordStep({
        toolName: 'search_vault',
        normalizedArgs: { query: i % 2 === 0 ? 'alpha' : 'beta' },
        output: '{"hits":[]}',
      });
      if (ev.escalated) {
        escalated = true;
        triageInvocations += 1;
        await coordinator.triageStageFailure({
          runId: 'run-loop',
          stageId: 'stage-search',
          trigger: 'loop_detector_escalated',
          errorCategory: 'loop_detector:search_vault',
          errorFingerprint: ev.hint || 'Ping-pong cycle escalated',
          toolSummaries: [{ tool: 'search_vault', ok: true, summary: 'Empty hits' }],
          objective: 'Locate vault note',
          remainingBudgetUsd: 1.0,
        });
        break;
      }
    }

    expect(escalated).toBe(true);
    expect(triageInvocations).toBe(1);
    expect(caller).toHaveBeenCalledTimes(1);
  });

  it('Scenario 4: schema-valid worker bail_out -> detected cleanly and triaged once', async () => {
    const rawWorkerBailOut = JSON.stringify({
      status: 'bail_out',
      reason: 'Required fixture file is missing from worktree.',
      could_not_verify: ['Integration test suite'],
      what_would_unblock_me: ['Provide fixture path'],
    });
    const parsed = parseWorkerBailOutSignal(rawWorkerBailOut);
    expect(parsed).not.toBeNull();
    expect(parsed?.status).toBe('bail_out');

    const caller = vi.fn<FailureTriageModelCaller>(async () =>
      JSON.stringify({
        status: 'bail_out',
        reason: 'Worker bailed out because integration fixture is unavailable.',
        evidence_refs: ['worker_bail_out'],
        could_not_verify: ['End-to-end integration test'],
        what_would_unblock_me: ['Supply the missing integration fixture.'],
      }),
    );
    const coordinator = new FailureTriageCoordinator({ callModel: caller });
    const outcome = await coordinator.triageStageFailure({
      runId: 'run-bail',
      stageId: 'stage-build',
      trigger: 'worker_bail_out',
      errorCategory: 'worker_bail_out:dispatch_worker',
      errorFingerprint: parsed!.reason!,
      toolSummaries: [{ tool: 'dispatch_worker', ok: false, summary: rawWorkerBailOut }],
      objective: 'Run integration verification',
      remainingBudgetUsd: 2.0,
    });

    expect(caller).toHaveBeenCalledTimes(1);
    expect(outcome.output.status).toBe('bail_out');
    expect(outcome.output.what_would_unblock_me).toContain('Supply the missing integration fixture.');
  });

  it('Scenario 5: dual terminal signals on same (run_id, stage_id) -> atomic once-only claim (1 LLM call)', async () => {
    let releaseCall!: (value: string) => void;
    const caller = vi.fn<FailureTriageModelCaller>(
      () =>
        new Promise<string>((resolve) => {
          releaseCall = resolve;
        }),
    );
    const coordinator = new FailureTriageCoordinator({ callModel: caller });

    const p1 = coordinator.triageStageFailure({
      runId: 'run-dual',
      stageId: 'stage-1',
      trigger: 'storm_breaker_tripped',
      errorCategory: 'storm_breaker:fetch_url',
      errorFingerprint: 'Repeated 500 error',
      toolSummaries: [{ tool: 'fetch_url', ok: false, summary: 'HTTP 500' }],
      objective: 'Fetch external docs',
      remainingBudgetUsd: 1.0,
    });
    const p2 = coordinator.triageStageFailure({
      runId: 'run-dual',
      stageId: 'stage-1',
      trigger: 'loop_detector_escalated',
      errorCategory: 'loop_detector:fetch_url',
      errorFingerprint: 'Escalated cycle',
      toolSummaries: [{ tool: 'fetch_url', ok: false, summary: 'HTTP 500' }],
      objective: 'Fetch external docs',
      remainingBudgetUsd: 1.0,
    });

    releaseCall(validRecoveredJson);
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(caller).toHaveBeenCalledTimes(1);
    expect(r1.fromCache).toBe(false);
    expect(r2.fromCache).toBe(true);
    expect(r2.output).toEqual(r1.output);
  });

  it('Scenario 6: permission, scope, cancellation, and budget denials -> 0-LLM deterministic bail_out', async () => {
    const caller = vi.fn<FailureTriageModelCaller>(async () => validRecoveredJson);
    const coordinator = new FailureTriageCoordinator({ callModel: caller });

    const cases = [
      { stageId: 'perm', errorCategory: 'tool_error', errorFingerprint: 'HTTP 403 VETO_BANNED_PROVIDER', remainingBudgetUsd: 1.0, expected: 'permission_denied' },
      { stageId: 'scope', errorCategory: 'tool_error', errorFingerprint: 'Write rejected: outside allowed path jail', remainingBudgetUsd: 1.0, expected: 'scope_denied' },
      { stageId: 'cancel', errorCategory: 'abort', errorFingerprint: 'AbortError: operator stopped', remainingBudgetUsd: 1.0, aborted: true, expected: 'cancelled' },
      { stageId: 'budget', errorCategory: 'budget', errorFingerprint: 'Tool error', remainingBudgetUsd: 0.0, expected: 'budget_denied' },
    ] as const;

    for (const c of cases) {
      const res = await coordinator.triageStageFailure({
        runId: 'run-deny',
        stageId: c.stageId,
        trigger: 'storm_breaker_tripped',
        errorCategory: c.errorCategory,
        errorFingerprint: c.errorFingerprint,
        toolSummaries: [],
        objective: 'Execute restricted operation',
        remainingBudgetUsd: c.remainingBudgetUsd,
        aborted: 'aborted' in c ? c.aborted : false,
      });
      expect(res.llmCalled).toBe(false);
      expect(res.shortCircuited).toBe(true);
      expect(res.shortCircuitCategory).toBe(c.expected);
      expect(res.output.status).toBe('bail_out');
    }

    expect(caller).not.toHaveBeenCalled();
  });

  it('Scenario 7: malformed triage output and timeout -> deterministic bail_out without throwing or recursing', async () => {
    // 7a: Malformed JSON / missing one_next_step on recovered_plan
    const malformedCaller = vi.fn<FailureTriageModelCaller>(async () =>
      JSON.stringify({
        status: 'recovered_plan',
        reason: 'Missing one_next_step should fail strict schema',
        evidence_refs: [],
        could_not_verify: [],
        what_would_unblock_me: [],
      }),
    );
    const cMalformed = new FailureTriageCoordinator({ callModel: malformedCaller });
    const rMalformed = await cMalformed.triageStageFailure({
      runId: 'run-bad',
      stageId: 'stage-malformed',
      trigger: 'storm_breaker_tripped',
      errorCategory: 'storm_breaker:run_server_cmd',
      errorFingerprint: 'Exit code 1',
      toolSummaries: [],
      objective: 'Run build',
      remainingBudgetUsd: 1.0,
    });
    expect(rMalformed.output.status).toBe('bail_out');
    expect(rMalformed.fallbackReason).toBe('schema_validation_failed');
    expect(malformedCaller).toHaveBeenCalledTimes(1);

    // 7b: Timeout
    const slowCaller = vi.fn<FailureTriageModelCaller>(
      ({ signal }) =>
        new Promise<string>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('Aborted')));
        }),
    );
    const cSlow = new FailureTriageCoordinator({ callModel: slowCaller });
    const rSlow = await cSlow.triageStageFailure({
      runId: 'run-timeout',
      stageId: 'stage-timeout',
      trigger: 'loop_detector_escalated',
      errorCategory: 'loop_detector:fetch_url',
      errorFingerprint: 'Repeated cycle',
      toolSummaries: [],
      objective: 'Inspect page',
      remainingBudgetUsd: 1.0,
      timeoutMs: 25,
    });
    expect(rSlow.output.status).toBe('bail_out');
    expect(rSlow.fallbackReason).toBe('timeout');
    expect(slowCaller).toHaveBeenCalledTimes(1);

    // 7c: Recursive triage guard blocks re-entry from triage context with 0 LLM calls
    const recursiveCaller = vi.fn<FailureTriageModelCaller>(async () => validRecoveredJson);
    const cRec = new FailureTriageCoordinator({ callModel: recursiveCaller });
    const rRec = await cRec.triageStageFailure({
      runId: 'run-rec',
      stageId: 'stage-rec',
      trigger: 'storm_breaker_tripped',
      errorCategory: 'triage',
      errorFingerprint: 'Recursive call',
      toolSummaries: [],
      objective: 'Should not recurse',
      isTriageContext: true,
    });
    expect(rRec.output.status).toBe('bail_out');
    expect(rRec.llmCalled).toBe(false);
    expect(recursiveCaller).not.toHaveBeenCalled();
  });

  it('Scenario 8: duplicate / restarted delivery for same (run_id, stage_id) -> cached outcome, 0 extra LLM calls', async () => {
    const caller = vi.fn<FailureTriageModelCaller>(async () => validRecoveredJson);
    const coordinator = new FailureTriageCoordinator({ callModel: caller });

    const first = await coordinator.triageStageFailure({
      runId: 'run-dup',
      stageId: 'stage-dup',
      trigger: 'storm_breaker_tripped',
      errorCategory: 'storm_breaker:fetch_url',
      errorFingerprint: 'HTTP 503',
      toolSummaries: [{ tool: 'fetch_url', ok: false, summary: 'HTTP 503' }],
      objective: 'Fetch endpoint',
      remainingBudgetUsd: 1.0,
    });
    const second = await coordinator.triageStageFailure({
      runId: 'run-dup',
      stageId: 'stage-dup',
      trigger: 'storm_breaker_tripped',
      errorCategory: 'storm_breaker:fetch_url',
      errorFingerprint: 'HTTP 503',
      toolSummaries: [{ tool: 'fetch_url', ok: false, summary: 'HTTP 503' }],
      objective: 'Fetch endpoint',
      remainingBudgetUsd: 1.0,
    });

    expect(caller).toHaveBeenCalledTimes(1);
    expect(first.fromCache).toBe(false);
    expect(second.fromCache).toBe(true);
    expect(second.output).toEqual(first.output);
  });
});
