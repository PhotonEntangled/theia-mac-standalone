import { gridText, numberKind, showNumber, type Extract, type Grid } from './office';
import { tidy } from './xml';

/**
 * The older Office formats: .doc, .xls and .ppt.
 *
 * Each is a small file system packed into one file (a "compound file"), with
 * the document held in binary records inside one of its streams. They are
 * still everywhere, so they are read here properly: the text of a Word
 * document, the cells of an Excel workbook, the text of each slide.
 */

const MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const END = 0xfffffffe;
const FREE = 0xffffffff;

export function isCompound(buf: Buffer): boolean {
  return buf.length > 512 && buf.subarray(0, 8).equals(MAGIC);
}

/** The named streams inside a compound file. */
export function compoundStreams(buf: Buffer): Map<string, Buffer> | null {
  if (!isCompound(buf)) return null;
  const sectorSize = 1 << buf.readUInt16LE(0x1e);
  const miniSize = 1 << buf.readUInt16LE(0x20);
  if (sectorSize !== 512 && sectorSize !== 4096) return null;
  const dirStart = buf.readUInt32LE(0x30);
  const cutoff = buf.readUInt32LE(0x38);
  const miniFatStart = buf.readUInt32LE(0x3c);
  let difatNext = buf.readUInt32LE(0x44);
  const sector = (n: number) => buf.subarray((n + 1) * sectorSize, (n + 2) * sectorSize);
  const inside = (n: number) => n < FREE - 4 && (n + 2) * sectorSize <= buf.length + sectorSize;

  // The table that says which sector follows which is itself spread over sectors listed here.
  const fatSectors: number[] = [];
  for (let i = 0; i < 109; i += 1) {
    const n = buf.readUInt32LE(0x4c + i * 4);
    if (inside(n)) fatSectors.push(n);
  }
  for (let guard = 0; inside(difatNext) && guard < 4096; guard += 1) {
    const s = sector(difatNext);
    const per = sectorSize / 4 - 1;
    for (let i = 0; i < per && i * 4 + 4 <= s.length; i += 1) {
      const n = s.readUInt32LE(i * 4);
      if (inside(n)) fatSectors.push(n);
    }
    difatNext = s.length >= sectorSize ? s.readUInt32LE(per * 4) : END;
  }
  const fat: number[] = [];
  for (const n of fatSectors) {
    const s = sector(n);
    for (let i = 0; i + 4 <= s.length; i += 4) fat.push(s.readUInt32LE(i));
  }

  const chain = (start: number, table: number[]): number[] => {
    const out: number[] = [];
    const seen = new Set<number>();
    for (let n = start; n < FREE - 4 && n < table.length && !seen.has(n) && out.length < 4_000_000; n = table[n]) {
      seen.add(n);
      out.push(n);
    }
    return out;
  };
  const readBig = (start: number, size?: number) => {
    const data = Buffer.concat(chain(start, fat).map(sector));
    return size === undefined ? data : data.subarray(0, size);
  };

  const dir = readBig(dirStart);
  if (dir.length < 128) return null;
  const miniFat: number[] = [];
  const miniFatData = miniFatStart < FREE - 4 ? readBig(miniFatStart) : Buffer.alloc(0);
  for (let i = 0; i + 4 <= miniFatData.length; i += 4) miniFat.push(miniFatData.readUInt32LE(i));
  // The root entry holds the stream that small streams are cut out of.
  const mini = readBig(dir.readUInt32LE(0x74), dir.readUInt32LE(0x78));

  const streams = new Map<string, Buffer>();
  for (let at = 0; at + 128 <= dir.length; at += 128) {
    const type = dir[at + 0x42];
    if (type !== 2) continue;
    const nameLen = Math.min(64, Math.max(2, dir.readUInt16LE(at + 0x40)));
    const name = dir.subarray(at, at + nameLen - 2).toString('utf16le');
    const start = dir.readUInt32LE(at + 0x74);
    const size = dir.readUInt32LE(at + 0x78);
    let data: Buffer;
    if (size < cutoff) {
      data = Buffer.concat(chain(start, miniFat).map((n) => mini.subarray(n * miniSize, (n + 1) * miniSize))).subarray(0, size);
    } else {
      data = readBig(start, size);
    }
    // A later entry of the same name is kept only if the first was empty.
    if (!streams.has(name) || !streams.get(name)!.length) streams.set(name, data);
  }
  return streams;
}

const cp1252 = new TextDecoder('windows-1252');

// ── Word 97–2003 ────────────────────────────────────────────────────────────

/** Word's own marks inside the text turned into ordinary line ends, tabs and nothing. */
function cleanWordText(raw: string): string {
  let out = '';
  let fieldCode = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    const c = raw.charCodeAt(i);
    // Between a field's start and its separator is the instruction ("PAGE", "HYPERLINK …"), not what the reader sees.
    if (c === 0x13) { fieldCode += 1; continue; }
    if (c === 0x14) { if (fieldCode > 0) fieldCode -= 1; continue; }
    if (c === 0x15) { continue; }
    if (fieldCode > 0) continue;
    if (c === 0x0d) out += '\n';
    else if (c === 0x07) {
      // The mark that ends a cell; a second one straight after ends the row.
      if (raw.charCodeAt(i - 1) === 0x07 && out.endsWith('\t')) out = `${out.slice(0, -1)}\n`;
      else out += '\t';
    }
    else if (c === 0x0b) out += '\n';
    else if (c === 0x0c) out += '\n\n';
    else if (c === 0x1e) out += '-';
    else if (c === 0x09) out += '\t';
    else if (c < 0x20) continue;
    else out += ch;
  }
  return out;
}

export function doc(streams: Map<string, Buffer>): Extract | null {
  const main = streams.get('WordDocument');
  if (!main || main.length < 0x1aa) return null;
  const flags = main.readUInt16LE(0x0a);
  if (flags & 0x0100) return { text: '', format: 'Word document (older format)', note: 'This document is locked with a password, so its words cannot be read.' };
  const table = streams.get(flags & 0x0200 ? '1Table' : '0Table') ?? streams.get('1Table') ?? streams.get('0Table');
  const fcClx = main.readUInt32LE(0x01a2);
  const lcbClx = main.readUInt32LE(0x01a6);
  let raw = '';
  if (table && lcbClx && fcClx + lcbClx <= table.length) {
    // The text is stored in pieces, each either one byte or two bytes a character.
    let p = fcClx;
    const end = fcClx + lcbClx;
    while (p < end && table[p] === 1) p += 3 + table.readUInt16LE(p + 1);
    if (p < end && table[p] === 2) {
      const lcb = table.readUInt32LE(p + 1);
      const plc = p + 5;
      const n = Math.floor((lcb - 4) / 12);
      for (let i = 0; i < n; i += 1) {
        const cpStart = table.readUInt32LE(plc + i * 4);
        const cpEnd = table.readUInt32LE(plc + (i + 1) * 4);
        const fc = table.readUInt32LE(plc + (n + 1) * 4 + i * 8 + 2);
        const count = cpEnd - cpStart;
        if (count <= 0 || count > 50_000_000) continue;
        if (fc & 0x40000000) {
          const at = (fc & 0x3fffffff) >>> 1;
          raw += cp1252.decode(main.subarray(at, at + count));
        } else {
          raw += main.subarray(fc & 0x3fffffff, (fc & 0x3fffffff) + count * 2).toString('utf16le');
        }
      }
    }
  }
  if (!raw) {
    // No piece table: the text runs from one marked offset to another, one byte a character.
    const from = main.readUInt32LE(0x18);
    const to = main.readUInt32LE(0x1c);
    if (to > from && to <= main.length) raw = cp1252.decode(main.subarray(from, to));
  }
  return { text: tidy(cleanWordText(raw)), format: 'Word document (older format)', note: 'Words and tables are shown; pictures and formatting are not.' };
}

// ── Excel 97–2003 ───────────────────────────────────────────────────────────

interface Rec { type: number; data: Buffer; at: number }

function* records(buf: Buffer, from = 0): Generator<Rec> {
  let at = from;
  while (at + 4 <= buf.length) {
    const type = buf.readUInt16LE(at);
    const len = buf.readUInt16LE(at + 2);
    if (at + 4 + len > buf.length) return;
    yield { type, data: buf.subarray(at + 4, at + 4 + len), at };
    at += 4 + len;
  }
}

/** A string as the newer records write it: a length, a flag for one or two bytes a character, then the characters. */
function biffString(data: Buffer, at: number, lenBytes: 1 | 2): { text: string; next: number } {
  const cch = lenBytes === 1 ? data[at] : data.readUInt16LE(at);
  let p = at + lenBytes;
  const flags = data[p] ?? 0;
  p += 1;
  let runs = 0;
  let ext = 0;
  if (flags & 0x08) { runs = data.readUInt16LE(p); p += 2; }
  if (flags & 0x04) { ext = data.readUInt32LE(p); p += 4; }
  const wide = (flags & 1) === 1;
  const bytes = cch * (wide ? 2 : 1);
  const text = wide ? data.subarray(p, p + bytes).toString('utf16le') : cp1252.decode(data.subarray(p, p + bytes));
  return { text, next: p + bytes + runs * 4 + ext };
}

/** The workbook's shared strings, which run on through any number of continuation records. */
function sharedStrings(parts: Buffer[]): string[] {
  const out: string[] = [];
  let seg = 0;
  let pos = 8;
  const left = () => parts[seg].length - pos;
  const advance = () => { seg += 1; pos = 0; return seg < parts.length; };
  const need = (n: number) => { while (seg < parts.length && left() < n) { if (left() > 0) return false; if (!advance()) return false; } return seg < parts.length; };
  const skip = (n: number) => {
    while (n > 0 && seg < parts.length) {
      const take = Math.min(n, left());
      pos += take;
      n -= take;
      if (n > 0 && !advance()) return;
    }
  };
  const total = parts[0].length >= 8 ? parts[0].readUInt32LE(4) : 0;
  while (out.length < total && seg < parts.length) {
    if (!need(3)) break;
    const cch = parts[seg].readUInt16LE(pos);
    let flags = parts[seg][pos + 2];
    pos += 3;
    let runs = 0;
    let ext = 0;
    if (flags & 0x08) { if (!need(2)) break; runs = parts[seg].readUInt16LE(pos); pos += 2; }
    if (flags & 0x04) { if (!need(4)) break; ext = parts[seg].readUInt32LE(pos); pos += 4; }
    let text = '';
    let remaining = cch;
    while (remaining > 0 && seg < parts.length) {
      const wide = (flags & 1) === 1;
      const fit = Math.min(remaining, Math.floor(left() / (wide ? 2 : 1)));
      if (fit > 0) {
        const bytes = fit * (wide ? 2 : 1);
        const chunk = parts[seg].subarray(pos, pos + bytes);
        text += wide ? chunk.toString('utf16le') : cp1252.decode(chunk);
        pos += bytes;
        remaining -= fit;
      }
      if (remaining > 0) {
        // A string that runs into the next record restates there whether it is one or two bytes a character.
        if (!advance()) break;
        flags = (flags & ~1) | (parts[seg][pos] & 1);
        pos += 1;
      }
    }
    skip(runs * 4 + ext);
    out.push(text);
  }
  return out;
}

function rk(value: number): number {
  let n: number;
  if (value & 2) n = value >> 2;
  else {
    const b = Buffer.alloc(8);
    b.writeUInt32LE((value & 0xfffffffc) >>> 0, 4);
    n = b.readDoubleLE(0);
  }
  return value & 1 ? n / 100 : n;
}

export function xls(streams: Map<string, Buffer>, opts: { sheet?: string } = {}): (Extract & { sheets: string[] }) | null {
  const book = streams.get('Workbook') ?? streams.get('Book');
  if (!book) return null;
  const format = 'Excel workbook (older format)';
  let old = false; // before Excel 97: one byte a character and no shared strings
  let date1904 = false;
  const formats = new Map<number, string>();
  const xfFormat: number[] = [];
  const sheets: { name: string; at: number; hidden: boolean; cells: boolean }[] = [];
  let sst: string[] = [];
  let sstParts: Buffer[] | null = null;
  let first = true;

  for (const rec of records(book)) {
    if (first) {
      if (rec.type !== 0x0809) return null;
      old = rec.data.readUInt16LE(0) < 0x0600;
      first = false;
      continue;
    }
    if (sstParts) {
      if (rec.type === 0x003c) { sstParts.push(rec.data); continue; }
      sst = sharedStrings(sstParts);
      sstParts = null;
    }
    if (rec.type === 0x002f) return { text: '', format, note: 'This workbook is locked with a password, so it cannot be read.', sheets: [] };
    if (rec.type === 0x0022) date1904 = rec.data.readUInt16LE(0) === 1;
    else if (rec.type === 0x041e) {
      const id = rec.data.readUInt16LE(0);
      formats.set(id, old ? cp1252.decode(rec.data.subarray(3, 3 + rec.data[2])) : biffString(rec.data, 2, 2).text);
    } else if (rec.type === 0x00e0) xfFormat.push(rec.data.readUInt16LE(2));
    else if (rec.type === 0x0085) {
      const name = old ? cp1252.decode(rec.data.subarray(7, 7 + rec.data[6])) : biffString(rec.data, 6, 1).text;
      sheets.push({ name, at: rec.data.readUInt32LE(0), hidden: (rec.data[4] & 3) !== 0, cells: rec.data[5] === 0 });
    } else if (rec.type === 0x00fc) sstParts = [rec.data];
    else if (rec.type === 0x000a) break;
  }
  if (sstParts) sst = sharedStrings(sstParts);

  const num = (n: number, xf: number) => {
    const id = xfFormat[xf];
    return showNumber(String(n), id === undefined ? null : numberKind(formats.get(id), id), date1904);
  };

  const grids: Grid[] = [];
  for (const sheet of sheets) {
    const grid: Grid = { name: sheet.name, rows: new Map(), hidden: sheet.hidden, formulas: 0 };
    grids.push(grid);
    if (!sheet.cells || sheet.at >= book.length) continue;
    const set = (r: number, c: number, v: string) => {
      if (v === '' || c >= 512) return;
      if (!grid.rows.has(r + 1)) { if (grid.rows.size >= 200_000) { grid.cut = true; return; } grid.rows.set(r + 1, new Map()); }
      grid.rows.get(r + 1)!.set(c, v);
    };
    let pending: { r: number; c: number } | null = null;
    let depth = 0;
    for (const rec of records(book, sheet.at)) {
      const d = rec.data;
      if (rec.type === 0x0809) { depth += 1; continue; }
      if (rec.type === 0x000a) { depth -= 1; if (depth <= 0) break; continue; }
      // A chart embedded in the sheet is a section of its own; its records are not cells.
      if (depth > 1 || d.length < 6) continue;
      const r = d.readUInt16LE(0);
      const c = d.readUInt16LE(2);
      const xf = d.readUInt16LE(4);
      switch (rec.type) {
        case 0x00fd: set(r, c, sst[d.readUInt32LE(6)] ?? ''); break;
        case 0x0204: case 0x00d6: set(r, c, old ? cp1252.decode(d.subarray(8, 8 + d.readUInt16LE(6))) : biffString(d, 6, 2).text); break;
        case 0x0203: set(r, c, num(d.readDoubleLE(6), xf)); break;
        case 0x027e: set(r, c, num(rk(d.readUInt32LE(6)), xf)); break;
        case 0x00bd: {
          const last = d.readUInt16LE(d.length - 2);
          for (let i = 0, col = c; col <= last && 4 + i * 6 + 6 <= d.length - 2; i += 1, col += 1) {
            set(r, col, num(rk(d.readUInt32LE(4 + i * 6 + 2)), d.readUInt16LE(4 + i * 6)));
          }
          break;
        }
        case 0x0006: {
          grid.formulas = (grid.formulas ?? 0) + 1;
          if (d.length >= 14 && d.readUInt16LE(12) === 0xffff) {
            const kind = d[6];
            if (kind === 0) pending = { r, c };
            else if (kind === 1) set(r, c, d[8] ? 'TRUE' : 'FALSE');
            else if (kind === 2) set(r, c, '#ERR');
          } else if (d.length >= 14) set(r, c, num(d.readDoubleLE(6), xf));
          break;
        }
        case 0x0207:
          if (pending) { set(pending.r, pending.c, old ? cp1252.decode(d.subarray(2, 2 + d.readUInt16LE(0))) : biffString(d, 0, 2).text); pending = null; }
          break;
        case 0x0205: set(r, c, d[7] ? '#ERR' : d[6] ? 'TRUE' : 'FALSE'); break;
        default: break;
      }
    }
  }
  const { text, names } = gridText(grids, opts.sheet);
  return {
    text,
    format,
    sheets: names,
    note: `${names.length} sheet${names.length === 1 ? '' : 's'}: ${names.join(', ')}. Each row starts with its row number and columns are lettered, so a cell can be named (B7). Formulas show their results.`,
  };
}

// ── PowerPoint 97–2003 ──────────────────────────────────────────────────────

export function ppt(streams: Map<string, Buffer>): Extract | null {
  const main = streams.get('PowerPoint Document');
  if (!main) return null;
  // Text is kept in two places: a list near the front with each slide's placeholders, and each
  // slide's own container. Masters (the templates behind the slides) are in neither and are skipped.
  const listed: string[][] = [];
  const listedNotes: string[][] = [];
  const own: string[][] = [];
  const ownNotes: string[][] = [];
  // Which slide each set of notes belongs to, and the slides' ids in the order they are shown.
  const slideIds: number[] = [];
  const notesFor: number[] = [];
  const walk = (from: number, to: number, depth: number, into: string[][] | null) => {
    let at = from;
    while (at + 8 <= to) {
      const head = main.readUInt16LE(at);
      const ver = head & 0x0f;
      const instance = head >> 4;
      const type = main.readUInt16LE(at + 2);
      const len = main.readUInt32LE(at + 4);
      const body = at + 8;
      const end = Math.min(to, body + len);
      if (type === 1011 && into) {
        into.push([]);
        if (into === listed && len >= 16) slideIds.push(main.readUInt32LE(body + 12));
      } else if (type === 1009 && into === ownNotes && len >= 4) notesFor[ownNotes.length - 1] = main.readUInt32LE(body);
      else if ((type === 4000 || type === 4008) && into) {
        if (!into.length) into.push([]);
        into[into.length - 1].push(type === 4000 ? main.subarray(body, end).toString('utf16le') : cp1252.decode(main.subarray(body, end)));
      } else if (type === 1016) { /* a master */ }
      else if (type === 4080) walk(body, end, depth + 1, instance === 0 ? listed : instance === 2 ? listedNotes : null);
      else if (type === 1006) { own.push([]); walk(body, end, depth + 1, own); }
      else if (type === 1008) { ownNotes.push([]); walk(body, end, depth + 1, ownNotes); }
      else if (ver === 0x0f && depth < 40) walk(body, end, depth + 1, into);
      at = body + len;
    }
  };
  walk(0, main.length, 0, null);
  const clean = (texts: string[] | undefined) => {
    const seen = new Set<string>();
    return (texts ?? [])
      .map((t) => t.replace(/[\r\u000b]/g, '\n').trim())
      .filter((t) => t && !/^[*\u2022]?$/.test(t) && !/^Click to edit /i.test(t))
      .filter((t) => (seen.has(t) ? false : (seen.add(t), true)));
  };
  const blocks: string[] = [];
  const total = Math.max(listed.length, own.length);
  for (let i = 0; i < total; i += 1) {
    const texts = clean([...(listed[i] ?? []), ...(own[i] ?? [])]);
    // Notes name the slide they go with; without that, they are taken in order.
    const mine = ownNotes.filter((_, n) => (slideIds[i] !== undefined && notesFor[n] !== undefined ? notesFor[n] === slideIds[i] : n === i));
    const notes = clean([...(listedNotes[i] ?? []), ...mine.flat()]);
    blocks.push(`## Slide ${i + 1}\n${texts.join('\n') || '(no text)'}${notes.length ? `\nNotes: ${notes.join(' ')}` : ''}`);
  }
  return { text: blocks.join('\n\n'), format: 'PowerPoint presentation (older format)', note: `${blocks.length} slide${blocks.length === 1 ? '' : 's'}. Words and speaker notes are shown; pictures and charts are not.` };
}
