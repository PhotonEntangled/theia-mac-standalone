import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { HarnessTelemetryStrip } from './HarnessInspectorTabs';

describe('HarnessTelemetryStrip', () => {
  it('renders all 6 Level-3 observability KPIs with formatted values', () => {
    render(
      <HarnessTelemetryStrip
        telemetry={{
          spendUsd: 1.425,
          dailySpendUsd: 0.34,
          tokensIn: 145200,
          tokensReasoning: 12400,
          tokensOut: 28900,
          turns: 42,
          errors: 2,
          avgRunMs: 74500,
          completedRunsCount: 6,
          updatedAt: Date.now(),
        }}
      />,
    );

    expect(screen.getByTestId('harness-telemetry-strip')).toBeTruthy();
    expect(screen.getByTestId('kpi-spend').textContent).toContain('$1.425');
    expect(screen.getByTestId('kpi-tokens-in').textContent).toContain('145.2k');
    expect(screen.getByTestId('kpi-tokens-out').textContent).toContain('28.9k');
    expect(screen.getByTestId('kpi-turns').textContent).toContain('42');
    expect(screen.getByTestId('kpi-errors').textContent).toContain('2');
    expect(screen.getByTestId('kpi-avg-run').textContent).toContain('1m 15s');
  });

  it('renders nothing when telemetry is absent', () => {
    const { container } = render(<HarnessTelemetryStrip telemetry={null} />);
    expect(container.firstChild).toBeNull();
  });
});
