import { fireEvent, render, screen } from '@testing-library/react';
import { Popover } from 'radix-ui';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { WorkspaceMenuTrigger } from './WorkspaceMenuTrigger';

describe('WorkspaceMenuTrigger', () => {
  it('opens the workspace menu on a deliberate tap', () => {
    const onToggle = vi.fn();
    render(<WorkspaceMenuTrigger open={false} onToggle={onToggle} />);
    const trigger = screen.getByTestId('workspace-menu-trigger');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
    fireEvent.click(trigger);
    expect(onToggle).toHaveBeenCalledExactlyOnceWith();
  });

  it('does not open the menu when a drag scrolls the control strip', () => {
    const onToggle = vi.fn();
    render(<WorkspaceMenuTrigger open={false} onToggle={onToggle} />);
    const trigger = screen.getByTestId('workspace-menu-trigger');
    fireEvent.pointerDown(trigger, { clientX: 100, clientY: 40 });
    fireEvent.pointerUp(trigger, { clientX: 52, clientY: 44 });
    // iOS fires a trailing click after a short swipe on a button — it must not open the menu.
    fireEvent.click(trigger);
    expect(onToggle).not.toHaveBeenCalled();
  });

  it('resets drag state cleanly after pointerCancel so a subsequent tap works', () => {
    const onToggle = vi.fn();
    render(<WorkspaceMenuTrigger open={false} onToggle={onToggle} />);
    const trigger = screen.getByTestId('workspace-menu-trigger');
    fireEvent.pointerDown(trigger, { clientX: 100, clientY: 40 });
    fireEvent.pointerCancel(trigger);
    fireEvent.click(trigger);
    expect(onToggle).toHaveBeenCalledExactlyOnceWith();
  });

  it('reflects open state and toggles once from the keyboard', () => {
    const onToggle = vi.fn();
    render(<WorkspaceMenuTrigger open onToggle={onToggle} />);
    const trigger = screen.getByTestId('workspace-menu-trigger');
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    fireEvent.keyDown(trigger, { key: 'Enter' });
    expect(onToggle).toHaveBeenCalledExactlyOnceWith();
  });

  it('forwards ref and opens/closes Radix Popover.Content on deliberate taps while blocking swipes', () => {
    const triggerRef = createRef<HTMLButtonElement>();
    render(
      <Popover.Root>
        <Popover.Trigger asChild>
          <WorkspaceMenuTrigger ref={triggerRef} />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content data-testid="workspace-menu-content">Menu</Popover.Content>
        </Popover.Portal>
      </Popover.Root>,
    );

    const trigger = screen.getByTestId('workspace-menu-trigger');
    expect(triggerRef.current).toBe(trigger);
    expect(screen.queryByTestId('workspace-menu-content')).not.toBeInTheDocument();

    // Drag across the control strip > 12px must NOT open the popover
    fireEvent.pointerDown(trigger, { clientX: 100, clientY: 40 });
    fireEvent.pointerUp(trigger, { clientX: 52, clientY: 44 });
    fireEvent.click(trigger);
    expect(screen.queryByTestId('workspace-menu-content')).not.toBeInTheDocument();

    // First deliberate tap opens Popover.Content
    fireEvent.pointerDown(trigger, { clientX: 100, clientY: 40 });
    fireEvent.pointerUp(trigger, { clientX: 101, clientY: 40 });
    fireEvent.click(trigger);
    expect(screen.getByTestId('workspace-menu-content')).toBeInTheDocument();

    // Second deliberate tap closes Popover.Content
    fireEvent.pointerDown(trigger, { clientX: 100, clientY: 40 });
    fireEvent.pointerUp(trigger, { clientX: 100, clientY: 41 });
    fireEvent.click(trigger);
    expect(screen.queryByTestId('workspace-menu-content')).not.toBeInTheDocument();
  });
});
