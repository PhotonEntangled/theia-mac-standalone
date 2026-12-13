import { describe, expect, it } from 'vitest';
import {
  jevCheckDispatchClarity,
  jevEvaluateContinuationGate,
  jevScoreDeliverableRubric,
  jevSelectSpecialist,
} from './aletheia-jev.js';

describe('J1/J2/J3/J5 JEV upgrades', () => {
  it('J5 approves autonomous continuation only when safe, next-step proposed, and confidence >= 0.90', async () => {
    const res = await jevEvaluateContinuationGate(
      {
        userMessage: 'Build and test the telemetry strip',
        assistantDraft: 'I wrote the component. Next step: I can now run vitest and rebuild the bundle.',
        toolsCalled: ['run_server_cmd'],
        allowedTools: ['run_server_cmd', 'ask_jev_file'],
        autoContinuationDepth: 0,
        maxAutoContinuations: 3,
      },
      {
        executor: async () => ({
          content: JSON.stringify({
            can_continue_autonomously: true,
            blocked_by_human_gate: false,
            confidence: 0.94,
            reason: 'Safe local test and build step.',
            next_action_directive: 'Run vitest and npm run build to verify.',
          }),
        }),
      },
    );
    expect(res.shouldContinue).toBe(true);
    expect(res.band).toBe('auto');
    expect(res.nextActionDirective).toContain('vitest');
  });

  it('J5 hard-blocks on maxAutoContinuations, Gate A, SOUL.md, and low confidence', async () => {
    const depthHit = await jevEvaluateContinuationGate({
      userMessage: 'Go',
      assistantDraft: 'Next step: run tests.',
      toolsCalled: [],
      allowedTools: ['run_server_cmd'],
      autoContinuationDepth: 3,
      maxAutoContinuations: 3,
    });
    expect(depthHit.shouldContinue).toBe(false);

    const gateAHit = await jevEvaluateContinuationGate({
      userMessage: 'Publish',
      assistantDraft: 'Next step: awaiting Gate A approval before publishing.',
      toolsCalled: [],
      allowedTools: ['run_server_cmd'],
      autoContinuationDepth: 0,
      maxAutoContinuations: 3,
    });
    expect(gateAHit.shouldContinue).toBe(false);
    expect(gateAHit.blockedByHumanGate).toBe(true);

    const lowConf = await jevEvaluateContinuationGate(
      {
        userMessage: 'Maybe refactor',
        assistantDraft: 'Next step: I could rewrite the auth flow.',
        toolsCalled: [],
        allowedTools: ['run_server_cmd'],
        autoContinuationDepth: 0,
        maxAutoContinuations: 3,
      },
      {
        executor: async () => ({
          content: JSON.stringify({
            can_continue_autonomously: true,
            blocked_by_human_gate: false,
            confidence: 0.72,
            reason: 'Scope is uncertain.',
            next_action_directive: 'Rewrite auth flow',
          }),
        }),
      },
    );
    expect(lowConf.shouldContinue).toBe(false);
    expect(lowConf.band).toBe('confirm');
  });

  it('J1 scores deliverable rubric deterministically', async () => {
    const res = await jevScoreDeliverableRubric(
      'Add KPI strip',
      'Added strip + 2 unit tests passing.',
      ['Renders 6 KPIs', 'Unit tests pass'],
      {
        executor: async () => ({
          content: JSON.stringify({
            scores: { criterion_1: 1.0, criterion_2: 0.9 },
            confidence: 0.95,
            reason: 'Verified.',
          }),
        }),
      },
    );
    expect(res.value.weightedScore).toBeCloseTo(0.95, 2);
    expect(res.band).toBe('auto');
  });

  it('J2 checks dispatch clarity and J3 routes specialists', async () => {
    const clarity = await jevCheckDispatchClarity('Fix bug', 'Make it better', {
      executor: async () => ({
        content: JSON.stringify({ value: false, confidence: 0.92, reason: 'No target file or acceptance criteria.' }),
      }),
    });
    expect(clarity.value).toBe(false);

    const spec = await jevSelectSpecialist('Audit Palamas citation', 'Verify Greek primary text', ['debby-researcher', 'dark-factory-coder'], {
      executor: async () => ({
        content: JSON.stringify({ value: 'debby-researcher', confidence: 0.96, reason: 'Theological primary audit.' }),
      }),
    });
    expect(spec.value).toBe('debby-researcher');
  });
});
