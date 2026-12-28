export function isUnfulfilledActionClaim(text: string): boolean {
  const clean = text.trim();
  if (!clean || clean.includes('?')) return false;
  if (/\b(cannot|can't|couldn't|unable|blocked|failed|missing|error|need you to|please paste)\b/i.test(clean)) {
    return false;
  }
  return /\b(writing (it|the|this|that|to)|saving (it|the|this|that|to)|compiling (it|the|this|that)|pulling (the|all|those|that)|fetching (the|all|those|that)|creating (the|this|that) file|doing it now|on it now|let me (write|save|create|compile|pull|fetch|extract))\b/i.test(clean);
}

export function parseToolArgumentsSafe(
  rawArgs: string,
): { ok: true; args: Record<string, unknown> } | { ok: false; error: string } {
  const trimmed = rawArgs.trim();
  if (!trimmed) return { ok: true, args: {} };
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ok: false,
        error: 'Tool call arguments must be a JSON object. Retry the tool call with valid JSON.',
      };
    }
    return { ok: true, args: parsed as Record<string, unknown> };
  } catch {
    return {
      ok: false,
      error:
        'Tool call arguments were truncated or invalid JSON. Retry the tool call with valid JSON (or split large file writes into smaller edits).',
    };
  }
}

export function shouldPreserveToolResults(finishReason: string | null): boolean {
  return finishReason === 'length' || finishReason === 'error';
}

export function isProviderStreamFault(
  finishReason: string | null,
  text: string,
  toolCallCount: number,
): boolean {
  if (finishReason === 'error') return true;
  return !text.trim() && toolCallCount === 0;
}
