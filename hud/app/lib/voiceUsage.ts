/**
 * Token counts for voice replies (A68).
 *
 * A reply stream ends with the usage the provider reports. It arrives in one
 * of two shapes, depending on which request form answered:
 *   Responses:        { input_tokens, output_tokens, input_tokens_details: { cached_tokens } }
 *   Chat completions: { prompt_tokens, completion_tokens, prompt_tokens_details: { cached_tokens } }
 * Both are read into the three counts the voice heartbeat sends. Counts only:
 * nothing here holds text, and nothing here makes a request.
 */

export interface VoiceUsage {
  input_tokens: number;
  output_tokens: number;
  cached_tokens: number;
}

export const noUsage = (): VoiceUsage => ({ input_tokens: 0, output_tokens: 0, cached_tokens: 0 });

/** Above anything one reply can use; a larger number is a fault, not a count. */
const MAX_COUNT = 100_000_000;

function count(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > MAX_COUNT) return null;
  return Math.round(value);
}

function detail(value: unknown): number {
  if (!value || typeof value !== 'object') return 0;
  return count((value as Record<string, unknown>).cached_tokens) ?? 0;
}

/**
 * The counts in a usage object of either shape, or null when it is not one
 * (missing, or without both an input and an output count). Never guesses: a
 * reply whose usage cannot be read adds nothing.
 */
export function readUsage(usage: unknown): VoiceUsage | null {
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return null;
  const source = usage as Record<string, unknown>;
  const responses = count(source.input_tokens);
  const input = responses ?? count(source.prompt_tokens);
  const output = responses !== null ? count(source.output_tokens) : count(source.completion_tokens);
  if (input === null || output === null) return null;
  const cached = responses !== null
    ? detail(source.input_tokens_details) || detail(source.input_token_details)
    : detail(source.prompt_tokens_details);
  // Cached input is part of the input, so it can never be more than it.
  return { input_tokens: input, output_tokens: output, cached_tokens: Math.min(cached, input) };
}

/**
 * The same counts in the chat-completions shape, which is what the voice reads
 * from the reply stream whichever form answered. Null when there is no usage.
 */
export function toChatUsage(usage: unknown): Record<string, unknown> | null {
  const read = readUsage(usage);
  if (!read) return null;
  return {
    prompt_tokens: read.input_tokens,
    completion_tokens: read.output_tokens,
    total_tokens: read.input_tokens + read.output_tokens,
    prompt_tokens_details: { cached_tokens: read.cached_tokens },
  };
}

/** Adds one reply's counts to a running total, in place. */
export function addUsage(total: VoiceUsage, more: VoiceUsage | null): void {
  if (!more) return;
  total.input_tokens += more.input_tokens;
  total.output_tokens += more.output_tokens;
  total.cached_tokens += more.cached_tokens;
}

/**
 * Takes what a heartbeat reported back off the running total, in place. Counts
 * that arrived while the heartbeat was in flight stay for the next one.
 */
export function settleUsage(total: VoiceUsage, sent: VoiceUsage): void {
  total.input_tokens = Math.max(0, total.input_tokens - sent.input_tokens);
  total.output_tokens = Math.max(0, total.output_tokens - sent.output_tokens);
  total.cached_tokens = Math.max(0, total.cached_tokens - sent.cached_tokens);
}
