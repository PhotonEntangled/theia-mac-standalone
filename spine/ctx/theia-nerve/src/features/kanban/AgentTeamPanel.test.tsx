import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { AgentTeamPanel } from './AgentTeamPanel';

describe('AgentTeamPanel', () => {
  it('renders Lead presence strip, specialist cards, and inter-agent comms feed', () => {
    render(
      <AgentTeamPanel
        tasks={[]}
        initialOverview={{
          ok: true,
          specialists: {
            directory: '/srv/aletheia/prompts/specialists',
            totalCount: 2,
            enabledCount: 2,
            rosterCounts: { 'dark-factory': 1, debby: 1, kurzgesagt: 0, 'nz-tradies': 0 },
            errorCount: 0,
            errors: [],
            templates: [
              {
                id: 'backend-api-specialist',
                revision: 1,
                mode: 'dark-factory',
                allowed_modes: ['dark-factory'],
                role: 'Backend API diffs',
                model_tier: 'worker',
                resolvedModel: 'deepseek/deepseek-v4.1-flash-1017',
                vision: false,
                filesystem_access: 'scoped_write',
                allowed_tools: ['read_artifact', 'write_artifact'],
                denied_tools: [],
                read_roots: ['server'],
                write_roots: ['worktree/api'],
                max_tool_rounds: 6,
                independent_of: null,
                gate_policy: 'AI_PROPOSED_GATE_A',
                enabled: true,
                verification_rubric: ['Check'],
              },
              {
                id: 'citation-verifier',
                revision: 1,
                mode: 'debby',
                allowed_modes: ['debby'],
                role: 'Verify primary citations',
                model_tier: 'value',
                resolvedModel: 'z-ai/glm-5.3-flash',
                vision: false,
                filesystem_access: 'read_only',
                allowed_tools: ['read_artifact'],
                denied_tools: [],
                read_roots: ['vault'],
                write_roots: [],
                max_tool_rounds: 6,
                independent_of: 'manuscript-editor',
                gate_policy: 'AI_PROPOSED_GATE_A',
                enabled: true,
                verification_rubric: ['Verify'],
              },
            ],
          },
          rules: { promptFiles: [], memoryRuleFiles: [], bootReceipt: null },
          skills: { version: 1, updatedAt: null, skills: [] },
          consolidations: {
            version: 1,
            updated_at: null,
            model: null,
            editorial_state: 'AI_PROPOSED',
            auto_apply: false,
            audit_summary: '',
            counts: { pending: 0, approved: 0, dismissed: 0 },
            proposals: [],
          },
          leases: { activeCount: 0, leases: [] },
          budget: {
            dailyCapUsd: 5,
            perRunCapUsd: 1,
            dailySpentUsd: 0.34,
            dailyRemainingUsd: 4.66,
            dailyUtilizationPct: 6.8,
            dlqCount: 0,
            dlqItems: [],
            ntfyConfigured: false,
            securityLevel: 'L3_DEV',
            shellEnabled: true,
          },
        } as never}
        initialNotifications={[
          {
            id: 'n-1',
            ts: Date.now() - 5000,
            kind: 'task_dispatched',
            severity: 'info',
            title: 'Task dispatched to backend-api-specialist',
            agent: 'backend-api-specialist',
          },
        ]}
      />,
    );

    expect(screen.getByTestId('agent-team-panel')).toBeTruthy();
    expect(screen.getByText('2/2 Specialists Enabled')).toBeTruthy();
    expect(screen.getByTestId('team-agent-backend-api-specialist')).toBeTruthy();
    expect(screen.getByTestId('team-comm-n-1')).toBeTruthy();

    fireEvent.click(screen.getByTestId('team-mode-debby'));
    expect(screen.queryByTestId('team-agent-backend-api-specialist')).toBeNull();
    expect(screen.getByTestId('team-agent-citation-verifier')).toBeTruthy();
  });
});
