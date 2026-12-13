export type TheiaUiAction =
  | { type: 'open_note'; title?: string; path?: string }
  | { type: 'highlight_quote'; quote: string; note?: string }
  | { type: 'scroll_to'; heading: string }
  | { type: 'render_visual'; kind: 'mermaid' | 'table' | 'cards'; title?: string; content: unknown };

export interface VaultNoteSummary {
  title: string;
  path: string;
  folder: string;
  size: number;
  updatedAt: number;
}

export interface VaultNoteDocument {
  title: string;
  path: string;
  folder: string;
  content: string;
  size: number;
  updatedAt: number;
  headings?: Array<{ level: number; text: string }>;
}

export interface VisualStagePayload {
  kind: 'mermaid' | 'table' | 'cards';
  title?: string;
  content: unknown;
}

export type LiveVoiceStatus = 'Listening' | 'Thinking' | 'Speaking' | 'Paused';

export type HarnessStatusEventKind =
  | 'compacting'
  | 'compacted'
  | 'masked'
  | 'escalated'
  | 'storm_breaker'
  | 'loop_detector'
  | 'failure_triage'
  | 'jev_screen';

export interface HarnessStatusEvent {
  kind: HarnessStatusEventKind;
  label: string;
}

export type ExecutionTracePhase = 'thinking' | 'tool' | 'writing' | 'done';

export interface ExecutionToolTrace {
  callId: string;
  name: string;
  argsPreview?: string;
  status: 'running' | 'ok' | 'error';
  durationMs?: number;
  liveOutput?: string;
  outputPreview?: string;
  startedAt?: number;
}

export interface ExecutionTraceData {
  reasoningMs?: number;
  thinking: string;
  thinkingDone?: boolean;
  tools: ExecutionToolTrace[];
  model?: string;
  tierBadge?: string;
  startedAt?: number;
  durationMs?: number;
}

export interface TalkThread {
  id: string;
  sessionKey: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  lastPreview: string;
  messageCount: number;
  pinned: boolean;
}
