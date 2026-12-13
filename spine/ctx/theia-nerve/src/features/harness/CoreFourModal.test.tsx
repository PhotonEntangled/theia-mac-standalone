import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { CoreFourModal } from './CoreFourModal';

describe('CoreFourModal', () => {
  it('renders IndyDevDan Core Four sidebar and switches between Agent, Prompt, and Traces panels', () => {
    const onClose = vi.fn();
    render(
      <CoreFourModal
        open
        onClose={onClose}
        initialStatus={{
          activeMode: 'auto',
          activeModel: 'deepseek/deepseek-v4.1-flash-1017',
          jevModel: 'google/gemini-2.5-flash-lite',
          securityLevel: 'L3_DEV',
          shellEnabled: true,
          toolsEnabled: ['ask_jev_file', 'search_vault', 'kanban_create'],
          contextGauge: { estimatedTokens: 24000, maxContextTokens: 128000, utilizationPct: 19, stage: 'normal' },
        }}
        initialPromptBlocks={{
          totalTokens: 1250,
          blocks: [
            {
              id: 'SOUL.md',
              label: 'Soul & Worldview',
              category: 'core',
              path: '/srv/aletheia/prompts/SOUL.md',
              bytes: 2540,
              estimatedTokens: 635,
              content: '# THEIA Soul',
            },
          ],
        }}
        initialOverview={{
          ok: true,
          telemetry: {
            spendUsd: 0.51,
            dailySpendUsd: 0.34,
            tokensIn: 1450000,
            tokensReasoning: 33000,
            tokensOut: 225000,
            turns: 180,
            errors: 2,
            avgRunMs: 183000,
            completedRunsCount: 13,
            updatedAt: Date.now(),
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
            dlqCount: 2,
            dlqItems: [],
            ntfyConfigured: false,
            securityLevel: 'L3_DEV',
            shellEnabled: true,
          },
        } as never}
      />,
    );

    expect(screen.getByTestId('c4-panel-agent')).toBeTruthy();
    expect(screen.getByText('3 tools on')).toBeTruthy();

    fireEvent.click(screen.getByTestId('c4-nav-prompt'));
    expect(screen.getByTestId('prompt-block-SOUL.md')).toBeTruthy();

    fireEvent.click(screen.getByTestId('c4-nav-traces'));
    expect(screen.getByTestId('harness-telemetry-strip')).toBeTruthy();
  });
});
