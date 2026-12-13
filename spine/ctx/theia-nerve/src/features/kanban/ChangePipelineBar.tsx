import type { KanbanTask } from './types';

export const PIPELINE_STAGES = [
  'detected',
  'drafted',
  'asked',
  'approved',
  'trial',
  'promoted',
] as const;

export type PipelineStage = (typeof PIPELINE_STAGES)[number];

export function stageIndexForTask(task: Pick<KanbanTask, 'status' | 'run'>): {
  activeIndex: number;
  failed: boolean;
} {
  const runStatus = task.run?.status;
  const failed = runStatus === 'error' || runStatus === 'aborted';
  if (task.status === 'done') return { activeIndex: 5, failed: false };
  if (task.status === 'review') return { activeIndex: 2, failed };
  if (task.status === 'in-progress') return { activeIndex: 4, failed };
  if (task.status === 'todo') return { activeIndex: 1, failed };
  return { activeIndex: 0, failed };
}

export function ChangePipelineBar({ task }: { task: Pick<KanbanTask, 'status' | 'run'> }) {
  const { activeIndex, failed } = stageIndexForTask(task);

  return (
    <div
      aria-label="Change lifecycle pipeline"
      className="mb-4 rounded-lg border border-border/60 bg-muted/20 px-3 py-2.5"
    >
      <div className="flex items-center justify-between gap-1">
        {PIPELINE_STAGES.map((stage, idx) => {
          const done = idx < activeIndex || (idx === 5 && activeIndex === 5);
          const current = idx === activeIndex && idx < 5;
          const dotClass = current && failed
            ? 'bg-red-500 ring-2 ring-red-500/40'
            : current
              ? 'bg-cyan-400 ring-2 ring-cyan-400/40'
              : done
                ? 'bg-emerald-400'
                : 'bg-muted-foreground/30';
          const textClass = current && failed
            ? 'text-red-400 font-semibold'
            : current
              ? 'text-cyan-300 font-semibold'
              : done
                ? 'text-foreground/85'
                : 'text-muted-foreground/60';
          return (
            <div key={stage} className="flex flex-1 items-center">
              <div className="flex flex-col items-center gap-1">
                <span className={`h-2 w-2 rounded-full ${dotClass}`} />
                <span className={`text-[10px] tracking-wide ${textClass}`}>{stage}</span>
              </div>
              {idx < PIPELINE_STAGES.length - 1 && (
                <div
                  className={`mx-1 mb-3.5 h-[1px] flex-1 ${
                    idx < activeIndex ? 'bg-emerald-400/60' : 'bg-border/60'
                  }`}
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
