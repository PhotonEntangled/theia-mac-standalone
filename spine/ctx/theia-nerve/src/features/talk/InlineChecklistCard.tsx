import { useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronUp, Circle, Loader2, MinusCircle, X, XCircle } from 'lucide-react';

export type PlanStepStatus = 'pending' | 'in_progress' | 'done' | 'failed' | 'skipped';

export interface PlanStepItem {
  title: string;
  status: PlanStepStatus;
}

function StepIcon({ status }: { status: PlanStepStatus }) {
  switch (status) {
    case 'done':
      return <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400/85" />;
    case 'in_progress':
      return <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-cyan-400" />;
    case 'failed':
      return <XCircle className="h-3.5 w-3.5 shrink-0 text-[#ef4444]" />;
    case 'skipped':
      return <MinusCircle className="h-3.5 w-3.5 shrink-0 text-slate-500" />;
    default:
      return <Circle className="h-3.5 w-3.5 shrink-0 text-slate-500" />;
  }
}

export function InlineChecklistCard({
  steps,
  onClear,
}: {
  steps: PlanStepItem[];
  onClear?: () => void;
}) {
  const [collapsed, setCollapsed] = useState(false);

  if (!steps || steps.length === 0) return null;

  const doneCount = steps.filter((s) => s.status === 'done').length;
  const activeStep = steps.find((s) => s.status === 'in_progress');
  const allFinished = steps.every((s) => s.status === 'done' || s.status === 'skipped');

  return (
    <div
      data-testid="inline-checklist-card"
      className="rounded-xl border border-cyan-500/25 bg-[#07111c]/95 px-3 py-2 text-slate-100 shadow-[0_0_16px_rgba(34,211,238,0.08)]"
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setCollapsed((c) => !c)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
        >
          {activeStep ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-cyan-400" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
          )}
          <span className="truncate font-mono text-[0.72rem] font-medium text-cyan-100">
            {activeStep ? activeStep.title : `Task Checklist (${doneCount}/${steps.length})`}
          </span>
          <span className="shrink-0 font-mono text-[0.65rem] text-cyan-400/80">
            {doneCount}/{steps.length}
          </span>
          {collapsed ? (
            <ChevronUp className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          )}
        </button>

        {allFinished && onClear && (
          <button
            type="button"
            onClick={onClear}
            title="Dismiss completed checklist"
            aria-label="Dismiss completed checklist"
            className="grid h-5 w-5 shrink-0 cursor-pointer place-items-center rounded text-slate-400 hover:bg-cyan-500/15 hover:text-cyan-200"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {!collapsed && (
        <ul className="mt-2 space-y-1.5 border-t border-cyan-500/15 pt-2">
          {steps.map((step, idx) => (
            <li
              key={`${idx}-${step.title}`}
              data-testid={`checklist-step-${idx}`}
              className="flex items-center gap-2 text-[0.78rem] leading-snug"
            >
              <StepIcon status={step.status} />
              <span
                className={
                  step.status === 'done'
                    ? 'text-slate-400'
                    : step.status === 'in_progress'
                      ? 'font-medium text-cyan-50'
                      : step.status === 'failed'
                        ? 'text-[#fca5a5]'
                        : step.status === 'skipped'
                          ? 'line-through text-slate-500'
                          : 'text-slate-300'
                }
              >
                {step.title}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
