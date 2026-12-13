import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import type { ExecutionToolTrace, ExecutionTraceData } from './types';

interface ExecutionTracePanelProps {
  trace: ExecutionTraceData;
  isLive: boolean;
  hasStreamText?: boolean;
  fallbackModelLabel?: string;
}

const toolLabels: Record<string, [running: string, done: string]> = {
  run_server_cmd: ['Running server command', 'Ran server command'],
  kanban_create: ['Creating Kanban card', 'Created Kanban card'],
  kanban_list: ['Checking Kanban board', 'Checked Kanban board'],
  dispatch_worker: ['Dispatching worker', 'Dispatched worker'],
  ask_jev_file: ['Screening file', 'Screened file'],
  web_search: ['Searching the web', 'Searched the web'],
  search_vault: ['Searching vault', 'Searched vault'],
  fetch_url: ['Fetching page', 'Fetched page'],
  open_source: ['Opening source', 'Opened source'],
  ingest_media: ['Processing media', 'Processed media'],
  self_compact: ['Compacting context', 'Compacted context'],
};

function formatElapsed(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)}ms` : `${Number((ms / 1000).toFixed(1))}s`;
}

const detailStyle = 'max-h-52 overflow-auto overscroll-contain whitespace-pre-wrap [overflow-wrap:anywhere] rounded-md bg-[#06070a] px-2.5 py-2 font-mono text-[0.72rem] leading-relaxed text-[#cbd5e1]';

function Disclosure({ label, meta, children, testId }: {
  label: string;
  meta?: string;
  children: ReactNode;
  testId: string;
}) {
  return (
    <details className="group min-w-0" data-testid={testId}>
      <summary className="flex min-h-8 cursor-pointer list-none items-center gap-1.5 rounded-md px-1.5 text-[0.76rem] text-[#cbd5e1] hover:bg-[#141720] focus-visible:outline-offset-[-2px] [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-[#94a3b8] group-open:rotate-90" />
        <span className="min-w-0 truncate">{label}</span>
        {meta && <span className="shrink-0 font-mono text-[0.68rem] text-[#94a3b8]">{meta}</span>}
      </summary>
      <div className="space-y-1 px-1.5 pb-1.5">{children}</div>
    </details>
  );
}

function ToolRow({ tool }: { tool: ExecutionToolTrace }) {
  const args = tool.argsPreview?.trim();
  let screenedFile: string | undefined;
  if (tool.name === 'ask_jev_file' && args) {
    try {
      const { path } = JSON.parse(args) as { path?: unknown };
      if (typeof path === 'string') screenedFile = path.split(/[/\\]/).at(-1)?.trim();
    } catch { /* previews may be truncated */ }
  }
  const [running, done] = toolLabels[tool.name] || [
    `Running ${tool.name.replaceAll('_', ' ')}`,
    `Ran ${tool.name.replaceAll('_', ' ')}`,
  ];
  const label = tool.status === 'running' ? screenedFile ? `Screening ${screenedFile}` : running : tool.status === 'error'
    ? `${running.replace(/^Running /, '').replace(/^./, c => c.toUpperCase())} · failed`
    : screenedFile ? `Screened ${screenedFile}` : done;
  const output = tool.status === 'running' ? tool.liveOutput : tool.outputPreview || tool.liveOutput;
  return (
    <Disclosure
      testId={`trace-tool-${tool.callId}`}
      label={label}
      meta={typeof tool.durationMs === 'number' && tool.status !== 'running' ? formatElapsed(tool.durationMs) : undefined}
    >
      {args && args !== '{}' && <pre className={detailStyle}>{args}</pre>}
      {output ? <pre className={detailStyle}>{output}</pre> : (
        <p className="px-2.5 text-xs text-[#94a3b8]">{tool.status === 'running' ? 'Waiting for output…' : 'No output recorded.'}</p>
      )}
    </Disclosure>
  );
}

export function ExecutionTracePanel({ trace, isLive, hasStreamText, fallbackModelLabel }: ExecutionTracePanelProps) {
  const hasThinking = !!trace.thinking.trim();
  const model = trace.tierBadge || trace.model || fallbackModelLabel;
  const runningThought = isLive && !trace.thinkingDone;
  return (
    <div
      data-testid={isLive ? 'execution-trace-live' : 'execution-trace-completed'}
      className="mb-2 min-w-0 rounded-lg border border-[#cbd5e1]/12 bg-[#0b0c10] px-1"
    >
      {hasThinking && (
        <Disclosure
          testId="trace-thinking"
          label={runningThought ? 'Thinking…' : trace.reasoningMs != null ? `Thought for ${formatElapsed(trace.reasoningMs)}` : 'Thought'}
        >
          <pre data-testid="trace-thinking-content" className={detailStyle}>{trace.thinking}</pre>
        </Disclosure>
      )}
      {trace.tools.map(tool => <ToolRow key={tool.callId} tool={tool} />)}
      {!hasThinking && !trace.tools.length && (
        <div className="flex min-h-8 min-w-0 items-center gap-2 px-2 text-[0.76rem] text-[#cbd5e1]">
          {isLive && <span aria-hidden="true" className="size-1.5 shrink-0 animate-pulse rounded-full bg-[#dc2626]" />}
          <span className="shrink-0">{isLive ? hasStreamText ? 'Writing…' : 'Thinking…' : 'Execution trace'}</span>
          {model && <span className="truncate text-[#94a3b8]">{model}</span>}
        </div>
      )}
    </div>
  );
}
