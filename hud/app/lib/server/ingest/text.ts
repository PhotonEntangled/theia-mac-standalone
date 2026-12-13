/**
 * Telling text from everything else, and reading it whatever it was saved as.
 *
 * A file's extension is a poor guide: source code, logs and configuration come
 * with any ending or none. So text is recognised by looking at the bytes, and
 * decoded as what it is (UTF-8, UTF-16 with or without a mark, or the old
 * Windows encoding) instead of assumed to be UTF-8.
 */

export interface Decoded { text: string; encoding: string }

/** UTF-16 without a mark: nearly every other byte is zero. */
function utf16Guess(buf: Buffer): 'utf-16le' | 'utf-16be' | null {
  const n = Math.min(buf.length & ~1, 4096);
  if (n < 8) return null;
  let evenZero = 0;
  let oddZero = 0;
  for (let i = 0; i < n; i += 2) {
    if (buf[i] === 0) evenZero += 1;
    if (buf[i + 1] === 0) oddZero += 1;
  }
  const half = n / 2;
  if (oddZero > half * 0.6 && evenZero < half * 0.1) return 'utf-16le';
  if (evenZero > half * 0.6 && oddZero < half * 0.1) return 'utf-16be';
  return null;
}

/** Whether these bytes are text a person could read, as opposed to a program, a picture or a packed file. */
export function looksLikeText(buf: Buffer): boolean {
  if (!buf.length) return true;
  if (buf.length >= 2 && ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff))) return true;
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return true;
  if (utf16Guess(buf)) return true;
  const sample = buf.subarray(0, 16_384);
  let odd = 0;
  for (const b of sample) {
    if (b === 0) return false;
    // Control characters other than tab, line ends, form feed and escape do not appear in text.
    if (b < 32 && b !== 9 && b !== 10 && b !== 13 && b !== 12 && b !== 27) odd += 1;
  }
  return odd <= sample.length * 0.02;
}

export function decodeText(buf: Buffer): Decoded {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return { text: buf.subarray(3).toString('utf-8'), encoding: 'UTF-8' };
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(buf.subarray(2)), encoding: 'UTF-16' };
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(buf.subarray(2)), encoding: 'UTF-16' };
  const wide = utf16Guess(buf);
  if (wide) return { text: new TextDecoder(wide).decode(buf), encoding: 'UTF-16' };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), encoding: 'UTF-8' };
  } catch {
    // Not valid UTF-8: older Windows programs wrote this encoding, and every byte means something in it.
    return { text: new TextDecoder('windows-1252').decode(buf), encoding: 'Windows-1252' };
  }
}

/**
 * The readable runs inside a file that is not text: what `strings` gives.
 * A last resort that still finds the words in formats this app does not know.
 */
export function readableRuns(buf: Buffer, maxChars = 200_000): string {
  const out: string[] = [];
  let total = 0;
  const push = (s: string) => {
    const t = s.trim();
    if (t.length < 4 || !/[A-Za-z]{3}/.test(t)) return;
    if (out.length && out[out.length - 1] === t) return;
    out.push(t);
    total += t.length + 1;
  };
  const printable = (b: number) => (b >= 32 && b < 127) || b === 9;
  let i = 0;
  const n = buf.length;
  while (i < n && total < maxChars) {
    // Two-byte letters first: a run of them would otherwise be cut into single characters.
    if (i + 9 < n && printable(buf[i]) && buf[i + 1] === 0 && printable(buf[i + 2]) && buf[i + 3] === 0) {
      let j = i;
      while (j + 1 < n && buf[j + 1] === 0 && (printable(buf[j]) || buf[j] === 13 || buf[j] === 10)) j += 2;
      if (j - i >= 10) { push(buf.subarray(i, j).toString('utf16le').replace(/[\r\n]+/g, ' ')); i = j; continue; }
    }
    if (printable(buf[i])) {
      let j = i;
      while (j < n && printable(buf[j])) j += 1;
      if (j - i >= 5) push(buf.subarray(i, j).toString('latin1'));
      i = j;
      continue;
    }
    i += 1;
  }
  return out.join('\n').slice(0, maxChars);
}

/** A Jupyter notebook as its cells, not as the JSON that holds them. */
export function notebookText(json: string): string | null {
  let nb: { cells?: { cell_type?: string; source?: string | string[]; outputs?: Record<string, unknown>[] }[] };
  try { nb = JSON.parse(json); } catch { return null; }
  if (!Array.isArray(nb.cells)) return null;
  const join = (v: unknown) => (Array.isArray(v) ? v.join('') : typeof v === 'string' ? v : '');
  const parts: string[] = [];
  nb.cells.forEach((cell, i) => {
    const src = join(cell.source).trimEnd();
    if (cell.cell_type === 'markdown') parts.push(`[${i + 1}] Markdown\n${src}`);
    else if (cell.cell_type === 'code') {
      let block = `[${i + 1}] Code\n${src}`;
      const outs: string[] = [];
      for (const o of cell.outputs ?? []) {
        const data = o.data as Record<string, unknown> | undefined;
        const t = join(o.text) || join(data?.['text/plain']) || (o.ename ? `${String(o.ename)}: ${String(o.evalue ?? '')}` : '');
        if (t.trim()) outs.push(t.trimEnd());
        else if (data && Object.keys(data).some((k) => k.startsWith('image/'))) outs.push('(a picture)');
      }
      if (outs.length) block += `\nOutput:\n${outs.join('\n').slice(0, 4000)}`;
      parts.push(block);
    } else if (src) parts.push(`[${i + 1}] ${cell.cell_type ?? 'Cell'}\n${src}`);
  });
  return parts.join('\n\n');
}
