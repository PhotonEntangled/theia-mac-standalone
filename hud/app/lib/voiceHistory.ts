// A72: what the Jarvis voice keeps of a conversation between replies, and what
// it says in the Trace when replies stop being sent in the cheaper "lean" form.
// Decisions only: no model or voice call is made here.

/** A tool result longer than this is shortened once the reply that used it is finished. */
export const SHRINK_OVER_CHARS = 4_000;
/** How much of the start of a shortened result stays in the history. */
export const SHRINK_KEEP_CHARS = 3_000;

const SHORTENED = '… [shortened after the reply that used it:';

/** The shortened form of one tool result, or null when it is left as it is. */
export function shrinkToolResult(content: string): string | null {
  if (content.length <= SHRINK_OVER_CHARS) return null;
  return `${content.slice(0, SHRINK_KEEP_CHARS)}${SHORTENED} ${content.length} characters in all; run the tool again if the rest is needed]`;
}

/**
 * Shortens every long tool result in the history, in place. Called only when a
 * reply has been answered in full: the whole history is sent again with every
 * later request, and by then the model has read the result and said what it found.
 * A result is shortened once; the shortened form is under the limit.
 */
export function shrinkFinishedResults(messages: Array<{ role: string; content?: unknown }>): { results: number; savedChars: number } {
  let results = 0;
  let savedChars = 0;
  for (const message of messages) {
    if (message.role !== 'tool' || typeof message.content !== 'string') continue;
    const shorter = shrinkToolResult(message.content);
    if (shorter === null) continue;
    savedChars += message.content.length - shorter.length;
    message.content = shorter;
    results += 1;
  }
  return { results, savedChars };
}

const isPlain = (form: string | null) => form !== null && form.startsWith('plain');

/**
 * The Trace line for a change between the lean and the plain request form, read
 * from the `X-Jarvis-Reply-Form` header of two answers in a row. Null when the
 * form did not change, or the answer did not say (the old-model fallback).
 */
export function replyFormNotice(previous: string | null, current: string | null): string | null {
  if (!current) return null;
  if (isPlain(current) && !isPlain(previous)) {
    const reason = /lean refused: (.*)\)\s*$/.exec(current)?.[1]?.trim();
    return reason
      ? `Lean replies switched off (the AI service refused one: ${reason}); replies now send every tool and are not cached, which uses more tokens`
      : 'Lean replies are off; replies send every tool and are not cached, which uses more tokens';
  }
  if (!isPlain(current) && isPlain(previous)) return 'Lean replies are back on';
  return null;
}
