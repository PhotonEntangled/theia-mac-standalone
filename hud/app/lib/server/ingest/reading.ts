/**
 * Reading a long text in parts, and finding things in it.
 *
 * A model cannot take a whole book, a large table or a big source file at
 * once. These give it a stretch of lines at a time and tell it where the rest
 * is, and find the lines that mention something without reading everything.
 */

export interface Window {
  text: string;
  /** The first and last line shown, counting from 1. */
  from: number;
  to: number;
  totalLines: number;
  totalChars: number;
  /** There is more after `to`. */
  more: boolean;
}

export function windowOf(text: string, opts: { from?: number; lines?: number; maxChars?: number } = {}): Window {
  const maxChars = Math.max(500, opts.maxChars ?? 60_000);
  const all = text.split('\n');
  const totalLines = text ? all.length : 0;
  const from = Math.min(Math.max(1, Math.floor(opts.from ?? 1)), Math.max(1, totalLines));
  const limit = opts.lines && opts.lines > 0 ? Math.floor(opts.lines) : Infinity;
  const out: string[] = [];
  let chars = 0;
  let i = from - 1;
  for (; i < all.length && out.length < limit; i += 1) {
    const line = all[i];
    if (chars + line.length + 1 > maxChars) {
      // One enormous line (minified code, a file with no line ends) is still shown, cut to fit.
      if (!out.length) { out.push(line.slice(0, maxChars)); i += 1; }
      break;
    }
    out.push(line);
    chars += line.length + 1;
  }
  return { text: out.join('\n'), from, to: from + out.length - 1, totalLines, totalChars: text.length, more: i < all.length || (out.length === 1 && all[from - 1].length > maxChars) };
}

export interface Hit { line: number; text: string }

/** The lines that mention `query`: the exact words first, otherwise lines holding every word of it. */
export function findIn(text: string, query: string, max = 40): { hits: Hit[]; total: number } {
  const q = query.trim().toLowerCase();
  if (!q) return { hits: [], total: 0 };
  const lines = text.split('\n');
  const lower = lines.map((l) => l.toLowerCase());
  let at: number[] = [];
  lower.forEach((l, i) => { if (l.includes(q)) at.push(i); });
  if (!at.length) {
    const words = q.split(/\s+/).filter((w) => w.length > 1);
    if (words.length > 1) lower.forEach((l, i) => { if (words.every((w) => l.includes(w))) at.push(i); });
    // Still nothing: any line with the rarest-looking word, so a near miss is not a blank.
    if (!at.length && words.length > 1) {
      const longest = [...words].sort((a, b) => b.length - a.length)[0];
      lower.forEach((l, i) => { if (l.includes(longest)) at.push(i); });
    }
  }
  const total = at.length;
  at = at.slice(0, max);
  const clip = (s: string) => (s.length > 400 ? `${s.slice(0, 400)}…` : s);
  return { hits: at.map((i) => ({ line: i + 1, text: clip(lines[i]) })), total };
}
