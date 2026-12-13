import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SelfEditPipelinePanel } from './SelfEditPipelinePanel';

describe('SelfEditPipelinePanel', () => {
  it('renders 7 pipeline stages, independent review receipt, and Gate A promote control', () => {
    render(
      <SelfEditPipelinePanel
        initialRuns={[
          {
            id: 'se-demo-1',
            goal: 'Harden telemetry strip formatting',
            targetFiles: ['src/features/harness/HarnessInspectorTabs.tsx'],
            specialistId: 'frontend-ui-specialist',
            repoDir: '/srv/aletheia/stack/theia-nerve',
            baseBranch: 'phase2-obsidian-memory',
            baseCommitSha: 'abcdef1',
            branch: 'self-edit/se-demo-1',
            worktreePath: '/srv/aletheia/worktrees/self-edit-se-demo-1',
            status: 'awaiting_gate_a',
            stages: [
              { key: 'spec_gate', label: '1. Spec & Protected Gate', status: 'passed' },
              { key: 'worktree_isolate', label: '2. Worktree Isolate', status: 'passed' },
              { key: 'build_diff', label: '3. Specialist Diff', status: 'passed' },
              { key: 'deterministic_check', label: '4. Deterministic Checks', status: 'passed' },
              { key: 'debug_repair', label: '5. Debug Loop', status: 'skipped' },
              { key: 'independent_review', label: '6. Independent Review', status: 'passed' },
              { key: 'gate_a_promote', label: '7. Gate A Promote', status: 'awaiting_gate_a' },
            ],
            debugAttempts: 0,
            maxDebugAttempts: 2,
            diffStat: '1 file changed, 4 insertions(+)',
            changedFiles: ['src/features/harness/HarnessInspectorTabs.tsx'],
            diffPreview: '+ export const safe = true;',
            checks: {
              tsc: { command: 'npx tsc --noEmit', exitCode: 0, durationMs: 110, outputTail: '' },
            },
            review: {
              reviewer: 'independent-code-reviewer',
              score: 0.95,
              band: 'auto',
              summary: 'Scoped UI diff verified.',
              findings: ['Zero protected files modified'],
              approved: true,
            },
            createdAt: Date.now(),
            updatedAt: Date.now(),
          },
        ]}
      />,
    );

    expect(screen.getByTestId('self-edit-pipeline-panel')).toBeTruthy();
    expect(screen.getByTestId('self-edit-stage-gate_a_promote')).toBeTruthy();
    expect(screen.getByTestId('self-edit-review-card').textContent).toContain('95%');
    expect((screen.getByTestId('self-edit-promote-btn') as HTMLButtonElement).disabled).toBe(false);
  });
});
