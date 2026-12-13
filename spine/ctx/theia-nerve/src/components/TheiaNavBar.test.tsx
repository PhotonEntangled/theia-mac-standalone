import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { TheiaNavBar } from './TheiaNavBar';
import type { TheiaPrimaryView } from './TheiaNavBar';

function renderNavBar(variant: 'bar' | 'popover') {
  const onViewChange = vi.fn<(view: TheiaPrimaryView) => void>();
  render(
    <TheiaNavBar
      variant={variant}
      activeView="talk"
      onViewChange={onViewChange}
      connectionState="connected"
    />,
  );
  return { onViewChange };
}

describe('TheiaNavBar', () => {
  it('bar variant is pinned top chrome that reserves the island safe-area inset', () => {
    renderNavBar('bar');
    const bar = screen.getByTestId('theia-nav-bar');
    expect(bar).toHaveAttribute('data-variant', 'bar');
    expect(bar.className).toContain('sticky');
    expect(bar.className).toContain('top-0');
    expect(bar.className).toContain('theia-top-inset-fallback');
    expect(bar.className).toContain('env(safe-area-inset-top)');
  });

  it('popover variant floats without the safe-area strip or stickiness', () => {
    renderNavBar('popover');
    const bar = screen.getByTestId('theia-nav-bar');
    expect(bar).toHaveAttribute('data-variant', 'popover');
    expect(bar.className).not.toContain('sticky');
    expect(bar.className).not.toContain('theia-top-inset-fallback');
    expect(bar.className).not.toContain('safe-area-inset-top');
    expect(bar.className).toContain('pt-1.5');
  });

  it('popover variant still navigates between primary views', () => {
    const { onViewChange } = renderNavBar('popover');
    fireEvent.click(screen.getByTestId('nav-hud'));
    expect(onViewChange).toHaveBeenCalledExactlyOnceWith('hud');
  });
});
