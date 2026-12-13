/**
 * Where a coding or modeling session's tokens go, and what to do when a
 * request grows too large to send.
 *
 * Plain functions with no imports, so they can be tested without an engine.
 *
 * What the stored conversations of five modeling sessions showed (A89): 98% of
 * a session's tokens are the conversation so far, sent again with every one of
 * its 26 to 60 requests, and it was never condensed because the engine only
 * does that near its 475,000-token window while the largest request seen was
 * 154,014. So the cut is to condense sooner, and the record below is what
 * shows whether that worked.
 */

type Json = Record<string, unknown>;

export interface SessionUsage {
  /** Requests made to the model. The engine reports once after each. */
  requests: number;
  /** The most tokens sent in one request: how large the conversation got. */
  largestRequest: number;
  /** Tokens sent, over all requests. Almost all of it is earlier conversation sent again. */
  input: number;
  /** The part of `input` the provider had already seen and bills at its lower rate. */
  cached: number;
  output: number;
  total: number;
  /** Pictures the agent opened. Each one stays in the conversation and is sent again with every later request. */
  pictures: number;
  /** Times the engine condensed the conversation into notes. */
  condensed: number;
}

export const newUsage = (): SessionUsage => ({ requests: 0, largestRequest: 0, input: 0, cached: 0, output: 0, total: 0, pictures: 0, condensed: 0 });

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
const obj = (v: unknown): Json | undefined => (v && typeof v === 'object' ? (v as Json) : undefined);

/**
 * Takes one "token usage updated" report from the engine. `total` is the
 * running total for the conversation; `last` is the request just made. An
 * older engine sends only a flat total, which is still counted.
 */
export function addTokenReport(usage: SessionUsage, tokenUsage: unknown): SessionUsage {
  const report = obj(tokenUsage);
  if (!report) return usage;
  const total = obj(report.total) ?? report;
  const last = obj(report.last);
  const next = { ...usage, requests: usage.requests + 1 };
  if (typeof total.totalTokens === 'number') {
    next.total = num(total.totalTokens);
    next.input = num(total.inputTokens);
    next.cached = num(total.cachedInputTokens);
    next.output = num(total.outputTokens);
  }
  if (last) next.largestRequest = Math.max(usage.largestRequest, num(last.inputTokens));
  return next;
}

/**
 * One line for the engine log when a session ends, so where the tokens went
 * can be read afterwards without the session itself. Numbers only: no task
 * text, no file names.
 */
export function usageLine(id: string, kind: string, status: string, minutes: number, usage: SessionUsage): string {
  const resent = usage.total > 0 ? Math.round((usage.input / usage.total) * 100) : 0;
  return `[session-usage] ${id} kind=${kind} status=${status} minutes=${minutes} requests=${usage.requests} total=${usage.total} ` +
    `input=${usage.input} cached=${usage.cached} output=${usage.output} input_share=${resent}% ` +
    `largest_request=${usage.largestRequest} pictures=${usage.pictures} condensed=${usage.condensed}`;
}

/**
 * The token count at which a modeling session's conversation is condensed into
 * notes. 80,000 is about half the largest request the measured sessions
 * reached, so a long session is condensed once or twice instead of never.
 * Condensing is itself one request, so this is not set for coding sessions,
 * which were not measured. JARVIS_CAD_COMPACT_AT changes it; 0 turns it off.
 */
export const CAD_COMPACT_AT = 80_000;

export function compactLimitFor(kind: string | undefined, env: Record<string, string | undefined> = {}): number | null {
  if (kind !== 'cad') return null;
  const asked = env.JARVIS_CAD_COMPACT_AT;
  if (asked === undefined || asked.trim() === '') return CAD_COMPACT_AT;
  const n = Number(asked);
  if (!Number.isFinite(n) || n <= 0) return null;
  // Below this the agent would spend its time condensing instead of working.
  return Math.max(20_000, Math.round(n));
}

/** True when a failure says the request was too large to send: the bridge's 413, or the account server's. */
export function isTooLarge(message: string | undefined | null): boolean {
  if (!message) return false;
  return /\b413\b|payload too large|request (is|was) too large|too large (to send|for the account server)/i.test(message);
}

export const TOO_LARGE =
  'The job gathered more pictures and notes than can be sent in one go, so it had to stop. Nothing it made is lost. Ask to continue and it will carry on with smaller pictures.';

/** The error to show: the plain sentence for a request that was too large, the engine's own words otherwise. */
export function plainSessionError(message: string | undefined): string | undefined {
  return isTooLarge(message) ? TOO_LARGE : message;
}
