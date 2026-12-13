/**
 * What Jarvis says when a voice turn cannot be answered, so a failed turn is
 * never met with silence. The lines are fixed text spoken by the local voice:
 * no model call is made to produce them.
 *
 * No imports, so the test runner can load this file directly.
 */

export type VoiceFailureKind = 'limit' | 'busy' | 'sign_in' | 'account' | 'offline' | 'other';

/** A reply that failed, in the shape `handleRefusal` reads. */
export interface VoiceFailure {
  /** The HTTP status of the reply request. 0 means nothing came back at all. */
  status: number;
  /** The answer's body, when it was JSON: `reason`, `upgrade_url`, `resets_at`, `error`. */
  data: Record<string, unknown> | null;
  message: string;
}

/** Thrown inside the voice session so the status survives to whoever reports it. */
export class VoiceReplyError extends Error {
  status: number;
  data: Record<string, unknown> | null;

  constructor(message: string, status: number, data: Record<string, unknown> | null = null) {
    super(message);
    this.name = 'VoiceReplyError';
    this.status = status;
    this.data = data;
  }
}

/** Any thrown value as a failure. A plain error is one whose cause is unknown. */
export function toVoiceFailure(err: unknown): VoiceFailure {
  if (err instanceof VoiceReplyError) return { status: err.status, data: err.data, message: err.message };
  return { status: -1, data: null, message: err instanceof Error ? err.message : String(err) };
}

export function voiceFailureKind(failure: Pick<VoiceFailure, 'status' | 'data'>): VoiceFailureKind {
  const told = failure.data?.reason;
  const reason = typeof told === 'string' ? told : '';
  const { status } = failure;
  if (reason === 'service_busy' || status === 503) return 'busy';
  if (status === 402 || status === 429) return 'limit';
  if (status === 401) return 'sign_in';
  if (status === 403 && reason.startsWith('account_')) return 'account';
  // 0 is a request that never got an answer; 502 and 504 are the app's own
  // "could not reach the AI service" and a gateway that gave up waiting.
  if (status === 0 || status === 502 || status === 504) return 'offline';
  return 'other';
}

const LINES: Record<VoiceFailureKind, string> = {
  limit: "I can't answer that. Your plan has reached its limit.",
  busy: 'The service is busy right now. Give it a moment and ask me again.',
  sign_in: 'Your session has ended. Please sign in again.',
  account: "I can't answer that. Your account isn't active.",
  offline: "I can't reach the AI service right now. Check the connection and ask me again.",
  other: 'Something went wrong with that reply. Please ask me again.',
};

/** One short line for the failure. Always returns something to say. */
export function voiceFailureLine(kind: VoiceFailureKind): string {
  return LINES[kind];
}

/**
 * True when an error event from the backup voice is a usage limit rather than
 * a fault in the conversation. Reads the event's `code` and `type` only.
 */
export function isVoiceLimitEvent(event: { code?: unknown; type?: unknown } | null | undefined): boolean {
  if (!event) return false;
  const text = `${typeof event.code === 'string' ? event.code : ''} ${typeof event.type === 'string' ? event.type : ''}`;
  return /rate_limit|quota|billing/i.test(text);
}
