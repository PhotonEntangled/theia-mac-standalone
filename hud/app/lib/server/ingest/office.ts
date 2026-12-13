import { zipFile, type ZipEntry } from './zip';
import { attr, elements, stripTags, tidy, unescapeXml } from './xml';

/**
 * The words and numbers in modern office files: Word, Excel, PowerPoint,
 * their OpenDocument equivalents, and EPUB books. All of them are zip
 * archives of XML, read here directly.
 */

export interface Extract {
  text: string;
  /** What it was read as, in plain words: "Excel workbook", "Word document". */
  format: string;
  /** Things the reader should know: sheets, slide count, what is not shown. */
  note?: string;
}

const xmlOf = (buf: Buffer, entries: ZipEntry[], name: string): string | null => zipFile(buf, entries, name)?.toString('utf-8') ?? null;

/** Where a relationship file says each id points, resolved against the folder it belongs to. */
function relations(buf: Buffer, entries: ZipEntry[], part: string): Map<string, string> {
  const slash = part.lastIndexOf('/');
  const dir = slash >= 0 ? part.slice(0, slash + 1) : '';
  const rels = xmlOf(buf, entries, `${dir}_rels/${part.slice(slash + 1)}.rels`);
  const out = new Map<string, string>();
  for (const m of rels?.matchAll(/<Relationship\b[^>]*>/g) ?? []) {
    const id = attr(m[0], 'Id');
    const target = attr(m[0], 'Target');
    if (!id || !target || attr(m[0], 'TargetMode') === 'External') continue;
    out.set(id, resolvePath(dir, target));
  }
  return out;
}

function resolvePath(dir: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = (dir + target).split('/');
  const out: string[] = [];
  for (const p of parts) {
    if (p === '..') out.pop();
    else if (p !== '.' && p !== '') out.push(p);
  }
  return out.join('/');
}

// ── Word ────────────────────────────────────────────────────────────────────

/** One part of a Word file (the body, a header, the footnotes) as plain text. */
function wordPart(xml: string): string {
  let s = xml
    // Text removed with changes tracked is no longer part of the document.
    .replace(/<w:del\b[\s\S]*?<\/w:del>/g, '')
    .replace(/<w:delText\b[^>]*>[\s\S]*?<\/w:delText>/g, '')
    .replace(/<w:instrText\b[^>]*>[\s\S]*?<\/w:instrText>/g, '')
    // The plain-text fallback of a drawing repeats what the drawing already says.
    .replace(/<mc:Fallback\b[\s\S]*?<\/mc:Fallback>/g, '');

  // A heading keeps its rank, so the outline of the document survives.
  s = s.replace(/<w:p\b[^>]*>((?:(?!<w:p\b)[\s\S])*?)<\/w:p>/g, (whole, inner: string) => {
    const style = /<w:pStyle\b[^>]*w:val="([^"]+)"/.exec(inner)?.[1] ?? '';
    const level = /^Heading(\d)$/i.exec(style)?.[1];
    const listed = /<w:numPr\b/.test(inner) || /^List(Bullet|Number|Continue)/i.test(style);
    const mark = style === 'Title' ? '# ' : level ? `${'#'.repeat(Math.min(6, Number(level)))} ` : listed ? '• ' : '';
    return mark ? whole.replace(/(<w:r\b)/, `<w:t>${mark}</w:t>$1`) : whole;
  });

  // The end of a table row is marked before cells are joined, so joining cannot swallow it.
  s = s.replace(/<\/w:tr>/g, '\u0003');
  // Inside a table cell, paragraphs are joined on one line so each table row stays one line.
  for (let pass = 0; pass < 6; pass += 1) {
    const next = s.replace(/<w:tc\b[^>]*>((?:(?!<w:tc\b)[\s\S])*?)<\/w:tc>/g, (_, inner: string) => {
      const paras = inner.split(/<\/w:p>/).map((p) => paragraphText(p)).filter((p) => p.trim());
      return `\u0001${paras.join(' / ')}\u0002`;
    });
    if (next === s) break;
    s = next;
  }
  s = s.replace(/\u0002\s*(?:<[^>]*>\s*)*\u0001/g, '\t');
  return paragraphText(s).replace(/[\u0001\u0002]/g, '').replace(/\u0003/g, '\n');
}

function paragraphText(xml: string): string {
  return unescapeXml(
    xml
      .replace(/<w:tab\b[^>]*\/>/g, '\t')
      .replace(/<w:(br|cr)\b[^>]*\/>/g, '\n')
      .replace(/<w:noBreakHyphen\b[^>]*\/>/g, '-')
      .replace(/<\/w:p>/g, '\n')
      .replace(/<[^>]+>/g, ''),
  );
}

export function docx(buf: Buffer, entries: ZipEntry[]): Extract | null {
  const main = xmlOf(buf, entries, 'word/document.xml');
  if (main === null) return null;
  const parts: string[] = [tidy(wordPart(main))];
  const extra = (label: string, test: RegExp) => {
    const seen = new Set<string>();
    for (const e of entries.filter((x) => test.test(x.name)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
      const xml = xmlOf(buf, entries, e.name);
      const text = xml ? tidy(wordPart(xml)) : '';
      if (text && !seen.has(text)) seen.add(text);
    }
    if (seen.size) parts.push(`${label}:\n${[...seen].join('\n')}`);
  };
  extra('Header', /^word\/header\d*\.xml$/);
  extra('Footer', /^word\/footer\d*\.xml$/);
  extra('Footnotes', /^word\/(footnotes|endnotes)\.xml$/);
  extra('Comments', /^word\/comments\.xml$/);
  return { text: parts.filter(Boolean).join('\n\n'), format: 'Word document', note: 'Words, headings and tables are shown; pictures and formatting are not.' };
}

// ── Excel ───────────────────────────────────────────────────────────────────

const BUILTIN_DATES = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);

/** Whether a number format shows a date or a time and not a plain number. */
export function isDateFormat(code: string): boolean {
  const bare = code.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '').replace(/\\./g, '');
  if (/general/i.test(bare)) return false;
  return /[dmyhs]/i.test(bare) && !/[0#?]\s*[eE][+-]/.test(bare) && !/^[^dmyhs]*[0#][^dmyhs]*$/i.test(bare);
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** How a cell's number is meant to be read: as a date, a length of time, a percentage, or just a number. */
export type NumberKind = 'date' | 'duration' | 'percent' | null;

export function numberKind(code: string | undefined, builtin: number): NumberKind {
  if (code === undefined) return BUILTIN_DATES.has(builtin) ? (builtin === 46 ? 'duration' : 'date') : builtin === 9 || builtin === 10 ? 'percent' : null;
  // Hours, minutes or seconds in square brackets count past a day: a stopwatch, not a clock.
  if (/\[(h+|m+|s+)\]/i.test(code)) return 'duration';
  if (isDateFormat(code)) return 'date';
  return /%/.test(code.replace(/"[^"]*"/g, '')) ? 'percent' : null;
}

/** A cell's number written the way its format means it. */
export function showNumber(raw: string, kind: NumberKind, date1904: boolean): string {
  const n = Number(raw);
  if (!Number.isFinite(n) || raw.trim() === '') return raw.trim();
  if (kind === 'date') return serialDate(n, date1904);
  if (kind === 'percent') return `${plainNumber(String(n * 100))}%`;
  if (kind === 'duration') {
    const secs = Math.round(Math.abs(n) * 86_400);
    return `${n < 0 ? '-' : ''}${Math.floor(secs / 3600)}:${pad(Math.floor((secs % 3600) / 60))}:${pad(secs % 60)}`;
  }
  return plainNumber(raw.trim());
}

/** A spreadsheet's day number as a date, a time, or both. */
export function serialDate(serial: number, date1904 = false): string {
  if (!Number.isFinite(serial) || serial < 0 || serial > 2_958_465) return String(serial);
  const day = Math.floor(serial + 1e-9);
  const frac = serial - day;
  // The 1900 calendar counts a February 29th that never happened; days after it are one too many.
  const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, day < 60 ? 31 : 30);
  const d = new Date(base + day * 86_400_000);
  const secs = Math.round(frac * 86_400);
  const time = `${pad(Math.floor(secs / 3600))}:${pad(Math.floor((secs % 3600) / 60))}${secs % 60 ? `:${pad(secs % 60)}` : ''}`;
  const date = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  if (day === 0 && frac > 0) return time;
  return secs ? `${date} ${time}` : date;
}

/** A number as a person would type it: no floating-point dust. */
export function plainNumber(v: string): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return v;
  if (Number.isInteger(n)) return String(n);
  return String(parseFloat(n.toPrecision(15)));
}

export function colName(index: number): string {
  let s = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

function colIndex(ref: string): number {
  let n = 0;
  for (const ch of ref) {
    const c = ch.charCodeAt(0);
    if (c < 65 || c > 90) break;
    n = n * 26 + (c - 64);
  }
  return n - 1;
}

export interface Grid { name: string; rows: Map<number, Map<number, string>>; hidden?: boolean; formulas?: number; cut?: boolean }

const MAX_ROWS = 200_000;
const MAX_COLS = 512;

/** A sheet as lines a person or a model can point into: a column-letter header, then each row behind its number. */
export function gridText(grids: Grid[], only?: string): { text: string; names: string[] } {
  const names = grids.map((g) => g.name);
  const want = only?.trim().toLowerCase();
  const chosen = want
    ? grids.filter((g, i) => g.name.toLowerCase() === want || String(i + 1) === want)
    : grids;
  const picked = chosen.length ? chosen : want ? grids.filter((g) => g.name.toLowerCase().includes(want)) : grids;
  const blocks: string[] = [];
  for (const g of picked) {
    const rowNums = [...g.rows.keys()].filter((r) => [...g.rows.get(r)!.values()].some((v) => v !== '')).sort((a, b) => a - b);
    let lastCol = -1;
    for (const r of rowNums) for (const [c, v] of g.rows.get(r)!) if (v !== '' && c > lastCol) lastCol = c;
    const head = `## Sheet "${g.name}"${g.hidden ? ' (hidden)' : ''}`;
    if (!rowNums.length) { blocks.push(`${head}\n(empty)`); continue; }
    const lines = [`${head}: rows ${rowNums[0]} to ${rowNums[rowNums.length - 1]}, columns A to ${colName(lastCol)}${g.formulas ? `, ${g.formulas} formula${g.formulas === 1 ? '' : 's'} (values shown)` : ''}${g.cut ? ', cut short here: the sheet has more rows or columns than are shown' : ''}`];
    lines.push(`\t${Array.from({ length: lastCol + 1 }, (_, i) => colName(i)).join('\t')}`);
    for (const r of rowNums) {
      const row = g.rows.get(r)!;
      const cells: string[] = [];
      for (let c = 0; c <= lastCol; c += 1) cells.push((row.get(c) ?? '').replace(/[\t\r\n]+/g, ' '));
      lines.push(`${r}\t${cells.join('\t').replace(/\t+$/, '')}`);
    }
    blocks.push(lines.join('\n'));
  }
  return { text: blocks.join('\n\n'), names };
}

export function xlsx(buf: Buffer, entries: ZipEntry[], opts: { sheet?: string; formulas?: boolean } = {}): (Extract & { sheets: string[] }) | null {
  const book = xmlOf(buf, entries, 'xl/workbook.xml');
  if (book === null) return null;
  const rels = relations(buf, entries, 'xl/workbook.xml');
  const date1904 = /<(?:\w+:)?workbookPr\b[^>]*date1904="(1|true)"/.test(book);

  const shared: string[] = [];
  const sst = xmlOf(buf, entries, 'xl/sharedStrings.xml');
  for (const si of sst ? elements(sst, '(?:\\w+:)?si') : []) {
    // The pronunciation guide some languages attach is not part of the cell's text.
    const body = si.inner.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, '');
    shared.push([...body.matchAll(/<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g)].map((t) => unescapeXml(t[1])).join(''));
  }

  // How each cell style means its number to be read.
  const styleKind: NumberKind[] = [];
  const styles = xmlOf(buf, entries, 'xl/styles.xml');
  if (styles) {
    const custom = new Map<number, string>();
    for (const m of styles.matchAll(/<(?:\w+:)?numFmt\b[^>]*>/g)) {
      const id = Number(attr(m[0], 'numFmtId'));
      custom.set(id, attr(m[0], 'formatCode') ?? '');
    }
    const xfs = /<(?:\w+:)?cellXfs\b[^>]*>([\s\S]*?)<\/(?:\w+:)?cellXfs>/.exec(styles)?.[1] ?? '';
    for (const m of xfs.matchAll(/<(?:\w+:)?xf\b[^>]*>/g)) {
      const id = Number(attr(m[0], 'numFmtId') ?? 0);
      styleKind.push(numberKind(custom.get(id), id));
    }
  }

  const grids: Grid[] = [];
  for (const m of book.matchAll(/<(?:\w+:)?sheet\b[^>]*>/g)) {
    const name = attr(m[0], 'name') ?? `Sheet ${grids.length + 1}`;
    const rid = attr(m[0], 'r:id') ?? attr(m[0], 'id');
    const path = (rid && rels.get(rid)) || `xl/worksheets/sheet${grids.length + 1}.xml`;
    const state = attr(m[0], 'state');
    const grid: Grid = { name, rows: new Map(), hidden: state === 'hidden' || state === 'veryHidden', formulas: 0 };
    grids.push(grid);
    // Charts and macro sheets have no cells to read.
    if (!/worksheets\//.test(path)) continue;
    const xml = xmlOf(buf, entries, path);
    if (!xml) continue;

    let rowNum = 0;
    for (const rowEl of elements(xml, '(?:\\w+:)?row')) {
      const r = Number(attr(rowEl.attrs, 'r'));
      rowNum = r > 0 ? r : rowNum + 1;
      if (grid.rows.size >= MAX_ROWS) { grid.cut = true; break; }
      const row = new Map<number, string>();
      let col = -1;
      for (const cell of elements(rowEl.inner, '(?:\\w+:)?c')) {
        const ref = attr(cell.attrs, 'r');
        col = ref ? colIndex(ref) : col + 1;
        if (col >= MAX_COLS) { grid.cut = true; continue; }
        const inner = cell.inner;
        if (!inner) continue;
        const type = attr(cell.attrs, 't') ?? 'n';
        const raw = /<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/.exec(inner)?.[1];
        const formula = /<(?:\w+:)?f\b[^>]*>([\s\S]*?)<\/(?:\w+:)?f>|<(?:\w+:)?f\b[^>]*\/>/.exec(inner);
        if (formula) grid.formulas = (grid.formulas ?? 0) + 1;
        let value = '';
        if (type === 's') value = raw !== undefined ? shared[Number(raw)] ?? '' : '';
        else if (type === 'inlineStr') value = [...inner.matchAll(/<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g)].map((t) => unescapeXml(t[1])).join('');
        else if (raw === undefined || raw.trim() === '') {
          // A formula saved without its result (a file written by a program, never opened in Excel) shows as itself.
          value = formula?.[1] ? `=${unescapeXml(formula[1])}` : '';
        }
        else if (type === 'b') value = raw.trim() === '1' ? 'TRUE' : 'FALSE';
        else if (type === 'str' || type === 'e' || type === 'd') value = unescapeXml(raw);
        else value = showNumber(raw, styleKind[Number(attr(cell.attrs, 's') ?? -1)] ?? null, date1904);
        if (opts.formulas && formula?.[1] && !value.startsWith('=')) value = `${value} {=${unescapeXml(formula[1])}}`;
        if (value !== '') row.set(col, value);
      }
      if (row.size) grid.rows.set(rowNum, row);
    }
  }

  const { text, names } = gridText(grids, opts.sheet);
  const note = `${names.length} sheet${names.length === 1 ? '' : 's'}: ${names.join(', ')}. Each row starts with its row number and columns are lettered, so a cell can be named (B7). Formulas show their results${opts.sheet ? '' : '; pass sheet to read one sheet'}.`;
  return { text, format: 'Excel workbook', note, sheets: names };
}

// ── PowerPoint ──────────────────────────────────────────────────────────────

function slideText(xml: string): string {
  const paras: string[] = [];
  for (const p of xml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)) {
    const line = p[1]
      .replace(/<a:br\b[^>]*\/>/g, '\n')
      .replace(/<a:tab\b[^>]*\/>/g, '\t');
    const text = [...line.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>|(\n|\t)/g)].map((m) => (m[1] !== undefined ? unescapeXml(m[1]) : m[2])).join('');
    if (text.trim()) paras.push(text.trim());
  }
  return paras.join('\n');
}

export function pptx(buf: Buffer, entries: ZipEntry[]): Extract | null {
  const pres = xmlOf(buf, entries, 'ppt/presentation.xml');
  if (pres === null) return null;
  const rels = relations(buf, entries, 'ppt/presentation.xml');
  // The order slides are shown in, which is not always the order they are numbered in.
  let order = [...pres.matchAll(/<p:sldId\b[^>]*>/g)].map((m) => rels.get(attr(m[0], 'r:id') ?? '')).filter((p): p is string => !!p);
  if (!order.length) {
    order = entries.filter((e) => /^ppt\/slides\/slide\d+\.xml$/.test(e.name)).map((e) => e.name).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }
  const blocks: string[] = [];
  order.forEach((path, i) => {
    const xml = xmlOf(buf, entries, path);
    if (!xml) return;
    const body = slideText(xml);
    const notesPath = [...relations(buf, entries, path).values()].find((p) => /notesSlides\//.test(p));
    const notesXml = notesPath ? xmlOf(buf, entries, notesPath) : null;
    // The notes page repeats the slide number as a text box of its own.
    const notes = notesXml ? slideText(notesXml).split('\n').filter((l) => !/^(\d+|<[a-z-]+>)$/i.test(l.trim())).join('\n') : '';
    blocks.push(`## Slide ${i + 1}\n${body || '(no text)'}${notes ? `\nNotes: ${notes}` : ''}`);
  });
  return { text: blocks.join('\n\n'), format: 'PowerPoint presentation', note: `${blocks.length} slide${blocks.length === 1 ? '' : 's'}. Words and speaker notes are shown; pictures and charts are not.` };
}

// ── OpenDocument ────────────────────────────────────────────────────────────

function odfInline(xml: string): string {
  return unescapeXml(
    xml
      .replace(/<text:s\b[^>]*text:c="(\d+)"[^>]*\/>/g, (_, n: string) => ' '.repeat(Math.min(Number(n), 200)))
      .replace(/<text:s\b[^>]*\/>/g, ' ')
      .replace(/<text:tab\b[^>]*\/>/g, '\t')
      .replace(/<text:line-break\b[^>]*\/>/g, '\n')
      // Notes and tracked deletions sit inside the paragraph they belong to.
      .replace(/<text:note\b[\s\S]*?<\/text:note>/g, '')
      .replace(/<[^>]+>/g, ''),
  );
}

function odfTables(xml: string): Grid[] {
  const grids: Grid[] = [];
  for (const table of elements(xml, 'table:table')) {
    const grid: Grid = { name: attr(table.attrs, 'table:name') ?? `Sheet ${grids.length + 1}`, rows: new Map() };
    grids.push(grid);
    let r = 0;
    for (const rowEl of elements(table.inner, 'table:table-row')) {
      const repeatRows = Math.max(1, Number(attr(rowEl.attrs, 'table:number-rows-repeated') ?? 1));
      const row = new Map<number, string>();
      let c = 0;
      for (const cell of elements(rowEl.inner, 'table:(?:covered-)?table-cell')) {
        const repeat = Math.max(1, Number(attr(cell.attrs, 'table:number-columns-repeated') ?? 1));
        const paras = [...cell.inner.matchAll(/<text:p\b[^>]*>([\s\S]*?)<\/text:p>/g)].map((p) => odfInline(p[1]));
        let value = paras.join(' / ');
        // What is displayed can be a rounded or localised form; the stored value is the real one.
        const type = attr(cell.attrs, 'office:value-type');
        if (type === 'float' || type === 'currency' || type === 'percentage') {
          const stored = attr(cell.attrs, 'office:value');
          if (stored !== null && type === 'float') value = plainNumber(stored);
        } else if (type === 'date') {
          value = (attr(cell.attrs, 'office:date-value') ?? value).replace('T', ' ').replace(/ 00:00:00$/, '');
        }
        if (value !== '') for (let k = 0; k < Math.min(repeat, 64) && c + k < MAX_COLS; k += 1) row.set(c + k, value);
        c += repeat;
      }
      // An empty row repeated a million times is only padding to the bottom of the sheet.
      if (row.size) for (let k = 0; k < Math.min(repeatRows, 1000) && grid.rows.size < MAX_ROWS; k += 1) grid.rows.set(r + k + 1, row);
      r += repeatRows;
    }
  }
  return grids;
}

export function odf(buf: Buffer, entries: ZipEntry[], opts: { sheet?: string } = {}): (Extract & { sheets?: string[] }) | null {
  const content = xmlOf(buf, entries, 'content.xml');
  if (content === null) return null;
  const mime = zipFile(buf, entries, 'mimetype')?.toString('latin1').trim() ?? '';

  if (/spreadsheet/.test(mime) || /<office:spreadsheet\b/.test(content)) {
    const { text, names } = gridText(odfTables(content), opts.sheet);
    return { text, format: 'OpenDocument spreadsheet', sheets: names, note: `${names.length} sheet${names.length === 1 ? '' : 's'}: ${names.join(', ')}. Each row starts with its row number and columns are lettered.` };
  }

  const body = /<office:body\b[^>]*>([\s\S]*)<\/office:body>/.exec(content)?.[1] ?? content;
  if (/presentation/.test(mime) || /<office:presentation\b/.test(content)) {
    const slides = [...body.matchAll(/<draw:page\b([^>]*)>([\s\S]*?)<\/draw:page>/g)].map((m, i) => {
      const lines = (xml: string) => [...xml.matchAll(/<text:(?:p|h)\b[^>]*>([\s\S]*?)<\/text:(?:p|h)>/g)]
        .map((p) => odfInline(p[1]).trim())
        // "<number>" and its like are placeholders the program fills in when the slide is shown.
        .filter((t) => t && !/^<[a-z-]+>$/i.test(t));
      const notesXml = /<presentation:notes\b[\s\S]*?<\/presentation:notes>/.exec(m[2])?.[0] ?? '';
      const paras = lines(m[2].replace(notesXml, ''));
      const notes = lines(notesXml);
      return `## Slide ${i + 1}\n${paras.join('\n') || '(no text)'}${notes.length ? `\nNotes: ${notes.join(' ')}` : ''}`;
    });
    return { text: slides.join('\n\n'), format: 'OpenDocument presentation', note: `${slides.length} slide${slides.length === 1 ? '' : 's'}.` };
  }

  // A text document: tables become tab-separated rows, headings keep their rank.
  let s = body.replace(/<table:table-row\b[^>]*>([\s\S]*?)<\/table:table-row>/g, (_, inner: string) => {
    const cells = [...inner.matchAll(/<table:table-cell\b[^>]*?(?:\/>|>([\s\S]*?)<\/table:table-cell>)/g)].map((c) =>
      [...(c[1] ?? '').matchAll(/<text:(?:p|h)\b[^>]*>([\s\S]*?)<\/text:(?:p|h)>/g)].map((p) => odfInline(p[1]).trim()).filter(Boolean).join(' / '),
    );
    return `\u0001${cells.join('\t')}\n`;
  });
  s = s
    .replace(/<text:h\b([^>]*)>([\s\S]*?)<\/text:h>/g, (_, a: string, inner: string) => `\u0001${'#'.repeat(Math.min(6, Number(attr(a, 'text:outline-level') ?? 1)))} ${odfInline(inner)}\n`)
    .replace(/<text:list-item\b[^>]*>\s*<text:p\b[^>]*>/g, '<text:p>• ')
    .replace(/<text:p\b[^>]*>([\s\S]*?)<\/text:p>/g, (_, inner: string) => `\u0001${odfInline(inner)}\n`)
    .replace(/<text:p\b[^>]*\/>/g, '\n');
  const text = s.split('\u0001').slice(1).map((piece) => piece.replace(/<[^>]+>/g, '')).join('');
  return { text: tidy(text || stripTags(body)), format: 'OpenDocument text', note: 'Words, headings and tables are shown; pictures and formatting are not.' };
}

// ── EPUB ────────────────────────────────────────────────────────────────────

export function htmlToText(html: string): string {
  return tidy(
    unescapeXml(
      html
        .replace(/<(script|style|head|svg)\b[\s\S]*?<\/\1>/gi, '')
        .replace(/<h([1-6])\b[^>]*>/gi, (_, n: string) => `\n\n${'#'.repeat(Number(n))} `)
        .replace(/<li\b[^>]*>/gi, '\n• ')
        .replace(/<(br|hr)\b[^>]*\/?>/gi, '\n')
        .replace(/<\/(td|th)>/gi, '\t')
        .replace(/<\/(p|div|tr|h[1-6]|section|article|blockquote|pre|table|ul|ol|dt|dd)>/gi, '\n')
        .replace(/<[^>]+>/g, ''),
    ).replace(/[ \t]{2,}/g, ' '),
  );
}

export function epub(buf: Buffer, entries: ZipEntry[]): Extract | null {
  const container = xmlOf(buf, entries, 'META-INF/container.xml');
  const opfPath = container ? attr(/<rootfile\b[^>]*>/.exec(container)?.[0] ?? '', 'full-path') : null;
  const opf = opfPath ? xmlOf(buf, entries, opfPath) : null;
  if (!opfPath || !opf) return null;
  const dir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
  const items = new Map<string, string>();
  for (const m of opf.matchAll(/<(?:\w+:)?item\b[^>]*>/g)) {
    const id = attr(m[0], 'id');
    const href = attr(m[0], 'href');
    if (id && href) items.set(id, resolvePath(dir, decodeURIComponent(href)));
  }
  const title = stripTags(/<dc:title\b[^>]*>([\s\S]*?)<\/dc:title>/.exec(opf)?.[1] ?? '').trim();
  const author = stripTags(/<dc:creator\b[^>]*>([\s\S]*?)<\/dc:creator>/.exec(opf)?.[1] ?? '').trim();
  const chapters: string[] = [];
  for (const m of opf.matchAll(/<(?:\w+:)?itemref\b[^>]*>/g)) {
    const path = items.get(attr(m[0], 'idref') ?? '');
    const html = path ? xmlOf(buf, entries, path) : null;
    const text = html ? htmlToText(html) : '';
    if (text) chapters.push(text);
  }
  const head = [title && `# ${title}`, author && `by ${author}`].filter(Boolean).join('\n');
  return { text: [head, ...chapters].filter(Boolean).join('\n\n'), format: 'EPUB book', note: `${chapters.length} section${chapters.length === 1 ? '' : 's'}.` };
}
