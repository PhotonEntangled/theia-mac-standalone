/**
 * Sentence-granular TTS chunking, half-utterance detection, and fragment
 * joining for Mobile Live Voice parity with Desktop localVoice.ts.
 */

const DANGLING_END_RE = /(?:,|\.{2,}|—|--)$/;
const DANGLING_WORD_RE =
  /\b(?:and|or|but|so|because|that|which|about|to|for|with|in|on|of|if|when|while|then|than|from|into|um|uh|like|the|a|an|my|our|your|this|these|those)$/i;

/**
 * Splits TTS text along sentence boundaries first, then word boundaries <= maxChars,
 * preserving surrogate pairs so live barge-in stops cleanly at sentence resolution.
 */
export function splitSpeechChunks(rawText: string, maxChars = 280): string[] {
  const cleaned = rawText.trim();
  if (!cleaned) return [];
  const cap = Math.max(40, maxChars);
  const sentences = cleaned.split(/(?<=[.!?])\s+/);
  const chunks: string[] = [];

  for (const sentence of sentences) {
    let remaining = sentence.trim();
    while (remaining.length > cap) {
      let end = cap;
      const boundary = remaining.lastIndexOf(' ', cap);
      if (boundary > Math.floor(cap * 0.45)) {
        end = boundary;
      }
      if (end > 0 && /[\uD800-\uDBFF]/.test(remaining[end - 1])) {
        end -= 1;
      }
      const head = remaining.slice(0, end).trim();
      if (head) chunks.push(head);
      remaining = remaining.slice(end).trimStart();
    }
    if (remaining) chunks.push(remaining);
  }
  return chunks;
}

/**
 * Returns true only for short trailing fragments that clearly cut off mid-clause
 * (dangling punctuation or trailing conjunction/preposition within <= 6 words).
 */
export function isLikelyHalfUtterance(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (/[?!.]$/.test(trimmed) && !trimmed.endsWith('..')) return false;
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 6) return false;
  if (DANGLING_END_RE.test(trimmed)) return true;
  const lastWord = words[words.length - 1].replace(/[^a-zA-Z0-9'-]/g, '');
  return Boolean(lastWord && DANGLING_WORD_RE.test(lastWord));
}

export function joinCarriedUtterance(carry: string, next: string): string {
  const left = carry.trim();
  const right = next.trim();
  if (!left) return right;
  if (!right) return left;
  return `${left} ${right}`;
}
