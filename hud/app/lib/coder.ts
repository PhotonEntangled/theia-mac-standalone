/**
 * Jarvis's coding agent, as the screen and the voice tool see it. The work
 * itself happens on the server (app/lib/server/coder); this is the shape of a
 * session that both sides share.
 */

export type CodeStatus = 'starting' | 'running' | 'waiting' | 'completed' | 'failed' | 'stopped';

export type FeedKind = 'say' | 'think' | 'command' | 'edit' | 'search' | 'tool' | 'note';

export interface FeedItem {
  id: string;
  kind: FeedKind;
  /** The line shown: what was said, the command, the files edited. */
  text: string;
  /** More, shown when the line is opened: a command's output. */
  detail?: string;
  status?: 'running' | 'ok' | 'failed' | 'declined';
  at: number;
}

export interface CodeFile {
  /** Relative to the session's folder where possible. */
  path: string;
  kind: 'add' | 'update' | 'delete';
  added: number;
  removed: number;
}

export interface PlanStep {
  step: string;
  status: 'pending' | 'inProgress' | 'completed';
}

/** Something only the user can allow, answered in the coding widget. */
export interface CodeApproval {
  id: string;
  kind: 'command' | 'files' | 'network' | 'access';
  /** The question, e.g. "Run this command outside the project?". */
  title: string;
  /** Exactly what would happen: the command, the files, the host. */
  detail: string;
  /** Why the agent says it needs this, when it gave a reason. */
  reason?: string;
  /** Whether "always for this session" is on offer. */
  canRemember: boolean;
  requestedAt: number;
}

export interface CodeSession {
  id: string;
  /** What kind of work this is: code (the default) or a 3D model. Both run in the same engine and show in the same widget. */
  kind?: 'code' | 'cad';
  /** What to call it on screen, when the folder's name is not it (a model's name). */
  title?: string;
  task: string;
  project?: string;
  folder: string;
  status: CodeStatus;
  /** What is happening right now, in a few words. */
  activity: string;
  feed: FeedItem[];
  /** What the agent is saying right now, as it streams. */
  saying: string;
  files: CodeFile[];
  plan: PlanStep[];
  approvals: CodeApproval[];
  /** Its own report at the end. */
  summary?: string;
  error?: string;
  /** The session this one continued. */
  continues?: string;
  /** True once there is a conversation that "continue" can pick up. */
  resumable: boolean;
  tokens?: number;
  /** Where the tokens went: requests, the largest one, pictures opened. See lib/server/coder/usage. */
  usage?: import('./server/coder/usage').SessionUsage;
  /** Goes up on every change, so a screen can wait for the next one. */
  rev: number;
  startedAt: number;
  endedAt?: number;
}

export type ApprovalDecision = 'approve' | 'always' | 'deny';

export const isLive = (s: CodeStatus) => s === 'starting' || s === 'running' || s === 'waiting';

/** Tells the coding widget which session to show. */
export const CODING_SESSION_EVENT = 'jarvis:coding-session';
