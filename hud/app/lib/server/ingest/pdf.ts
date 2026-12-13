import zlib from 'zlib';

/**
 * The words in a PDF, and what was typed into its form fields.
 *
 * Written here, with nothing but zlib, so reading a document Jarvis was given
 * needs no extra package and no trip to a model. It reads the page text of
 * ordinary PDFs (from Word, a browser, a scanner's text layer, a form filler)
 * and the values of filled-in fields. It does not read pictures of text: a
 * scan with no text layer comes back empty, and the caller says so. A PDF
 * locked with a password is reported as such, not guessed at.
 */

export interface PdfText {
  text: string;
  pages: number;
  /** Form fields that had something typed or ticked. */
  fields: number;
  /** Locked with a password: nothing could be read. */
  encrypted: boolean;
}

interface Obj { dict: string; stream?: Buffer; at: number }
interface Font { map: Map<number, string> | null; wide: boolean }


// ── Reading values out of a dictionary's text ───────────────────────────────

/** The end of the value that starts at `i`: a nested dictionary, an array, a string, a reference or a single word. */
function valueEnd(s: string, i: number): number {
  while (i < s.length && /\s/.test(s[i])) i += 1;
  const c = s[i];
  if (c === '<' && s[i + 1] === '<') {
    let depth = 0;
    for (let j = i; j < s.length - 1; j += 1) {
      if (s[j] === '<' && s[j + 1] === '<') { depth += 1; j += 1; }
      else if (s[j] === '>' && s[j + 1] === '>') { depth -= 1; j += 1; if (!depth) return j + 1; }
      else if (s[j] === '(') j = stringEnd(s, j) - 1;
    }
    return s.length;
  }
  if (c === '[') {
    let depth = 0;
    for (let j = i; j < s.length; j += 1) {
      if (s[j] === '[') depth += 1;
      else if (s[j] === ']') { depth -= 1; if (!depth) return j + 1; }
      else if (s[j] === '(') j = stringEnd(s, j) - 1;
    }
    return s.length;
  }
  if (c === '(') return stringEnd(s, i);
  if (c === '<') { const e = s.indexOf('>', i); return e < 0 ? s.length : e + 1; }
  const ref = /^\d+\s+\d+\s+R\b/.exec(s.slice(i, i + 40));
  if (ref) return i + ref[0].length;
  let j = c === '/' ? i + 1 : i;
  while (j < s.length && !/[\s/<>[\]()]/.test(s[j])) j += 1;
  return j;
}

/** The end of the literal string that opens at `i`, honouring nesting and escapes. */
function stringEnd(s: string, i: number): number {
  let depth = 0;
  for (let j = i; j < s.length; j += 1) {
    const c = s[j];
    if (c === '\\') j += 1;
    else if (c === '(') depth += 1;
    else if (c === ')') { depth -= 1; if (!depth) return j + 1; }
  }
  return s.length;
}

/** The raw text of a key's value in a dictionary, or null. Only keys at the top level of `dict` count. */
function valueOf(dict: string, key: string): string | null {
  const re = new RegExp(`/${key}(?![A-Za-z0-9_.#-])`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(dict))) {
    // Skip a match that sits inside a nested dictionary.
    let depth = 0;
    for (let j = 0; j < m.index - 1; j += 1) {
      if (dict[j] === '<' && dict[j + 1] === '<') { depth += 1; j += 1; }
      else if (dict[j] === '>' && dict[j + 1] === '>') { depth -= 1; j += 1; }
      else if (dict[j] === '(') j = stringEnd(dict, j) - 1;
    }
    if (depth > 1) continue;
    const start = m.index + m[0].length;
    const end = valueEnd(dict, start);
    return dict.slice(start, end).trim();
  }
  return null;
}

const refOf = (v: string | null): number | null => {
  const m = v ? /^(\d+)\s+\d+\s+R$/.exec(v.trim()) : null;
  return m ? Number(m[1]) : null;
};

const refsIn = (v: string | null): number[] => (v ? [...v.matchAll(/(\d+)\s+\d+\s+R\b/g)].map((m) => Number(m[1])) : []);

// ── Strings ─────────────────────────────────────────────────────────────────

/** The bytes of a literal `( … )` or hex `< … >` string. */
function stringBytes(tok: string): Buffer {
  if (tok.startsWith('<')) {
    let hex = tok.slice(1, -1).replace(/[^0-9A-Fa-f]/g, '');
    if (hex.length % 2) hex += '0';
    return Buffer.from(hex, 'hex');
  }
  const body = tok.slice(1, -1);
  const out: number[] = [];
  for (let i = 0; i < body.length; i += 1) {
    const c = body[i];
    if (c !== '\\') { out.push(body.charCodeAt(i) & 0xff); continue; }
    i += 1;
    const e = body[i];
    if (e === 'n') out.push(10);
    else if (e === 'r') out.push(13);
    else if (e === 't') out.push(9);
    else if (e === 'b') out.push(8);
    else if (e === 'f') out.push(12);
    else if (e === '\r') { if (body[i + 1] === '\n') i += 1; }
    else if (e === '\n') { /* a line continued */ }
    else if (e >= '0' && e <= '7') {
      let oct = e;
      while (oct.length < 3 && body[i + 1] >= '0' && body[i + 1] <= '7') { i += 1; oct += body[i]; }
      out.push(parseInt(oct, 8) & 0xff);
    } else if (e !== undefined) out.push(e.charCodeAt(0) & 0xff);
  }
  return Buffer.from(out);
}

// The upper half of the usual Windows encoding, where it differs from Latin-1.
const WIN: Record<number, string> = {
  0x80: '€', 0x82: '‚', 0x83: 'ƒ', 0x84: '„', 0x85: '…', 0x86: '†', 0x87: '‡', 0x88: 'ˆ', 0x89: '‰', 0x8a: 'Š', 0x8b: '‹', 0x8c: 'Œ', 0x8e: 'Ž',
  0x91: '‘', 0x92: '’', 0x93: '“', 0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—', 0x98: '˜', 0x99: '™', 0x9a: 'š', 0x9b: '›', 0x9c: 'œ', 0x9e: 'ž', 0x9f: 'Ÿ',
};

function plain(bytes: Buffer): string {
  let out = '';
  for (const b of bytes) out += WIN[b] ?? (b < 32 && b !== 9 && b !== 10 && b !== 13 ? '' : String.fromCharCode(b));
  return out;
}

/** A string outside a page's text: a field's name or value, a title. */
function docString(tok: string): string {
  const b = stringBytes(tok);
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) {
    let out = '';
    for (let i = 2; i + 1 < b.length; i += 2) out += String.fromCharCode((b[i] << 8) | b[i + 1]);
    return out;
  }
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return b.subarray(3).toString('utf-8');
  return plain(b);
}

// ── Objects ─────────────────────────────────────────────────────────────────

function inflate(data: Buffer): Buffer | null {
  try { return zlib.inflateSync(data); } catch { /* try without the header */ }
  try { return zlib.inflateRawSync(data); } catch { /* damaged */ }
  try { return zlib.inflateSync(data, { finishFlush: zlib.constants.Z_SYNC_FLUSH }); } catch { return null; }
}

/** Bytes written out as printable characters, five for every four. */
function ascii85(data: Buffer): Buffer {
  const out: number[] = [];
  let group: number[] = [];
  const flush = (n: number) => {
    while (group.length < 5) group.push(84);
    let v = 0;
    for (const g of group) v = v * 85 + g;
    const bytes = [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
    out.push(...bytes.slice(0, n));
    group = [];
  };
  for (let i = 0; i < data.length; i += 1) {
    const c = data[i];
    if (c === 0x7e) break; // "~>" ends it
    if (c <= 0x20) continue;
    if (c === 0x7a && !group.length) { out.push(0, 0, 0, 0); continue; }
    if (c < 0x21 || c > 0x75) continue;
    group.push(c - 33);
    if (group.length === 5) flush(4);
  }
  if (group.length > 1) flush(group.length - 1);
  return Buffer.from(out);
}

/** What a stream holds once its compression is undone. Streams packed any other way are left out. */
function decoded(obj: Obj): Buffer | null {
  if (!obj.stream) return null;
  const filter = valueOf(obj.dict, 'Filter');
  if (!filter) return obj.stream;
  const names = [...filter.matchAll(/\/([A-Za-z0-9]+)/g)].map((m) => m[1]);
  let data: Buffer | null = obj.stream;
  for (const name of names) {
    if (!data) return null;
    if (name === 'FlateDecode' || name === 'Fl') data = inflate(data);
    else if (name === 'ASCIIHexDecode' || name === 'AHx') data = Buffer.from(data.toString('latin1').replace(/[^0-9A-Fa-f]/g, ''), 'hex');
    else if (name === 'ASCII85Decode' || name === 'A85') data = ascii85(data);
    else return null;
  }
  if (!data) return null;
  // Rows stored as differences from their neighbours, as cross-reference streams and pictures often are.
  const parms = valueOf(obj.dict, 'DecodeParms');
  const predictor = Number(/\/Predictor\s+(\d+)/.exec(parms ?? '')?.[1] ?? 1);
  if (predictor >= 10) {
    const columns = Number(/\/Columns\s+(\d+)/.exec(parms ?? '')?.[1] ?? 1);
    const colors = Number(/\/Colors\s+(\d+)/.exec(parms ?? '')?.[1] ?? 1);
    const bits = Number(/\/BitsPerComponent\s+(\d+)/.exec(parms ?? '')?.[1] ?? 8);
    const bpp = Math.max(1, Math.ceil((colors * bits) / 8));
    const width = Math.ceil((columns * colors * bits) / 8);
    const row = width + 1;
    const rows = Math.floor(data.length / row);
    const out = Buffer.alloc(rows * width);
    for (let r = 0; r < rows; r += 1) {
      const type = data[r * row];
      const at = r * width;
      for (let c = 0; c < width; c += 1) {
        const x = data[r * row + 1 + c];
        const left = c >= bpp ? out[at + c - bpp] : 0;
        const up = r ? out[at - width + c] : 0;
        let v = x;
        if (type === 1) v = x + left;
        else if (type === 2) v = x + up;
        else if (type === 3) v = x + ((left + up) >> 1);
        else if (type === 4) {
          const upLeft = r && c >= bpp ? out[at - width + c - bpp] : 0;
          const p0 = left + up - upLeft;
          const pa = Math.abs(p0 - left);
          const pb = Math.abs(p0 - up);
          const pc = Math.abs(p0 - upLeft);
          v = x + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft);
        }
        out[at + c] = v & 0xff;
      }
    }
    return out;
  }
  return data;
}

function readObjects(buf: Buffer): Map<number, Obj> {
  const raw = buf.toString('latin1');
  const objects = new Map<number, Obj>();
  // A later copy of an object replaces an earlier one: that is how a filled-in form is saved.
  const put = (num: number, obj: Obj) => {
    const had = objects.get(num);
    if (!had || obj.at >= had.at) objects.set(num, obj);
  };

  const head = /(\d+)\s+(\d+)\s+obj\b/g;
  let m: RegExpExecArray | null;
  while ((m = head.exec(raw))) {
    const num = Number(m[1]);
    const start = m.index + m[0].length;
    const streamAt = raw.indexOf('stream', start);
    const endObj = raw.indexOf('endobj', start);
    if (endObj < 0) break;
    if (streamAt >= 0 && streamAt < endObj && /^stream(\r\n|\n|\r)/.test(raw.slice(streamAt, streamAt + 8))) {
      const dict = raw.slice(start, streamAt);
      const dataAt = streamAt + 6 + (raw[streamAt + 6] === '\r' && raw[streamAt + 7] === '\n' ? 2 : 1);
      const len = Number(/^\d+$/.exec(valueOf(dict, 'Length') ?? '')?.[0] ?? -1);
      let dataEnd = -1;
      if (len >= 0 && /^\s*endstream/.test(raw.slice(dataAt + len, dataAt + len + 16))) dataEnd = dataAt + len;
      if (dataEnd < 0) {
        dataEnd = raw.indexOf('endstream', dataAt);
        if (dataEnd < 0) break;
        // The line end before the word is not part of the data.
        if (raw[dataEnd - 1] === '\n') dataEnd -= 1;
        if (raw[dataEnd - 1] === '\r') dataEnd -= 1;
      }
      put(num, { dict, stream: buf.subarray(dataAt, dataEnd), at: m.index });
      head.lastIndex = raw.indexOf('endstream', dataEnd) + 9;
    } else {
      put(num, { dict: raw.slice(start, endObj), at: m.index });
      head.lastIndex = endObj + 6;
    }
  }

  // Objects packed inside other objects, as most recent PDFs keep their dictionaries.
  for (const [, holder] of [...objects]) {
    if (!/\/Type\s*\/ObjStm\b/.test(holder.dict)) continue;
    const data = decoded(holder);
    if (!data) continue;
    const n = Number(/^\d+/.exec(valueOf(holder.dict, 'N') ?? '')?.[0] ?? 0);
    const first = Number(/^\d+/.exec(valueOf(holder.dict, 'First') ?? '')?.[0] ?? 0);
    const text = data.toString('latin1');
    const nums = text.slice(0, first).trim().split(/\s+/).map(Number);
    for (let i = 0; i < n; i += 1) {
      const num = nums[i * 2];
      const off = nums[i * 2 + 1];
      const next = i + 1 < n ? nums[(i + 1) * 2 + 1] : text.length - first;
      if (!Number.isFinite(num) || !Number.isFinite(off)) break;
      put(num, { dict: text.slice(first + off, first + next), at: holder.at });
    }
  }
  return objects;
}

// ── Fonts ───────────────────────────────────────────────────────────────────

const hexNum = (h: string) => parseInt(h, 16);
const hexText = (h: string) => {
  let out = '';
  for (let i = 0; i + 3 < h.length; i += 4) out += String.fromCharCode(parseInt(h.slice(i, i + 4), 16));
  // A two-digit target is a single byte.
  if (h.length === 2) out = String.fromCharCode(parseInt(h, 16));
  return out;
};

/** The table that turns a font's own character numbers into ordinary letters. */
function unicodeMap(cmap: string): { map: Map<number, string>; wide: boolean } {
  const map = new Map<number, string>();
  let wide = false;
  const space = /begincodespacerange([\s\S]*?)endcodespacerange/.exec(cmap);
  if (space) wide = [...space[1].matchAll(/<([0-9A-Fa-f]+)>/g)].some((m) => m[1].length > 2);
  for (const block of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const m of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]*)>/g)) {
      if (m[1].length > 2) wide = true;
      map.set(hexNum(m[1]), hexText(m[2]));
    }
  }
  for (const block of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    const re = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(<([0-9A-Fa-f]*)>|\[([^\]]*)\])/g;
    for (const m of block[1].matchAll(re)) {
      if (m[1].length > 2) wide = true;
      const lo = hexNum(m[1]);
      const hi = Math.min(hexNum(m[2]), lo + 65535);
      if (m[5] !== undefined) {
        const list = [...m[5].matchAll(/<([0-9A-Fa-f]*)>/g)].map((x) => hexText(x[1]));
        for (let c = lo; c <= hi && c - lo < list.length; c += 1) map.set(c, list[c - lo]);
      } else {
        const base = hexText(m[4]);
        const last = base.charCodeAt(base.length - 1);
        for (let c = lo; c <= hi; c += 1) map.set(c, base.slice(0, -1) + String.fromCharCode(last + (c - lo)));
      }
    }
  }
  return { map, wide };
}

/** Roughly how wide a run of text is, in units of its font size. */
function widthOf(text: string): number {
  let w = 0;
  for (const ch of text) {
    if (ch === ' ') w += 0.27;
    else if ("iltjfI.,;:'!|()[]`".includes(ch)) w += 0.29;
    else if ('mwMW@—'.includes(ch)) w += 0.86;
    else if (ch >= 'A' && ch <= 'Z') w += 0.67;
    else if (ch > '\u2e7f') w += 1;
    else w += 0.5;
  }
  return w;
}

// ── Pages ───────────────────────────────────────────────────────────────────

class Reader {
  private fonts = new Map<number, Font>();
  private out: string[] = [];
  // Where the text is, as far as it can be told without the fonts' own widths: enough to know
  // a new line from the same line, and a gap between words from a nudge between letters.
  private lastY: number | null = null;
  private lineX = 0;
  private penX: number | null = null;
  private size = 10;
  private scale = 1;

  private objects: Map<number, Obj>;

  constructor(objects: Map<number, Obj>) {
    this.objects = objects;
  }

  /** A value that may be written in place or kept in another object. */
  resolve(v: string | null): string | null {
    const ref = refOf(v);
    if (ref === null) return v;
    return this.objects.get(ref)?.dict.trim() ?? null;
  }

  private font(ref: number | null, inline: string | null): Font {
    if (ref !== null && this.fonts.has(ref)) return this.fonts.get(ref)!;
    const dict = ref !== null ? this.objects.get(ref)?.dict ?? '' : inline ?? '';
    let font: Font = { map: null, wide: /\/Subtype\s*\/Type0\b/.test(dict) };
    const tu = refOf(valueOf(dict, 'ToUnicode'));
    const obj = tu !== null ? this.objects.get(tu) : undefined;
    const data = obj ? decoded(obj) : null;
    if (data) {
      const parsed = unicodeMap(data.toString('latin1'));
      // How many bytes make a character is the font's kind, not what its table claims:
      // Word writes a two-byte range into the table of an ordinary one-byte font.
      font = { map: parsed.map, wide: font.wide };
    }
    if (ref !== null) this.fonts.set(ref, font);
    return font;
  }

  private show(bytes: Buffer, font: Font | null): string {
    let out = '';
    if (!font?.map) out = font?.wide ? '' : plain(bytes);
    else if (font.wide) {
      for (let i = 0; i + 1 < bytes.length; i += 2) out += font.map.get((bytes[i] << 8) | bytes[i + 1]) ?? '';
    } else {
      for (const b of bytes) out += font.map.get(b) ?? (WIN[b] ?? (b >= 32 ? String.fromCharCode(b) : ''));
    }
    if (this.penX !== null) this.penX += widthOf(out) * this.size * this.scale;
    return out;
  }

  /** The pen is being put somewhere: a new line, a gap, or straight on from the last letter. */
  private moveTo(x: number, y: number | null) {
    const em = this.size * this.scale;
    if (y !== null && this.lastY !== null && Math.abs(y - this.lastY) > Math.max(1.5, em * 0.45)) this.newline();
    else if (this.penX !== null && (x - this.penX > em * 0.17 || x < this.penX - em * 1.5)) this.gap();
    if (y !== null) this.lastY = y;
    this.lineX = x;
    this.penX = x;
  }

  private newline() {
    if (this.out.length && this.out[this.out.length - 1] !== '\n') this.out.push('\n');
  }

  private gap() {
    const last = this.out[this.out.length - 1];
    if (last && !/\s$/.test(last)) this.out.push(' ');
  }

  /** Read one stream of drawing instructions, following any forms it draws. */
  content(data: Buffer, resources: string | null, depth: number) {
    const s = data.toString('latin1');
    const fontDict = this.resolve(valueOf(resources ?? '', 'Font'));
    const xobjects = this.resolve(valueOf(resources ?? '', 'XObject'));
    const stack: string[] = [];
    let font: Font | null = null;
    let i = 0;
    const n = s.length;

    while (i < n) {
      const c = s[i];
      if (c === ' ' || c === '\n' || c === '\r' || c === '\t' || c === '\f' || c === '\0') { i += 1; continue; }
      if (c === '%') { while (i < n && s[i] !== '\n' && s[i] !== '\r') i += 1; continue; }
      if (c === '(') { const e = stringEnd(s, i); stack.push(s.slice(i, e)); i = e; continue; }
      if (c === '<' && s[i + 1] === '<') { const e = valueEnd(s, i); stack.push(s.slice(i, e)); i = e; continue; }
      if (c === '<') { const e = s.indexOf('>', i); const end = e < 0 ? n : e + 1; stack.push(s.slice(i, end)); i = end; continue; }
      if (c === '[') { const e = valueEnd(s, i); stack.push(s.slice(i, e)); i = e; continue; }
      if (c === ']' || c === '>' || c === ')') { i += 1; continue; }

      let j = c === '/' ? i + 1 : i;
      while (j < n && !/[\s/<>[\]()%]/.test(s[j])) j += 1;
      if (j === i) { i += 1; continue; }
      const tok = s.slice(i, j);
      i = j;
      if (c === '/' || /^[-+.\d]/.test(tok)) { stack.push(tok); continue; }

      // An operator: what came before it are its operands.
      switch (tok) {
        case 'BT': this.lineX = 0; break;
        case 'Tf': {
          const size = Math.abs(Number(stack[stack.length - 1]));
          if (size > 0) this.size = size;
          const name = stack[stack.length - 2]?.slice(1);
          const v = name && fontDict ? valueOf(fontDict, name) : null;
          font = v ? this.font(refOf(v), refOf(v) === null ? v : null) : null;
          break;
        }
        case 'Td': case 'TD': {
          const tx = Number(stack[stack.length - 2]);
          const ty = Number(stack[stack.length - 1]);
          if (Math.abs(ty) > 0.5) {
            this.newline();
            this.lineX += tx * this.scale;
            this.penX = this.lineX;
            if (this.lastY !== null) this.lastY += ty * this.scale;
          } else {
            this.moveTo(this.lineX + tx * this.scale, null);
          }
          break;
        }
        case 'Tm': {
          const x = Number(stack[stack.length - 2]);
          const y = Number(stack[stack.length - 1]);
          const a = Math.abs(Number(stack[stack.length - 6]));
          this.scale = a > 0 ? a : 1;
          this.moveTo(x, y);
          break;
        }
        case 'T*': this.newline(); this.penX = this.lineX; break;
        case "'": case '"': this.newline(); this.penX = this.lineX;
        // falls through
        case 'Tj': {
          const str = stack[stack.length - 1];
          if (str && (str[0] === '(' || str[0] === '<')) this.out.push(this.show(stringBytes(str), font));
          break;
        }
        case 'TJ': {
          const arr = stack[stack.length - 1] ?? '';
          let k = 1;
          while (k < arr.length - 1) {
            const ch = arr[k];
            if (ch === '(') { const e = stringEnd(arr, k); this.out.push(this.show(stringBytes(arr.slice(k, e)), font)); k = e; }
            else if (ch === '<') { const e = arr.indexOf('>', k) + 1 || arr.length; this.out.push(this.show(stringBytes(arr.slice(k, e)), font)); k = e; }
            else if (/[-+.\d]/.test(ch)) {
              let e = k;
              while (e < arr.length && /[-+.\d]/.test(arr[e])) e += 1;
              // A large step backwards between pieces is a space the document did not spell out.
              const step = Number(arr.slice(k, e));
              if (step < -200) this.gap();
              if (this.penX !== null && Number.isFinite(step)) this.penX -= (step / 1000) * this.size * this.scale;
              k = e;
            } else k += 1;
          }
          break;
        }
        case 'Do': {
          const name = stack[stack.length - 1]?.slice(1);
          const ref = name && xobjects ? refOf(valueOf(xobjects, name)) : null;
          const form = ref !== null ? this.objects.get(ref) : undefined;
          if (form && depth < 5 && /\/Subtype\s*\/Form\b/.test(form.dict)) {
            const inner = decoded(form);
            if (inner) this.content(inner, this.resolve(valueOf(form.dict, 'Resources')) ?? resources, depth + 1);
          }
          break;
        }
        case 'BI': {
          // A picture written in place: skip to its end without reading its bytes as instructions.
          const end = s.indexOf('EI', s.indexOf('ID', i));
          i = end < 0 ? n : end + 2;
          break;
        }
        default: break;
      }
      stack.length = 0;
    }
  }

  page(dict: string, inherited: string | null) {
    const resources = this.resolve(valueOf(dict, 'Resources')) ?? inherited;
    const contents = valueOf(dict, 'Contents');
    const refs = refOf(contents) !== null ? [refOf(contents)!] : refsIn(contents);
    // Contents may point at an object that is itself a list of streams.
    const list = refs.flatMap((r) => {
      const o = this.objects.get(r);
      return o && !o.stream ? refsIn(o.dict) : [r];
    });
    const parts: Buffer[] = [];
    for (const r of list) {
      const o = this.objects.get(r);
      const data = o ? decoded(o) : null;
      if (data) parts.push(data, Buffer.from('\n'));
    }
    this.lastY = null;
    this.penX = null;
    this.lineX = 0;
    this.scale = 1;
    if (parts.length) this.content(Buffer.concat(parts), resources, 0);
    this.out.push('\n\n');
  }

  text(): string {
    return this.out.join('');
  }
}

/** Every page, in reading order. */
function pagesInOrder(objects: Map<number, Obj>, reader: Reader): { dict: string; resources: string | null }[] {
  const found: { dict: string; resources: string | null }[] = [];
  const seen = new Set<number>();
  const walk = (ref: number, inherited: string | null, depth: number) => {
    if (seen.has(ref) || depth > 60) return;
    seen.add(ref);
    const dict = objects.get(ref)?.dict;
    if (!dict) return;
    const resources = reader.resolve(valueOf(dict, 'Resources')) ?? inherited;
    if (/\/Type\s*\/Pages\b/.test(dict) || (valueOf(dict, 'Kids') && !/\/Type\s*\/Page\b/.test(dict))) {
      for (const kid of refsIn(valueOf(dict, 'Kids'))) walk(kid, resources, depth + 1);
    } else {
      found.push({ dict, resources });
    }
  };
  for (const [, obj] of objects) {
    if (!/\/Type\s*\/Catalog\b/.test(obj.dict)) continue;
    const root = refOf(valueOf(obj.dict, 'Pages'));
    if (root !== null) walk(root, null, 0);
  }
  if (!found.length) {
    // No usable page tree: take whatever calls itself a page, in the order it was numbered.
    for (const num of [...objects.keys()].sort((a, b) => a - b)) {
      const dict = objects.get(num)!.dict;
      if (/\/Type\s*\/Page\b(?!s)/.test(dict)) found.push({ dict, resources: null });
    }
  }
  return found;
}

/** What was typed, ticked or chosen in the document's form fields. */
function formFields(objects: Map<number, Obj>): string[] {
  const lines: string[] = [];
  const seen = new Set<string>();
  const nameOf = (dict: string, depth = 0): string => {
    const own = valueOf(dict, 'T');
    const here = own && (own[0] === '(' || own[0] === '<') ? docString(own) : '';
    const parent = refOf(valueOf(dict, 'Parent'));
    const up = parent !== null && depth < 8 ? nameOf(objects.get(parent)?.dict ?? '', depth + 1) : '';
    return [up, here].filter(Boolean).join(' › ');
  };
  for (const num of [...objects.keys()].sort((a, b) => a - b)) {
    const dict = objects.get(num)!.dict;
    if (!/\/T\s*[(<]/.test(dict)) continue;
    let v = valueOf(dict, 'V');
    if (!v) continue;
    const ref = refOf(v);
    if (ref !== null) {
      const target = objects.get(ref);
      const data = target?.stream ? decoded(target) : null;
      v = data ? `(${data.toString('latin1').replace(/[()\\]/g, '\\$&')})` : target?.dict.trim() ?? null;
      if (!v) continue;
    }
    let value: string;
    if (v[0] === '(' || (v[0] === '<' && v[1] !== '<')) value = docString(v).replace(/\s*[\r\n]+\s*/g, ' / ').trim();
    else if (v[0] === '/') value = v === '/Off' ? '' : v === '/Yes' || v === '/On' ? 'ticked' : `ticked (${v.slice(1)})`;
    else if (v[0] === '[') value = [...v.matchAll(/\(((?:\\.|[^\\)])*)\)/g)].map((m) => docString(`(${m[1]})`)).join(', ');
    else continue;
    if (!value) continue;
    const name = nameOf(dict).replace(/\s+/g, ' ').trim() || 'Field';
    const line = `${name}: ${value}`;
    if (seen.has(line)) continue;
    seen.add(line);
    lines.push(line);
  }
  return lines;
}

function tidy(text: string): string {
  return text
    .replace(/\u0000/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function pdfText(buf: Buffer): PdfText {
  if (buf.subarray(0, 1024).toString('latin1').indexOf('%PDF-') < 0) throw new Error('That is not a PDF.');
  const objects = readObjects(buf);
  // The key to a locked document is named where the file's parts are listed.
  const raw = buf.toString('latin1');
  const encrypted = /\/Encrypt\s+(\d+\s+\d+\s+R|<<)/.test(raw);
  if (encrypted) return { text: '', pages: 0, fields: 0, encrypted: true };

  const reader = new Reader(objects);
  const pages = pagesInOrder(objects, reader);
  for (const p of pages) {
    try { reader.page(p.dict, p.resources); } catch { /* one unreadable page does not cost the rest */ }
  }
  const fields = formFields(objects);
  const body = tidy(reader.text());
  const filled = fields.length ? `Filled-in fields:\n${fields.join('\n')}` : '';
  return { text: [body, filled].filter(Boolean).join('\n\n'), pages: pages.length, fields: fields.length, encrypted: false };
}

// ── Pictures of pages ───────────────────────────────────────────────────────

export interface PdfPicture { width: number; height: number; page: number }

interface Picture extends PdfPicture { ref: number }

/** The page-sized pictures in the document, in page order: what a scan is made of. */
function pictures(objects: Map<number, Obj>): Picture[] {
  const reader = new Reader(objects);
  const found: Picture[] = [];
  const seen = new Set<number>();
  const take = (ref: number, page: number) => {
    const obj = objects.get(ref);
    if (!obj?.stream || seen.has(ref) || !/\/Subtype\s*\/Image\b/.test(obj.dict)) return;
    const width = Number(reader.resolve(valueOf(obj.dict, 'Width')) ?? 0);
    const height = Number(reader.resolve(valueOf(obj.dict, 'Height')) ?? 0);
    // Logos, stamps and rules are pictures too; a page is far larger than any of them.
    if (width < 300 || height < 300) return;
    seen.add(ref);
    found.push({ ref, width, height, page });
  };
  pagesInOrder(objects, reader).forEach((p, i) => {
    const xobjects = reader.resolve(valueOf(p.resources ?? '', 'XObject'));
    for (const ref of refsIn(xobjects)) take(ref, i + 1);
  });
  if (!found.length) for (const num of [...objects.keys()].sort((a, b) => a - b)) take(num, 0);
  return found;
}

export function pdfPictures(buf: Buffer): PdfPicture[] {
  try {
    return pictures(readObjects(buf)).map(({ width, height, page }) => ({ width, height, page }));
  } catch {
    return [];
  }
}

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(data: Buffer): number {
  let c = 0xffffffff;
  for (const b of data) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Plain rows of grey or colour bytes written out as a PNG. */
function png(width: number, height: number, channels: 1 | 3, pixels: Buffer): Buffer {
  const stride = width * channels;
  const rows = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) pixels.copy(rows, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  const chunk = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length, 0);
    head.write(type, 4, 'latin1');
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
    return Buffer.concat([head, body, tail]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = channels === 1 ? 0 : 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

/** One of the document's page pictures as a file a browser can show, or null when it is stored in a way this cannot unpack. */
export function pdfPicture(buf: Buffer, index: number): { mime: string; data: Buffer } | null {
  const objects = readObjects(buf);
  const pic = pictures(objects)[index];
  const obj = pic ? objects.get(pic.ref) : undefined;
  if (!pic || !obj?.stream) return null;
  const filters = [...(valueOf(obj.dict, 'Filter') ?? '').matchAll(/\/([A-Za-z0-9]+)/g)].map((m) => m[1]);
  const last = filters[filters.length - 1];
  if (last === 'DCTDecode' || last === 'DCT') {
    // Already a JPEG; anything wrapped round it is ordinary compression.
    const inner = filters.length > 1 ? decoded({ ...obj, dict: obj.dict.replace(/\/(DCTDecode|DCT)\b/, '') }) : obj.stream;
    return inner ? { mime: 'image/jpeg', data: Buffer.from(inner) } : null;
  }
  if (last === 'JPXDecode') return { mime: 'image/jp2', data: Buffer.from(obj.stream) };
  const data = decoded(obj);
  if (!data) return null;
  const bits = Number(valueOf(obj.dict, 'BitsPerComponent') ?? 8);
  const space = valueOf(obj.dict, 'ColorSpace') ?? '';
  const channels = /DeviceRGB|CalRGB/.test(space) || data.length >= pic.width * pic.height * 3 ? 3 : 1;
  if (bits === 8 && data.length >= pic.width * pic.height * channels && !/Indexed|CMYK/.test(space)) return { mime: 'image/png', data: png(pic.width, pic.height, channels, data) };
  if (bits === 1 && data.length >= Math.ceil(pic.width / 8) * pic.height) {
    // One bit a pixel, as a black-and-white scan is stored: spread to a byte a pixel.
    const stride = Math.ceil(pic.width / 8);
    const grey = Buffer.alloc(pic.width * pic.height);
    const blackIsOne = /\/Decode\s*\[\s*1\s+0\s*\]/.test(obj.dict) || /ImageMask\s+true/.test(obj.dict);
    for (let y = 0; y < pic.height; y += 1) {
      for (let x = 0; x < pic.width; x += 1) {
        const bit = (data[y * stride + (x >> 3)] >> (7 - (x & 7))) & 1;
        grey[y * pic.width + x] = (bit ? !blackIsOne : blackIsOne) ? 255 : 0;
      }
    }
    return { mime: 'image/png', data: png(pic.width, pic.height, 1, grey) };
  }
  return null;
}
