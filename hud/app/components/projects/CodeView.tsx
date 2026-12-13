'use client';

import { useMemo, useRef } from 'react';

/**
 * Read-only view of a source file: coloured by a small tokenizer, numbered,
 * with the file's functions listed down the side. Lines cascade in when the
 * file opens. Editing stays in the plain editor, one switch away.
 */

type Kind = 'c' | 's' | 'n' | 'k' | 'f' | 'p' | '';
interface Token { k: Kind; v: string }

interface Language {
  label: string;
  /** Text that starts a comment running to the end of the line. */
  line: string[];
  /** Opening and closing marks of comments or strings that span lines. */
  block: Array<[string, string, Kind]>;
  words: Set<string>;
  /** A pattern whose first group is a name worth listing in the outline. */
  outline?: RegExp;
  gcode?: boolean;
}

const set = (words: string) => new Set(words.split(' '));

const C_WORDS = set(
  'auto bool break case catch char class const continue default delete do double else enum extern false float for if include define inline int long namespace new nullptr private protected public return short signed sizeof static struct switch template this throw true try typedef typename union unsigned using virtual void volatile while uint8_t uint16_t uint32_t int8_t int16_t int32_t String byte',
);
const JS_WORDS = set(
  'as async await break case catch class const continue default delete do else export extends false finally for from function if import in instanceof interface let new null of return static super switch this throw true try type typeof undefined var void while yield',
);
const PY_WORDS = set(
  'False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield self',
);
const SCAD_WORDS = set(
  'module function if else for let each include use true false undef union difference intersection translate rotate scale mirror hull minkowski linear_extrude rotate_extrude cube sphere cylinder polyhedron circle square polygon color offset',
);
const SH_WORDS = set('if then else elif fi for in do done while case esac function return exit export local echo cd');

const LANGUAGES: Record<string, Language> = {
  py: { label: 'Python', line: ['#'], block: [['"""', '"""', 's'], ["'''", "'''", 's']], words: PY_WORDS, outline: /^\s*(?:async\s+)?(?:def|class)\s+([A-Za-z_]\w*)/ },
  js: { label: 'JavaScript', line: ['//'], block: [['/*', '*/', 'c']], words: JS_WORDS, outline: /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|class)\s+([A-Za-z_$][\w$]*)/ },
  c: { label: 'C / C++', line: ['//'], block: [['/*', '*/', 'c']], words: C_WORDS, outline: /^[A-Za-z_][\w:<>*&\s]*?\b([A-Za-z_]\w*)\s*\([^;]*\)\s*(?:const\s*)?\{?\s*$/ },
  scad: { label: 'OpenSCAD', line: ['//'], block: [['/*', '*/', 'c']], words: SCAD_WORDS, outline: /^\s*(?:module|function)\s+([A-Za-z_]\w*)/ },
  sh: { label: 'Shell', line: ['#'], block: [], words: SH_WORDS, outline: /^\s*(?:function\s+)?([A-Za-z_]\w*)\s*\(\)/ },
  data: { label: 'Data', line: ['#'], block: [], words: set('true false null yes no on off') },
  json: { label: 'JSON', line: [], block: [], words: set('true false null') },
  gcode: { label: 'G-code', line: [';'], block: [], words: new Set(), gcode: true },
  text: { label: 'Text', line: [], block: [], words: new Set() },
};

const BY_EXT: Record<string, keyof typeof LANGUAGES> = {
  py: 'py', pyw: 'py',
  js: 'js', mjs: 'js', cjs: 'js', jsx: 'js', ts: 'js', tsx: 'js',
  c: 'c', h: 'c', cpp: 'c', hpp: 'c', cc: 'c', ino: 'c', cs: 'c', java: 'c', rs: 'c', go: 'c',
  scad: 'scad',
  sh: 'sh', bash: 'sh', zsh: 'sh',
  yaml: 'data', yml: 'data', toml: 'data', ini: 'data', cfg: 'data', conf: 'data', env: 'data',
  json: 'json',
  gcode: 'gcode', gco: 'gcode', nc: 'gcode', ngc: 'gcode', tap: 'gcode', cnc: 'gcode',
};

export function languageOf(ext: string): Language {
  return LANGUAGES[BY_EXT[ext.toLowerCase()] ?? 'text'];
}

const WORD = /("(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|`(?:\\.|[^`\\])*`?)|(0x[0-9a-fA-F]+|\d+\.?\d*(?:[eE][+-]?\d+)?)|([A-Za-z_$][\w$]*)|(\s+)|([^\sA-Za-z_$\d"'`]+)/g;
const GWORD = /(\([^)]*\)?)|([A-Za-z])(-?\d*\.?\d+)|(\s+)|(.)/g;

function plain(lang: Language, text: string, out: Token[]): void {
  if (!text) return;
  if (lang.gcode) {
    for (const m of text.matchAll(GWORD)) {
      if (m[1]) out.push({ k: 'c', v: m[1] });
      else if (m[2]) {
        const letter = m[2].toUpperCase();
        out.push({ k: letter === 'G' || letter === 'M' || letter === 'T' ? 'k' : 'f', v: m[2] });
        out.push({ k: letter === 'G' || letter === 'M' || letter === 'T' ? 'k' : 'n', v: m[3] });
      } else out.push({ k: '', v: m[0] });
    }
    return;
  }
  const matches = [...text.matchAll(WORD)];
  matches.forEach((m, i) => {
    if (m[1]) out.push({ k: 's', v: m[1] });
    else if (m[2]) out.push({ k: 'n', v: m[2] });
    else if (m[3]) {
      const next = matches[i + 1]?.[0] ?? '';
      out.push({ k: lang.words.has(m[3]) ? 'k' : next.startsWith('(') ? 'f' : '', v: m[3] });
    } else if (m[5]) out.push({ k: 'p', v: m[5] });
    else out.push({ k: '', v: m[0] });
  });
}

/** Splits a file into coloured tokens, one array per line. */
export function tokenize(text: string, lang: Language): Token[][] {
  const lines = text.split('\n');
  const result: Token[][] = [];
  let open: [string, string, Kind] | null = null;

  for (const raw of lines) {
    const out: Token[] = [];
    let rest = raw.replace(/\r$/, '');
    while (rest) {
      if (open) {
        const end = rest.indexOf(open[1]);
        if (end < 0) { out.push({ k: open[2], v: rest }); rest = ''; break; }
        out.push({ k: open[2], v: rest.slice(0, end + open[1].length) });
        rest = rest.slice(end + open[1].length);
        open = null;
        continue;
      }
      // The earliest thing on the line that changes how the rest is read.
      let at = -1;
      let what: { line?: true; block?: [string, string, Kind] } | null = null;
      const consider = (index: number, w: NonNullable<typeof what>) => {
        if (index >= 0 && (at < 0 || index < at)) { at = index; what = w; }
      };
      for (const mark of lang.line) consider(indexOutsideStrings(rest, mark), { line: true });
      for (const block of lang.block) consider(indexOutsideStrings(rest, block[0]), { block });
      if (at < 0 || !what) { plain(lang, rest, out); break; }
      plain(lang, rest.slice(0, at), out);
      const found = what as { line?: true; block?: [string, string, Kind] };
      if (found.line) { out.push({ k: 'c', v: rest.slice(at) }); break; }
      const block = found.block as [string, string, Kind];
      const end = rest.indexOf(block[1], at + block[0].length);
      if (end < 0) { out.push({ k: block[2], v: rest.slice(at) }); open = block; break; }
      out.push({ k: block[2], v: rest.slice(at, end + block[1].length) });
      rest = rest.slice(end + block[1].length);
    }
    result.push(out);
  }
  return result;
}

/** Where `mark` first appears outside a quoted string, or -1. */
function indexOutsideStrings(text: string, mark: string): number {
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
      continue;
    }
    if (text.startsWith(mark, i)) return i;
    if (ch === '"' || ch === "'" || ch === '`') quote = ch;
  }
  return -1;
}

const MAX_LINES = 1500;

export function CodeView({ text, ext, truncated }: { text: string; ext: string; truncated: boolean }) {
  const lang = languageOf(ext);
  const scroller = useRef<HTMLDivElement>(null);
  const { lines, total, outline } = useMemo(() => {
    const all = tokenize(text, lang);
    const names: Array<{ name: string; line: number }> = [];
    if (lang.outline) {
      text.split('\n').slice(0, MAX_LINES).forEach((raw, i) => {
        const m = lang.outline!.exec(raw);
        if (m && !lang.words.has(m[1])) names.push({ name: m[1], line: i });
      });
    }
    return { lines: all.slice(0, MAX_LINES), total: all.length, outline: names.slice(0, 200) };
  }, [text, lang]);
  const digits = String(lines.length).length;

  const jump = (line: number) => {
    const row = scroller.current?.querySelector<HTMLElement>(`[data-line="${line}"]`);
    if (!row) return;
    row.scrollIntoView({ block: 'center', behavior: 'smooth' });
    row.classList.remove('is-hit');
    void row.offsetWidth;
    row.classList.add('is-hit');
  };

  return (
    <div className="cv">
      <div ref={scroller} className="cv-body jv-scroll" style={{ ['--cv-digits' as string]: digits }}>
        <span className="cv-scan" />
        {lines.map((tokens, i) => (
          <div key={i} className="cv-line" data-line={i} style={{ animationDelay: `${Math.min(i, 56) * 16}ms` }}>
            <span className="cv-no">{i + 1}</span>
            <span className="cv-code">
              {tokens.length === 0 ? '​' : tokens.map((t, j) => (t.k ? <span key={j} className={`cv-${t.k}`}>{t.v}</span> : t.v))}
            </span>
          </div>
        ))}
        {(total > MAX_LINES || truncated) && (
          <p className="cv-more">
            {truncated ? 'This is the start of a large file.' : `Showing the first ${MAX_LINES.toLocaleString()} of ${total.toLocaleString()} lines.`} Switch to Edit to see the plain text.
          </p>
        )}
      </div>
      <aside className="cv-rail jv-scroll">
        <dl className="cv-facts">
          <div><dt>Language</dt><dd>{lang.label}</dd></div>
          <div><dt>Lines</dt><dd>{total.toLocaleString()}</dd></div>
        </dl>
        {outline.length > 0 && (
          <>
            <p className="cv-rail-title">Outline</p>
            {outline.map((entry, i) => (
              <button key={`${entry.line}-${entry.name}`} type="button" className="cv-outline" style={{ animationDelay: `${260 + Math.min(i, 30) * 28}ms` }} onClick={() => jump(entry.line)}>
                <span className="truncate">{entry.name}</span>
                <span className="cv-outline-no">{entry.line + 1}</span>
              </button>
            ))}
          </>
        )}
      </aside>
    </div>
  );
}
