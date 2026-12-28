export type ToolCategory =
  | 'explore'
  | 'edit'
  | 'command'
  | 'browser'
  | 'swarm'
  | 'memory'
  | 'other';

export interface TraceToolLike {
  callId: string;
  name: string;
  status: 'running' | 'ok' | 'error';
  round?: number;
  category?: ToolCategory;
  label?: string;
}

export type TimelineSegment =
  | {
      kind: 'narration';
      id: string;
      round: number;
      text: string;
      startedAt: number;
      synthetic?: boolean;
    }
  | {
      kind: 'tool_group';
      id: string;
      round: number;
      category: ToolCategory;
      label: string;
      toolCallIds: string[];
    };

export function groupLabelForCategory(category: ToolCategory, count: number): string {
  switch (category) {
    case 'explore':
      return count === 1 ? 'Explored' : `Explored (${count})`;
    case 'edit':
      return count === 1 ? 'Edited' : `Edited (${count})`;
    case 'command':
      return count === 1 ? 'Ran command' : `Ran ${count} commands`;
    case 'browser':
      return count === 1 ? 'Browser action' : `Browser (${count})`;
    case 'swarm':
      return count === 1 ? 'Swarm' : `Swarm (${count})`;
    case 'memory':
      return count === 1 ? 'Memory' : `Memory (${count})`;
    default:
      return count === 1 ? 'Step' : `${count} steps`;
  }
}

export function appendToolToTimeline(
  timeline: TimelineSegment[],
  tool: TraceToolLike,
): TimelineSegment[] {
  const next = timeline.map((item) =>
    item.kind === 'tool_group' ? { ...item, toolCallIds: [...item.toolCallIds] } : { ...item },
  );
  const cat = tool.category ?? 'other';
  const roundNum = tool.round ?? 0;
  const last = next[next.length - 1];
  if (last && last.kind === 'tool_group' && last.round === roundNum && last.category === cat) {
    if (!last.toolCallIds.includes(tool.callId)) {
      last.toolCallIds.push(tool.callId);
      last.label = groupLabelForCategory(cat, last.toolCallIds.length);
    }
    return next;
  }
  next.push({
    kind: 'tool_group',
    id: `tg-${roundNum}-${cat}-${next.length}`,
    round: roundNum,
    category: cat,
    label: groupLabelForCategory(cat, 1),
    toolCallIds: [tool.callId],
  });
  return next;
}
