/** Small helpers for the XML inside office documents. Not a parser: enough to pull words and attributes out. */

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

export function unescapeXml(s: string): string {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      try { return String.fromCodePoint(code); } catch { return ''; }
    }
    return NAMED[e] ?? whole;
  });
}

/** An attribute's value from the text of one opening tag. */
export function attr(tag: string, name: string): string | null {
  const m = new RegExp(`(?:^|[\\s"'])${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag);
  return m ? unescapeXml(m[1] ?? m[2] ?? '') : null;
}

export function stripTags(s: string): string {
  return unescapeXml(s.replace(/<[^>]+>/g, ''));
}

/** Tidy text taken out of a document: no trailing spaces, no long runs of blank lines. */
export function tidy(text: string): string {
  return text
    .replace(/\u0000/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t ]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Each element with a given name, in order, as its attributes and what is inside it.
 *
 * Done by walking forward through the text, never by a pattern that hunts for a
 * closing tag: a damaged file with closing tags missing would otherwise take
 * seconds to give up on. `name` is a pattern for the tag's full name.
 */
export function* elements(xml: string, name: string): Generator<{ attrs: string; inner: string }> {
  const open = new RegExp(`<(${name})(?=[\\s>/])`, 'g');
  const close = new RegExp(`</(?:${name})\\s*>`, 'g');
  let m: RegExpExecArray | null;
  while ((m = open.exec(xml))) {
    const tagEnd = xml.indexOf('>', m.index);
    if (tagEnd < 0) return;
    const attrs = xml.slice(m.index + m[0].length, tagEnd);
    if (attrs.endsWith('/')) {
      yield { attrs: attrs.slice(0, -1), inner: '' };
      open.lastIndex = tagEnd + 1;
      continue;
    }
    close.lastIndex = tagEnd + 1;
    const c = close.exec(xml);
    if (c) {
      yield { attrs, inner: xml.slice(tagEnd + 1, c.index) };
      open.lastIndex = c.index + c[0].length;
    } else {
      // No closing tag anywhere after this: take what there is up to the next one of its kind.
      open.lastIndex = tagEnd + 1;
      const next = open.exec(xml);
      yield { attrs, inner: xml.slice(tagEnd + 1, next ? next.index : xml.length) };
      if (!next) return;
      open.lastIndex = next.index;
    }
  }
}
