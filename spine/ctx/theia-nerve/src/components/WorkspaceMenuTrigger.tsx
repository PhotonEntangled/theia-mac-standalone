import { forwardRef, useRef, type ButtonHTMLAttributes } from 'react';
import { Ellipsis } from 'lucide-react';

interface WorkspaceMenuTriggerProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  open?: boolean;
  onToggle?: () => void;
}

/**
 * Ellipsis button that opens THEIA's workspace menu on mobile Talk.
 *
 * Uses `forwardRef` and spreads button props so Radix `<Popover.Trigger asChild>`
 * can attach its positioning ref, click/pointer handlers, and aria attributes.
 * Suppresses trailing clicks after >12px drags so swiping the HUD strip scrolls
 * cleanly without accidentally opening the menu on iOS.
 */
export const WorkspaceMenuTrigger = forwardRef<HTMLButtonElement, WorkspaceMenuTriggerProps>(
  function WorkspaceMenuTrigger(
    {
      open,
      onToggle,
      onPointerDown,
      onPointerUp,
      onPointerCancel,
      onClick,
      onKeyDown,
      className,
      type = 'button',
      ...rest
    },
    ref,
  ) {
    const pointerStartRef = useRef<{ x: number; y: number } | null>(null);
    const suppressClickRef = useRef(false);

    return (
      <button
        ref={ref}
        type={type}
        aria-label="Workspace menu"
        aria-haspopup="dialog"
        aria-expanded={open ?? rest['aria-expanded']}
        data-testid="workspace-menu-trigger"
        {...rest}
        onPointerDown={(event) => {
          suppressClickRef.current = false;
          pointerStartRef.current = { x: event.clientX, y: event.clientY };
          onPointerDown?.(event);
        }}
        onPointerUp={(event) => {
          const start = pointerStartRef.current;
          pointerStartRef.current = null;
          // Swipe on the control strip: suppress the trailing click so it
          // scrolls the strip instead of popping the menu open.
          if (start && (Math.abs(event.clientX - start.x) > 12 || Math.abs(event.clientY - start.y) > 12)) {
            suppressClickRef.current = true;
          }
          onPointerUp?.(event);
        }}
        onPointerCancel={(event) => {
          pointerStartRef.current = null;
          suppressClickRef.current = false;
          onPointerCancel?.(event);
        }}
        onClick={(event) => {
          if (suppressClickRef.current) {
            suppressClickRef.current = false;
            event.preventDefault();
            event.stopPropagation();
            return;
          }
          onClick?.(event);
          onToggle?.();
        }}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (onToggle && (event.key === 'Enter' || event.key === ' ')) {
            event.preventDefault();
            onToggle();
          }
        }}
        className={
          className ??
          'ml-auto grid size-9 shrink-0 cursor-pointer place-items-center rounded-md border border-cyan-500/25 bg-[#07111c] text-cyan-200 transition-colors hover:border-cyan-400/50 hover:bg-cyan-500/15'
        }
      >
        <Ellipsis aria-hidden="true" className="size-4" />
      </button>
    );
  },
);
