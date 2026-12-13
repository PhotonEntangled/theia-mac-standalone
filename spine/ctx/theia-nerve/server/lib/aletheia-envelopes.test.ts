import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createStopBriefing,
  decideStopBriefing,
  deleteStopBriefing,
  getPendingBriefingsCount,
  listStopBriefings,
  runGateRepairLoop,
  validateWorkerEnvelope,
  type WorkerEnvelope,
} from './aletheia-envelopes.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeValidEnvelope(overrides: Partial<WorkerEnvelope> = {}): WorkerEnvelope {
  return {
    runId: 'sbx-042',
    taskTitle: 'Audit harness stop-briefing pipeline',
    status: 'AI_PROPOSED',
    summary: 'Validated typed envelope schema and atomic persistence with zero regressions.',
    artifacts: [
      {
        path: '/srv/aletheia/stack/theia-nerve/server/lib/aletheia-envelopes.ts',
        kind: 'code',
        bytes: 4096,
        verified: true,
      },
    ],
    receipts: {
      phases: ['Plan', 'Build', 'Gate'],
      testsPassed: 12,
      testsTotal: 12,
      spendUsd: 0.04,
      durationSec: 42,
    },
    findings: [
      { code: 'F1', text: 'Deterministic L0 validator blocks 0-byte artifacts and Gate A violations.' },
    ],
    risks: [
      { code: 'R1', text: 'Linked durable-pi session resume requires live dpi-backend.' },
    ],
    decisions: [
      {
        code: 'D1',
        prompt: 'Promote staged Stop-Briefing pipeline?',
        options: [
          { code: 'O1', label: 'Approve and Merge', recommended: true },
          { code: 'O2', label: 'Keep in Sandbox' },
        ],
      },
    ],
    visualArtifact: {
      kind: 'table',
      content: '| Check | Status |\n| --- | --- |\n| L0 Gate | PASS |',
    },
    ...overrides,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('aletheia-envelopes: validateWorkerEnvelope', () => {
  it('accepts a valid AI_PROPOSED envelope (object and fenced JSON string)', () => {
    const env = makeValidEnvelope();
    const resObj = validateWorkerEnvelope(env);
    expect(resObj.ok).toBe(true);
    if (resObj.ok) {
      expect(resObj.envelope.runId).toBe('sbx-042');
      expect(resObj.envelope.status).toBe('AI_PROPOSED');
      expect(resObj.envelope.findings[0].code).toBe('F1');
    }

    const fenced = `Here is the structured report:\n\`\`\`json\n${JSON.stringify(env, null, 2)}\n\`\`\`\nDone.`;
    const resStr = validateWorkerEnvelope(fenced);
    expect(resStr.ok).toBe(true);
    if (resStr.ok) {
      expect(resStr.envelope.taskTitle).toBe(env.taskTitle);
    }
  });

  it('rejects 0-byte artifacts in payload and on disk when checkDisk is true', () => {
    const zeroPayload = makeValidEnvelope({
      artifacts: [{ path: '/srv/aletheia/worktrees/empty.md', kind: 'report', bytes: 0 }],
    });
    const resPayload = validateWorkerEnvelope(zeroPayload);
    expect(resPayload.ok).toBe(false);
    if (!resPayload.ok) {
      expect(resPayload.violations.some((v) => v.code === 'ZERO_BYTE_ARTIFACT')).toBe(true);
    }

    const dir = makeTempDir('aletheia-env-disk-');
    const emptyFile = path.join(dir, 'zero.md');
    const validFile = path.join(dir, 'nonempty.md');
    fs.writeFileSync(emptyFile, '', 'utf-8');
    fs.writeFileSync(validFile, 'verified content\n', 'utf-8');

    const resDiskZero = validateWorkerEnvelope(
      makeValidEnvelope({ artifacts: [{ path: emptyFile, kind: 'report' }] }),
      { checkDisk: true, allowedRoots: [dir] },
    );
    expect(resDiskZero.ok).toBe(false);
    if (!resDiskZero.ok) {
      expect(resDiskZero.violations.some((v) => v.code === 'ZERO_BYTE_ARTIFACT')).toBe(true);
    }

    const resDiskMissing = validateWorkerEnvelope(
      makeValidEnvelope({ artifacts: [{ path: path.join(dir, 'missing.md'), kind: 'report' }] }),
      { checkDisk: true, allowedRoots: [dir] },
    );
    expect(resDiskMissing.ok).toBe(false);
    if (!resDiskMissing.ok) {
      expect(resDiskMissing.violations.some((v) => v.code === 'ARTIFACT_MISSING')).toBe(true);
    }

    const resDiskValid = validateWorkerEnvelope(
      makeValidEnvelope({ artifacts: [{ path: validFile, kind: 'report' }] }),
      { checkDisk: true, allowedRoots: [dir] },
    );
    expect(resDiskValid.ok).toBe(true);
    if (resDiskValid.ok) {
      expect(resDiskValid.envelope.artifacts[0].verified).toBe(true);
      expect(resDiskValid.envelope.artifacts[0].bytes).toBeGreaterThan(0);
    }
  });

  it('rejects Gate A self-promotion to HUMAN_REVIEWED', () => {
    const raw = {
      ...makeValidEnvelope(),
      status: 'HUMAN_REVIEWED',
    };
    const res = validateWorkerEnvelope(raw);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.violations.some((v) => v.code === 'GATE_A_VIOLATION')).toBe(true);
    }
  });
});

describe('aletheia-envelopes: runGateRepairLoop (O-03)', () => {
  it('re-prompts the same live sessionId on validation failure and succeeds without cold restart', async () => {
    const dir = makeTempDir('aletheia-repair-');
    const logPath = path.join(dir, 'theia-dev.jsonl');
    const seenSessionIds: string[] = [];
    const seenPrompts: string[] = [];

    const brokenInitial = {
      ...makeValidEnvelope(),
      status: 'HUMAN_REVIEWED',
      artifacts: [],
    };

    const repairedValid = makeValidEnvelope({ status: 'AI_PROPOSED' });

    const outcome = await runGateRepairLoop({
      sessionId: 'dpi-live-session-99',
      rawOutput: brokenInitial,
      maxRepairs: 2,
      logPath,
      repromptSession: async ({ sessionId, repairPrompt }) => {
        seenSessionIds.push(sessionId);
        seenPrompts.push(repairPrompt);
        return `\`\`\`json\n${JSON.stringify(repairedValid)}\n\`\`\``;
      },
    });

    expect(outcome.ok).toBe(true);
    expect(outcome.repaired).toBe(true);
    expect(outcome.attempts).toBe(1);
    expect(outcome.sessionId).toBe('dpi-live-session-99');
    expect(seenSessionIds).toEqual(['dpi-live-session-99']);
    expect(seenPrompts[0]).toContain('GATE_A_VIOLATION');
    expect(seenPrompts[0]).toContain('EMPTY_ARTIFACTS');

    const logLines = fs.readFileSync(logPath, 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
    expect(logLines.some((e) => e.event === 'gate_repair' && e.phase === 'reprompt')).toBe(true);
    expect(logLines.some((e) => e.event === 'gate_repair' && e.phase === 'resolved')).toBe(true);
  });

  it('stops after maxRepairs when output stays invalid', async () => {
    const dir = makeTempDir('aletheia-repair-fail-');
    const logPath = path.join(dir, 'theia-dev.jsonl');
    let calls = 0;

    const outcome = await runGateRepairLoop({
      sessionId: 'dpi-live-session-100',
      rawOutput: 'not json at all',
      maxRepairs: 2,
      logPath,
      repromptSession: async () => {
        calls += 1;
        return '{"bad": true}';
      },
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.repaired).toBe(false);
    expect(outcome.attempts).toBe(2);
    expect(calls).toBe(2);
    expect(outcome.violations.length).toBeGreaterThan(0);
  });
});

describe('aletheia-envelopes: Stop-Briefing persistence and decision audit trail', () => {
  it('persists staged briefings atomically, tracks pendingCount, and records decisions', () => {
    const dir = makeTempDir('aletheia-store-');
    const storePath = path.join(dir, 'stop-briefings.json');
    const logPath = path.join(dir, 'theia-dev.jsonl');

    const created = createStopBriefing(
      makeValidEnvelope(),
      { sessionId: 'dpi-sess-7', source: 'worker', storePath, logPath },
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    expect(created.briefing.lifecycle).toBe('pending');
    expect(created.pendingCount).toBe(1);
    expect(getPendingBriefingsCount(storePath)).toBe(1);

    const listed = listStopBriefings(storePath);
    expect(listed.briefings).toHaveLength(1);
    expect(listed.pendingCount).toBe(1);

    const decided = decideStopBriefing(
      created.briefing.id,
      {
        action: 'option',
        decisionCode: 'D1',
        optionCode: 'O1',
        note: 'Ship it.',
        resumedSession: true,
      },
      { storePath, logPath },
    );
    expect(decided.ok).toBe(true);
    if (!decided.ok) return;

    expect(decided.briefing.lifecycle).toBe('option_selected');
    expect(decided.briefing.decision?.decisionCode).toBe('D1');
    expect(decided.briefing.decision?.optionCode).toBe('O1');
    expect(decided.briefing.decisionHistory).toHaveLength(1);
    expect(decided.pendingCount).toBe(0);
    expect(getPendingBriefingsCount(storePath)).toBe(0);

    const logLines = fs.readFileSync(logPath, 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
    const decisionLog = logLines.find((e) => e.event === 'briefing_decision');
    expect(decisionLog).toBeDefined();
    expect(decisionLog.briefingId).toBe(created.briefing.id);
    expect(decisionLog.optionCode).toBe('O1');

    expect(deleteStopBriefing(created.briefing.id, storePath)).toBe(true);
    expect(listStopBriefings(storePath).briefings).toHaveLength(0);
  });

  it('supports default-deny defer action before final approval', () => {
    const localTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-briefings-defer-'));
    const storePath = path.join(localTmpDir, 'stop-briefings-defer.json');
    const logPath = path.join(localTmpDir, 'dev-defer.jsonl');

    const created = createStopBriefing(
      makeValidEnvelope({ runId: 'run-defer-01', taskTitle: 'Defer test task' }),
      { source: 'worker', storePath, logPath, notify: false },
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const deferred = decideStopBriefing(
      created.briefing.id,
      { action: 'defer', note: 'Review after standup' },
      { storePath, logPath },
    );
    expect(deferred.ok).toBe(true);
    if (!deferred.ok) return;
    expect(deferred.briefing.lifecycle).toBe('deferred');
    expect(deferred.briefing.decision?.action).toBe('defer');
    expect(deferred.pendingCount).toBe(0);

    const approved = decideStopBriefing(
      created.briefing.id,
      { action: 'approve', note: 'Approved on second review', resumedSession: true },
      { storePath, logPath },
    );
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;
    expect(approved.briefing.lifecycle).toBe('approved');
    expect(approved.briefing.decisionHistory).toHaveLength(2);
  });
});
