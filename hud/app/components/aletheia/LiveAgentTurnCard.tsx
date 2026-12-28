'use client';

import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Markdown } from '../message/Markdown';

export type ToolCategory =
  | 'explore'
  | 'edit'
  | 'command'
  | 'browser'
  | 'swarm'
  | 'memory'
  | 'other';

export interface ExecutionToolTraceItem {
  callId: string;
  name: string;
  argsPreview?: string;
  status: 'running' | 'ok' | 'error';
  startedAt?: number;
  durationMs?: number;
  outputPreview?: string;
  round?: number;
  category?: ToolCategory;
  label?: string;
  targetPath?: string;
  lineRange?: string;
  diffStats?: string;
}

export type TraceTimelineItem =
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

export interface PersistedExecutionTrace {
  version?: 2;
  thinking?: string;
  reasoningMs?: number;
  tools?: ExecutionToolTraceItem[];
  timeline?: TraceTimelineItem[];
  harnessEvents?: Array<{ kind: string; label: string }>;
  durationMs?: number;
}

export interface ActiveTurnSnapshot {
  runId: string;
  sessionKey: string;
  startedAt: number;
  model?: string;
  resolvedTier?: string;
  tierBadge?: string;
  phase: 'thinking' | 'tool' | 'streaming';
  partialText: string;
  thinkingPreview: string;
  reasoningMs: number;
  tools: ExecutionToolTraceItem[];
  timeline?: TraceTimelineItem[];
  harnessEvents: Array<{ kind: string; label: string }>;
}

function formatToolName(name: string): string {
  return name
    .replaceAll('_', ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function formatElapsed(ms: number): string {
  const secs = Math.max(0, Math.floor(ms / 1000));
  if (secs < 60) return `${secs}s`;
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}m ${s}s`;
}

function formatDuration(ms?: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '';
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
}

function categoryVerb(cat?: ToolCategory): string {
  switch (cat) {
    case 'explore':
      return 'Explored';
    case 'edit':
      return 'Edited';
    case 'command':
      return 'Ran';
    case 'browser':
      return 'Browser';
    case 'swarm':
      return 'Swarm';
    case 'memory':
      return 'Memory';
    default:
      return 'Step';
  }
}

function ToolRow({
  tool,
  onOpenFile,
}: {
  tool: ExecutionToolTraceItem;
  onOpenFile?: (path: string, lineRange?: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const hasOutput = Boolean(tool.outputPreview && tool.outputPreview.trim());
  const isRunning = tool.status === 'running';
  const isErr = tool.status === 'error';
  const displayLabel = tool.label || formatToolName(tool.name);

  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 3 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.14 }}
      className="rounded-md px-2 py-1 text-[12px] hover:bg-white/[0.03]"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {isRunning ? (
            <span
              className="inline-block h-2 w-2 shrink-0 animate-pulse rounded-full bg-cyan-400"
            />
          ) : isErr ? (
            <span className="shrink-0 text-[11px] text-red-400">✕</span>
          ) : (
            <span className="shrink-0 text-[11px] text-neutral-500">·</span>
          )}
          {tool.targetPath && onOpenFile ? (
            <button
              type="button"
              onClick={() => onOpenFile(tool.targetPath!, tool.lineRange)}
              className="min-w-0 cursor-pointer truncate text-left text-[12px] text-neutral-300 hover:text-cyan-300 hover:underline"
            >
              {displayLabel}
            </button>
          ) : (
            <button
              type="button"
              disabled={!hasOutput}
              onClick={() => hasOutput && setExpanded((e) => !e)}
              className={`min-w-0 truncate text-left text-[12px] text-neutral-300 ${hasOutput ? 'cursor-pointer hover:text-white' : 'cursor-default'}`}
            >
              {displayLabel}
            </button>
          )}
          {tool.diffStats && (
            <span className="shrink-0 font-mono text-[10.5px] text-emerald-400">
              {tool.diffStats}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2 font-mono text-[10.5px] text-neutral-500">
          {tool.durationMs ? <span>{formatDuration(tool.durationMs)}</span> : isRunning ? <span>running</span> : null}
          {hasOutput && (
            <button
              type="button"
              onClick={() => setExpanded((e) => !e)}
              className="cursor-pointer text-neutral-500 hover:text-neutral-200"
            >
              {expanded ? '▴' : '▾'}
            </button>
          )}
        </div>
      </div>
      {expanded && hasOutput && (
        <pre className="jv-scroll mt-1.5 max-h-36 overflow-auto whitespace-pre-wrap break-words rounded border border-white/10 bg-black/50 p-2 font-mono text-[10.5px] leading-relaxed text-neutral-300">
          {tool.outputPreview}
        </pre>
      )}
    </motion.div>
  );
}

function ToolGroupAccordion({
  label,
  tools,
  defaultOpen = false,
  onOpenFile,
}: {
  label: string;
  tools: ExecutionToolTraceItem[];
  defaultOpen?: boolean;
  onOpenFile?: (path: string, lineRange?: string) => void;
}) {
  const [open, setOpen] = useState(defaultOpen);
  if (tools.length === 0) return null;
  return (
    <div className="my-1">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="inline-flex cursor-pointer items-center gap-1.5 py-0.5 text-[12px] text-neutral-400 transition-colors hover:text-neutral-200"
      >
        <span>{label}</span>
        <span className="text-[10px] text-neutral-500">{open ? '▴' : '▾'}</span>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            className="mt-0.5 space-y-0.5 overflow-hidden border-l border-white/[0.08] pl-2"
          >
            {tools.map((tool) => (
              <ToolRow key={tool.callId} tool={tool} onOpenFile={onOpenFile} />
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function LiveAgentTurnCard({
  run,
  stopping,
  onAbort,
  onOpenFile,
}: {
  run: ActiveTurnSnapshot;
  stopping: boolean;
  onAbort: () => void;
  onOpenFile?: (path: string, lineRange?: string) => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [showThinking, setShowThinking] = useState(false);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const toolsById = new Map(run.tools.map((t) => [t.callId, t]));
  const timeline = Array.isArray(run.timeline) ? run.timeline : [];
  const activeTool = [...run.tools].reverse().find((t) => t.status === 'running');
  const elapsedLabel = formatElapsed(now - run.startedAt);

  return (
    <motion.div
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      className="flex flex-col items-start py-1"
    >
      <div className="w-full max-w-[92%] space-y-2 text-[14px] leading-relaxed">
        {/* Minimal status strip */}
        <div className="flex items-center justify-between gap-2 text-[11.5px]">
          <div className="flex min-w-0 items-center gap-2 text-neutral-400">
            <span className="inline-block h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-cyan-400" />
            <span className="truncate">
              {activeTool
                ? activeTool.label || formatToolName(activeTool.name)
                : run.phase === 'streaming' && run.partialText.trim()
                  ? 'Writing response...'
                  : 'Thinking...'}
            </span>
            <span className="font-mono text-[10.5px] text-neutral-500">{elapsedLabel}</span>
          </div>
          <button
            type="button"
            disabled={stopping}
            onClick={onAbort}
            className="cursor-pointer rounded border border-red-400/30 bg-red-500/10 px-2 py-0.5 font-mono text-[10.5px] text-red-300 hover:bg-red-500/20 disabled:opacity-50"
          >
            {stopping ? 'Stopping...' : 'Stop'}
          </button>
        </div>

        {/* Collapsible Live Thinking */}
        {run.thinkingPreview.trim() && (
          <div>
            <button
              type="button"
              onClick={() => setShowThinking((s) => !s)}
              className="cursor-pointer text-[12px] text-neutral-500 hover:text-neutral-300"
            >
              {run.reasoningMs > 0 ? `Thought for ${(run.reasoningMs / 1000).toFixed(1)}s` : 'Thinking'} {showThinking ? '▴' : '▾'}
            </button>
            {showThinking && (
              <div className="jv-scroll mt-1 max-h-36 overflow-auto rounded-lg border border-white/10 bg-black/40 p-2.5 font-mono text-[11px] italic text-neutral-400 whitespace-pre-wrap">
                {run.thinkingPreview}
              </div>
            )}
          </div>
        )}

        {/* Interleaved Narration + Tool Groups */}
        {timeline.length > 0 ? (
          <div className="space-y-1.5">
            {timeline.map((item) => {
              if (item.kind === 'narration') {
                return (
                  <p key={item.id} className="text-[13.5px] text-neutral-200">
                    {item.text}
                  </p>
                );
              }
              const groupTools = item.toolCallIds
                .map((id) => toolsById.get(id))
                .filter((t): t is ExecutionToolTraceItem => Boolean(t));
              const hasActive = groupTools.some((t) => t.status === 'running');
              return (
                <ToolGroupAccordion
                  key={item.id}
                  label={item.label || categoryVerb(item.category)}
                  tools={groupTools}
                  defaultOpen={hasActive || groupTools.length <= 4}
                  onOpenFile={onOpenFile}
                />
              );
            })}
          </div>
        ) : (
          run.tools.length > 0 && (
            <ToolGroupAccordion
              label={`Working (${run.tools.length})`}
              tools={run.tools}
              defaultOpen
              onOpenFile={onOpenFile}
            />
          )
        )}

        {/* Live Streamed Markdown */}
        {run.partialText.trim() && (
          <div className="select-text cursor-text pt-1 text-neutral-200">
            <Markdown text={run.partialText} onOpenFile={onOpenFile} />
            <span className="ml-1 inline-block h-3.5 w-1.5 animate-pulse align-middle bg-cyan-400" />
          </div>
        )}
      </div>
    </motion.div>
  );
}

export function CompletedTraceDrawer({
  trace,
  toolsCalled,
  latencyMs,
  onOpenFile,
}: {
  trace?: PersistedExecutionTrace;
  toolsCalled?: string[];
  latencyMs?: number;
  onOpenFile?: (path: string, lineRange?: string) => void;
}) {
  const [workedOpen, setWorkedOpen] = useState(false);
  const [thinkingOpen, setThinkingOpen] = useState(false);
  const tools = Array.isArray(trace?.tools) ? trace.tools : [];
  const timeline = Array.isArray(trace?.timeline) ? trace.timeline : [];
  const toolsById = new Map(tools.map((t) => [t.callId, t]));
  const stepCount = tools.length > 0 ? tools.length : (toolsCalled?.length ?? 0);
  const hasThinking = Boolean(trace?.thinking && trace.thinking.trim());
  if (stepCount === 0 && !hasThinking && timeline.length === 0) return null;

  const totalDurMs = trace?.durationMs ?? latencyMs;
  const workedHeader = totalDurMs
    ? `Worked for ${formatElapsed(totalDurMs)}`
    : `Worked · ${stepCount} step${stepCount === 1 ? '' : 's'}`;

  return (
    <div className="mb-2 space-y-1">
      <div className="flex flex-wrap items-center gap-3 text-[12px] text-neutral-500">
        {hasThinking && (
          <button
            type="button"
            onClick={() => setThinkingOpen((o) => !o)}
            className="cursor-pointer transition-colors hover:text-neutral-300"
          >
            {trace?.reasoningMs ? `Thought for ${(trace.reasoningMs / 1000).toFixed(1)}s` : 'Thinking'} {thinkingOpen ? '▴' : '▾'}
          </button>
        )}
        {(stepCount > 0 || timeline.length > 0) && (
          <button
            type="button"
            onClick={() => setWorkedOpen((o) => !o)}
            className="cursor-pointer transition-colors hover:text-neutral-300"
          >
            {workedHeader} {workedOpen ? '▴' : '▾'}
          </button>
        )}
      </div>

      {thinkingOpen && hasThinking && (
        <div className="jv-scroll max-h-40 overflow-auto rounded-lg border border-white/10 bg-black/40 p-2.5 font-mono text-[11px] italic text-neutral-400 whitespace-pre-wrap">
          {trace!.thinking}
        </div>
      )}

      <AnimatePresence>
        {workedOpen && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            className="space-y-1 overflow-hidden border-l border-white/[0.08] pl-2.5"
          >
            {timeline.length > 0 ? (
              timeline.map((item) => {
                if (item.kind === 'narration') {
                  return (
                    <p key={item.id} className="py-0.5 text-[12.5px] text-neutral-300">
                      {item.text}
                    </p>
                  );
                }
                const groupTools = item.toolCallIds
                  .map((id) => toolsById.get(id))
                  .filter((t): t is ExecutionToolTraceItem => Boolean(t));
                return (
                  <ToolGroupAccordion
                    key={item.id}
                    label={item.label || categoryVerb(item.category)}
                    tools={groupTools}
                    defaultOpen
                    onOpenFile={onOpenFile}
                  />
                );
              })
            ) : tools.length > 0 ? (
              tools.map((tool) => (
                <ToolRow key={tool.callId} tool={tool} onOpenFile={onOpenFile} />
              ))
            ) : (
              <div className="py-1 font-mono text-[11px] text-neutral-400">
                {(toolsCalled || []).join(', ')}
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
