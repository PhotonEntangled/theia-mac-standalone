import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ExecutionTracePanel } from './ExecutionTracePanel';
import type { ExecutionTraceData } from './types';

const trace: ExecutionTraceData = {
  thinking: 'Compare the two readings.',
  thinkingDone: true,
  reasoningMs: 3000,
  tools: [
    { callId: 'server', name: 'run_server_cmd', status: 'ok', argsPreview: '{"command":"pwd"}', outputPreview: '/srv' },
    { callId: 'card', name: 'kanban_create', status: 'ok' },
  ],
};

describe('ExecutionTracePanel disclosures', () => {
  it.each([true, false])('opens no reasoning or tool detail by default (live: %s)', (isLive) => {
    render(<ExecutionTracePanel trace={trace} isLive={isLive} />);
    const thought = screen.getByTestId('trace-thinking');
    const tool = screen.getByTestId('trace-tool-server');
    const card = screen.getByTestId('trace-tool-card');
    expect(thought).not.toHaveAttribute('open');
    expect(tool).not.toHaveAttribute('open');
    expect(card).not.toHaveAttribute('open');
    fireEvent.click(within(thought).getByText('Thought for 3s'));
    expect(thought).toHaveAttribute('open');
    expect(tool).not.toHaveAttribute('open');
    fireEvent.click(within(tool).getByText('Ran server command'));
    expect(tool).toHaveAttribute('open');
    expect(tool).toHaveTextContent('/srv');
    expect(card).not.toHaveAttribute('open');
  });

  it('keeps an explicitly opened row open across live tool updates', () => {
    const live: ExecutionTraceData = { thinking: '', tools: [{ callId: 'server', name: 'run_server_cmd', status: 'running' }] };
    const { rerender } = render(<ExecutionTracePanel trace={live} isLive />);
    fireEvent.click(screen.getByText('Running server command'));
    rerender(<ExecutionTracePanel trace={{ ...live, tools: [{ ...live.tools[0], liveOutput: 'First line' }] }} isLive />);
    expect(screen.getByTestId('trace-tool-server')).toHaveAttribute('open');
    expect(screen.getByText('First line')).toBeInTheDocument();
  });
});
