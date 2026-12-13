import { tidy } from './xml';

/**
 * The words in a Rich Text file.
 *
 * RTF is text wrapped in formatting commands. This walks it once, keeps what
 * the reader would see, and drops the tables of fonts, colours and styles and
 * any embedded pictures.
 */

const SKIP = new Set([
  'fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'objdata', 'themedata', 'colorschememapping', 'datastore', 'latentstyles',
  'listtable', 'listoverridetable', 'rsidtbl', 'generator', 'xmlnstbl', 'fldinst', 'bkmkstart', 'bkmkend', 'header', 'headerl', 'headerr',
  'headerf', 'footer', 'footerl', 'footerr', 'footerf', 'mmathPr', 'pgdsctbl', 'filetbl', 'revtbl', 'nonshppict', 'shpinst', 'template',
  'operator', 'author', 'title', 'company', 'wgrffmtfilter', 'defchp', 'defpap', 'ftnsep', 'ftnsepc', 'aftnsep', 'aftnsepc', 'panose', 'falt',
]);
const WORDS: Record<string, string> = {
  par: '\n', line: '\n', sect: '\n\n', page: '\n\n', tab: '\t', cell: '\t', row: '\n', nestcell: '\t', nestrow: '\n',
  emdash: '—', endash: '–', lquote: '‘', rquote: '’', ldblquote: '“', rdblquote: '”', bullet: '•', emspace: ' ', enspace: ' ',
};

export function rtfText(src: string): string {
  let decoder = new TextDecoder('windows-1252');
  const out: string[] = [];
  let bytes: number[] = [];
  const flush = () => {
    if (!bytes.length) return;
    out.push(decoder.decode(Uint8Array.from(bytes)));
    bytes = [];
  };
  // Each open group remembers whether it is being skipped and how many fallback characters follow a Unicode one.
  const stack: { skip: boolean; uc: number }[] = [];
  let skip = false;
  let uc = 1;
  let pendingSkip = 0;
  let i = 0;
  const n = src.length;

  while (i < n) {
    const ch = src[i];
    if (ch === '{') { flush(); stack.push({ skip, uc }); i += 1; continue; }
    if (ch === '}') { flush(); const s = stack.pop(); if (s) { skip = s.skip; uc = s.uc; } i += 1; continue; }
    if (ch === '\r' || ch === '\n') { i += 1; continue; }
    if (ch !== '\\') {
      if (pendingSkip > 0) pendingSkip -= 1;
      else if (!skip) { flush(); out.push(ch); }
      i += 1;
      continue;
    }

    const next = src[i + 1];
    if (next === undefined) break;
    if (next === "'") {
      const byte = parseInt(src.slice(i + 2, i + 4), 16);
      i += 4;
      if (pendingSkip > 0) pendingSkip -= 1;
      else if (!skip && Number.isFinite(byte)) bytes.push(byte);
      continue;
    }
    if (!/[A-Za-z]/.test(next)) {
      // A command made of one symbol.
      i += 2;
      if (next === '*') { skip = true; continue; }
      if (skip) continue;
      flush();
      if (next === '\\' || next === '{' || next === '}') out.push(next);
      else if (next === '~') out.push(' ');
      else if (next === '_') out.push('-');
      else if (next === '\n' || next === '\r') out.push('\n');
      continue;
    }

    let j = i + 1;
    while (j < n && /[A-Za-z]/.test(src[j])) j += 1;
    const word = src.slice(i + 1, j);
    let k = j;
    if (src[k] === '-') k += 1;
    while (k < n && src[k] >= '0' && src[k] <= '9') k += 1;
    const param = k > j ? Number(src.slice(j, k)) : null;
    i = src[k] === ' ' ? k + 1 : k;

    // The bullet or number in front of a list item is drawn from a symbol font; a plain bullet stands in for it.
    if (word === 'listtext' || word === 'pntext') { if (!skip) { flush(); out.push('\u2022 '); } skip = true; continue; }
    if (SKIP.has(word)) { skip = true; continue; }
    if (word === 'ansicpg' && param) {
      try { decoder = new TextDecoder(`windows-${param}`); } catch { /* an encoding this build does not know: keep the usual one */ }
      continue;
    }
    if (word === 'uc' && param !== null) { uc = param; continue; }
    if (skip) continue;
    if (word === 'u' && param !== null) {
      flush();
      out.push(String.fromCharCode(param < 0 ? param + 65536 : param));
      pendingSkip = uc;
      continue;
    }
    const plain = WORDS[word];
    if (plain) { flush(); out.push(plain); }
  }
  flush();
  return tidy(out.join(''));
}
