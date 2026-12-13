import { describe, it, expect } from 'vitest';
import { stageIndexForTask } from './ChangePipelineBar';

describe('ChangePipelineBar', () => {
  it('maps kanban task statuses onto the 6-stage lifecycle pipeline', () => {
    expect(stageIndexForTask({ status: 'backlog' })).toEqual({ activeIndex: 0, failed: false });
    expect(stageIndexForTask({ status: 'todo' })).toEqual({ activeIndex: 1, failed: false });
    expect(stageIndexForTask({ status: 'review' })).toEqual({ activeIndex: 2, failed: false });
    expect(stageIndexForTask({ status: 'in-progress', run: { status: 'running' } as any })).toEqual({ activeIndex: 4, failed: false });
    expect(stageIndexForTask({ status: 'in-progress', run: { status: 'error' } as any })).toEqual({ activeIndex: 4, failed: true });
    expect(stageIndexForTask({ status: 'done' })).toEqual({ activeIndex: 5, failed: false });
  });
});
