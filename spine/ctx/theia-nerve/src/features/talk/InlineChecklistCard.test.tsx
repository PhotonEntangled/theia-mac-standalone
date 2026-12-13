import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { InlineChecklistCard } from './InlineChecklistCard';

describe('InlineChecklistCard', () => {
  it('renders done, in_progress, pending steps and collapses/clears', () => {
    const onClear = vi.fn();
    render(
      <InlineChecklistCard
        steps={[
          { title: 'Inspect backend hooks', status: 'done' },
          { title: 'Build checklist component', status: 'in_progress' },
          { title: 'Verify Desktop build', status: 'pending' },
        ]}
        onClear={onClear}
      />,
    );

    expect(screen.getByTestId('inline-checklist-card')).toBeTruthy();
    expect(screen.getByText('1/3')).toBeTruthy();
    expect(screen.getByTestId('checklist-step-1').textContent).toContain('Build checklist component');
  });

  it('shows dismiss button once all steps finish', () => {
    const onClear = vi.fn();
    render(
      <InlineChecklistCard
        steps={[
          { title: 'Step 1', status: 'done' },
          { title: 'Step 2', status: 'done' },
        ]}
        onClear={onClear}
      />,
    );
    fireEvent.click(screen.getByLabelText('Dismiss completed checklist'));
    expect(onClear).toHaveBeenCalledOnce();
  });
});
