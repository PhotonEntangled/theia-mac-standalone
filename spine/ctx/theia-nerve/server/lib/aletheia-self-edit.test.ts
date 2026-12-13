import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertNoProtectedPaths,
  createSelfEditRun,
  rejectSelfEditRun,
  verifySelfEditRun,
} from './aletheia-self-edit.js';

const tmpDirs: string[] = [];
function makeStorePath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'theia-self-edit-'));
  tmpDirs.push(dir);
  return path.join(dir, 'self-edit-runs.json');
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('aletheia-self-edit deterministic pipeline', () => {
  it('L0 hard-blocks SOUL.md, .env, .ssh, and systemd unit paths', async () => {
    expect(() => assertNoProtectedPaths(['/srv/aletheia/prompts/SOUL.md'])).toThrow(/Protected path/);
    expect(() => assertNoProtectedPaths(['.env.production'])).toThrow(/Protected path/);
    await expect(
      createSelfEditRun({
        goal: 'Edit SOUL.md instructions',
        skipGitForTests: true,
        storePath: makeStorePath(),
      }),
    ).rejects.toThrow(/Protected path/);
  });

  it('tracks debugAttempts -> debug_needed -> bail_out when checks repeatedly fail', async () => {
    const storePath = makeStorePath();
    const run = await createSelfEditRun({
      goal: 'Fix route handler typing',
      targetFiles: ['server/routes/aletheia-api.ts'],
      maxDebugAttempts: 2,
      skipGitForTests: true,
      storePath,
    });
    expect(run.status).toBe('worktree_ready');

    const failRunner = {
      inspectDiff: async () => ({
        changedFiles: ['server/routes/aletheia-api.ts'],
        diffStat: '1 file changed',
        diffPreview: '+ const x: string = 123;',
      }),
      runChecks: async () => ({
        tsc: { command: 'npx tsc --noEmit', exitCode: 2, durationMs: 120, outputTail: 'TS2322 error' },
      }),
    };

    const r1 = await verifySelfEditRun(run.id, { storePath, runner: failRunner });
    expect(r1.status).toBe('debug_needed');
    expect(r1.debugAttempts).toBe(1);

    const r2 = await verifySelfEditRun(run.id, { storePath, runner: failRunner });
    expect(r2.status).toBe('bail_out');
    expect(r2.bailOut?.couldNotVerify).toContain('tsc --noEmit');
  });

  it('transitions clean verified worktree diffs -> independent review -> awaiting_gate_a and supports reject', async () => {
    const storePath = makeStorePath();
    const run = await createSelfEditRun({
      goal: 'Add telemetry formatting helper',
      targetFiles: ['src/features/harness/HarnessInspectorTabs.tsx'],
      skipGitForTests: true,
      storePath,
    });

    const verified = await verifySelfEditRun(run.id, {
      storePath,
      runner: {
        inspectDiff: async () => ({
          changedFiles: ['src/features/harness/HarnessInspectorTabs.tsx'],
          diffStat: '1 file changed, 5 insertions(+)',
          diffPreview: '+ export const clean = true;',
        }),
        runChecks: async () => ({
          tsc: { command: 'npx tsc --noEmit', exitCode: 0, durationMs: 90, outputTail: '' },
          vitest: { command: 'npx vitest run', exitCode: 0, durationMs: 110, outputTail: '2 passed' },
        }),
        runReview: async () => ({
          reviewer: 'independent-code-reviewer',
          score: 0.96,
          band: 'auto',
          summary: 'Scoped diff passes all harness checks.',
          findings: ['No protected files touched'],
          approved: true,
        }),
      },
    });
    expect(verified.status).toBe('awaiting_gate_a');
    expect(verified.review?.score).toBeCloseTo(0.96, 2);

    const rejected = await rejectSelfEditRun(run.id, { storePath, skipGitForTests: true });
    expect(rejected.status).toBe('rejected');
  });
});
