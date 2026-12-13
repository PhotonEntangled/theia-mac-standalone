/**
 * The Jarvis Agent Engine: one execution agent that completes a task on this
 * computer through the existing Jarvis tools, checks what actually happened,
 * and reports a verified outcome.
 *
 * The voice agent hands work here with jarvis_execute_task. Nothing in this
 * folder trusts an identity, a permission, or a result that came from a model.
 */

export type Platform = 'darwin' | 'win32' | 'linux';

/** automatic: runs without asking. conditional: runs, but the call is screened. approval: waits for the user to say yes on the HUD. */
export type PermissionLevel = 'automatic' | 'conditional' | 'approval';

export type ToolErrorCode =
  | 'APPLICATION_NOT_FOUND'
  | 'LAUNCH_FAILED'
  | 'NOT_VERIFIED'
  | 'COMMAND_FAILED'
  | 'COMMAND_BLOCKED'
  | 'APPROVAL_REQUIRED'
  | 'APPROVAL_DENIED'
  | 'NOT_FOUND'
  | 'ABILITY_DISABLED'
  | 'INVALID_ARGUMENTS'
  | 'UNSUPPORTED_PLATFORM'
  | 'REPEATED_CALL'
  | 'BUSY'
  | 'TIMEOUT'
  | 'CANCELLED'
  | 'INTERNAL';

export interface ToolResult {
  success: boolean;
  /** True only when the tool checked the outcome itself, not just that a command was sent. */
  verified?: boolean;
  data?: Record<string, unknown>;
  error_code?: ToolErrorCode;
  error?: string;
  recoverable?: boolean;
  suggested_next_tool?: string;
}

/** Who and where a call runs. Set by the engine from the signed-in session, never by the model. */
export interface ToolContext {
  userId: string;
  deviceId: string;
  taskId: string;
  platform: Platform;
  signal: AbortSignal;
  /** From Settings → System on the device that started the task. */
  toolkit: { shellPathOverride?: string; pythonPathOverride?: string };
  /** Carried between shell commands in one task, so `cd` sticks. */
  session: { cwd: string };
  /**
   * Shows the user what is about to happen and waits for their answer on the
   * HUD. Resolves false when they say no or do not answer in time.
   */
  requestApproval: (request: { tool: string; reason: string; detail: string }) => Promise<boolean>;
  /** The on-screen approval this task runs under; its own computer-use steps reuse it. */
  gateId?: string;
}

/** Something waiting for the user's yes or no on the HUD. */
export interface PendingApproval {
  id: string;
  tool: string;
  /** Why it needs approval, e.g. "it deletes files". */
  reason: string;
  /** Exactly what would run. */
  detail: string;
  requestedAt: string;
  expiresAt: string;
}

export interface JarvisTool {
  name: string;
  description: string;
  /** JSON Schema for the arguments. */
  parameters: Record<string, unknown>;
  supportedPlatforms: Platform[];
  permissionLevel: PermissionLevel;
  execute: (args: Record<string, unknown>, context: ToolContext) => Promise<ToolResult>;
}

export type TaskStatus = 'running' | 'completed' | 'failed' | 'blocked' | 'cancelled';

export interface TaskStep {
  id: number;
  tool: string;
  args: Record<string, unknown>;
  /** A short line for the HUD. */
  label: string;
  /** Why the agent took this step: its reasoning summary, or what it wrote alongside the call. */
  thought?: string;
  status: 'running' | 'succeeded' | 'failed' | 'refused';
  result?: ToolResult;
  startedAt: string;
  endedAt?: string;
}

export interface TaskUsage {
  model: string;
  modelCalls: number;
  toolCalls: number;
  inputTokens: number;
  outputTokens: number;
  /** Input tokens read from the provider's cache, which cost a fraction of the rest. */
  cachedTokens?: number;
  /** What the task has cost so far, estimated from its tokens. Never shown as money. */
  costUsd?: number;
  escalated: boolean;
}

export interface AgentTask {
  id: string;
  userId: string;
  deviceId: string;
  platform: Platform;
  objective: string;
  context?: string;
  status: TaskStatus;
  /** What Jarvis is doing right now, for the HUD. */
  activity: string;
  /** Set while the task is paused for the user's approval. */
  approval?: PendingApproval;
  steps: TaskStep[];
  /** What the agent reported, once it finished. */
  summary?: string;
  /** Evidence for the outcome, from a tool result rather than the model's word. */
  verification?: string;
  verified: boolean;
  usage: TaskUsage;
  startedAt: string;
  endedAt?: string;
  durationMs?: number;
}

/** What the routes return. No user id, since the caller already is that user. */
export type PublicTask = Omit<AgentTask, 'userId'>;
