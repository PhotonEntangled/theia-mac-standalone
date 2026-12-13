import { pdfPictures, pdfText } from './pdf';
import { isZip, zipEntries, zipRead, type ZipEntry } from './zip';
import { docx, epub, htmlToText, odf, pptx, xlsx } from './office';
import { compoundStreams, doc, isCompound, ppt, xls } from './legacy';
import { rtfText } from './rtf';
import { decodeText, looksLikeText, notebookText, readableRuns } from './text';
import {
  gcodeFacts, glbFacts, gltfFacts, gunzip, imageFacts, listing, mediaFacts, objFacts, stlAscii, stlBinary, tarEntries, threeMfFacts,
} from './media';
import { tidy } from './xml';

/**
 * Whatever a file is, what Jarvis can get out of it.
 *
 * Every file gives back something: its text if it is text or code in any
 * encoding, its words and numbers if it is a document, a spreadsheet or
 * slides, a list of what is inside if it is an archive, and plain facts
 * (size, length, shape) if it is a picture, a recording or a 3D model. A
 * format nobody here knows still gives up whatever readable words it holds.
 *
 * Files are recognised by what is in them first and by their name second, so
 * a wrong or missing extension does not matter.
 */

export interface Extracted {
  text: string;
  /** What the file was read as, in plain words. */
  format: string;
  /**
   * text: the file itself, which can be rewritten. document: words taken out of it.
   * summary: facts about a file with no words. strings: readable fragments of an unknown format.
   */
  how: 'text' | 'document' | 'summary' | 'strings';
  note?: string;
  /** For workbooks: the sheets by name. */
  sheets?: string[];
  /** For archives: the files inside that can be asked for by name. */
  entries?: string[];
  encoding?: string;
}

export interface ExtractOptions {
  /** A workbook: only this sheet, by name or number. */
  sheet?: string;
  /** An archive: read this file inside it instead of listing the archive. */
  entry?: string;
  /** A workbook: show each formula beside its result. */
  formulas?: boolean;
  /** A web page: "words" gives what a reader sees instead of the page's source. */
  view?: 'words';
}

const extOf = (name: string) => {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
};

/** A PDF with no words in it: say so, and say how many page pictures there are to look at instead. */
function scanNote(buf: Buffer, pages: number): string {
  const pics = pdfPictures(buf).length;
  const base = `This PDF has ${pages || 'no readable'} page${pages === 1 ? '' : 's'} but no text in it: it is a scan or a photo of a document.`;
  return pics
    ? `${base} It holds ${pics} page picture${pics === 1 ? '' : 's'}: use look with page 1${pics > 1 ? ` to ${pics}` : ''} to see ${pics === 1 ? 'it' : 'them'} and read what ${pics === 1 ? 'it says' : 'they say'}.`
    : `${base} Its pages are stored in a way that cannot be shown here.`;
}

/** What kind of table a delimited file is: how many rows, and its column names. */
function tableFacts(text: string, ext: string): string | null {
  const first = text.slice(0, 20_000).split(/\r?\n/).filter((l) => l.trim());
  if (first.length < 2) return null;
  const candidates = ext === 'tsv' ? ['\t'] : [',', ';', '\t', '|'];
  const delim = candidates.map((d) => ({ d, n: first[0].split(d).length, same: first.slice(1, 6).every((l) => Math.abs(l.split(d).length - first[0].split(d).length) <= 1) }))
    .filter((c) => c.n > 1 && c.same).sort((a, b) => b.n - a.n)[0];
  if (!delim) return null;
  const cols = first[0].split(delim.d).map((c) => c.trim().replace(/^"|"$/g, ''));
  const rows = text.split(/\r?\n/).filter((l) => l.trim()).length - 1;
  return `Table: ${rows.toLocaleString('en-US')} row${rows === 1 ? '' : 's'} and ${cols.length} columns (${cols.slice(0, 30).join(', ')}${cols.length > 30 ? ', …' : ''}).`;
}

function fromText(name: string, buf: Buffer): Extracted {
  const { text, encoding } = decodeText(buf);
  const ext = extOf(name);
  const base: Extracted = { text, format: 'Text', how: 'text', encoding };
  if (ext === 'ipynb') {
    const cells = notebookText(text);
    if (cells !== null) return { text: cells, format: 'Jupyter notebook', how: 'document', note: 'Shown cell by cell. The file itself is JSON; change it with an agent, not by rewriting this view.' };
  }
  if (ext === 'rtf' || text.startsWith('{\\rtf')) return { text: rtfText(text), format: 'Rich Text document', how: 'document', note: 'Words are shown; formatting is not.' };
  let note: string | null = null;
  if (ext === 'csv' || ext === 'tsv') { base.format = 'Table (CSV)'; note = tableFacts(text, ext); }
  else if (ext === 'obj') { base.format = '3D model (OBJ)'; note = objFacts(text); }
  else if (ext === 'stl') { base.format = '3D model (STL)'; note = stlAscii(text); }
  else if (ext === 'gltf') { base.format = '3D model (glTF)'; note = gltfFacts(text, false); }
  else if (['gcode', 'gco', 'g', 'nc', 'tap', 'bgcode'].includes(ext)) { base.format = 'G-code'; note = gcodeFacts(text); }
  else if (ext === 'step' || ext === 'stp') {
    base.format = '3D model (STEP)';
    const products = [...new Set([...text.matchAll(/PRODUCT\s*\(\s*'([^']*)'/g)].map((m) => m[1]).filter(Boolean))];
    const made = /FILE_NAME\s*\([\s\S]*?,\s*'([^']*)'\s*,\s*'[^']*'\s*\)/.exec(text.slice(0, 4000))?.[1];
    note = `STEP model${products.length ? `: parts ${products.slice(0, 15).join(', ')}` : ''}${made ? `; written by ${made}` : ''}. The file is a list of geometry definitions, not something to read line by line.`;
  } else if (ext === 'json' || ext === 'geojson') base.format = 'JSON';
  else if (ext === 'md' || ext === 'markdown') base.format = 'Markdown';
  else if (ext === 'html' || ext === 'htm') { base.format = 'Web page (HTML)'; note = 'This is the page\'s source. Its visible words alone can be had by reading it with view set to "words".'; }
  else if (ext === 'svg') base.format = 'Vector drawing (SVG source)';
  else if (ext) base.format = `Text (.${ext})`;
  // Anything not UTF-8 was decoded on a best guess; say so, in case it reads as nonsense.
  if (encoding !== 'UTF-8') note = [note, `Read as ${encoding}.`].filter(Boolean).join(' ');
  if (note) base.note = note;
  return base;
}

function fromZip(name: string, buf: Buffer, entries: ZipEntry[], opts: ExtractOptions, depth: number): Extracted {
  const has = (n: string) => entries.some((e) => e.name === n);
  if (has('word/document.xml')) {
    const r = docx(buf, entries);
    if (r) return { ...r, how: 'document' };
  }
  if (has('xl/workbook.xml')) {
    const r = xlsx(buf, entries, opts);
    if (r) return { ...r, how: 'document' };
  }
  if (has('ppt/presentation.xml')) {
    const r = pptx(buf, entries);
    if (r) return { ...r, how: 'document' };
  }
  if (has('content.xml') && (has('mimetype') || has('META-INF/manifest.xml'))) {
    const r = odf(buf, entries, opts);
    if (r) return { ...r, how: 'document' };
  }
  if (has('META-INF/container.xml')) {
    const r = epub(buf, entries);
    if (r) return { ...r, how: 'document' };
  }
  if (has('3D/3dmodel.model')) {
    const facts = threeMfFacts(buf, entries);
    if (facts) return { text: facts, format: '3D model (3MF)', how: 'summary' };
  }
  if (has('Index/Document.iwa') || has('index.apxl') || entries.some((e) => e.name.startsWith('Index/') && e.name.endsWith('.iwa'))) {
    return { text: '', format: 'Apple iWork document', how: 'summary', note: 'Pages, Numbers and Keynote files cannot be read here. Exporting to PDF, Word or Excel from the app that made it gives a file that can.' };
  }

  // An ordinary archive: one file out of it when asked, otherwise the list of what it holds.
  const files = entries.filter((e) => !e.dir);
  if (opts.entry) {
    const want = opts.entry.trim().toLowerCase();
    const hit = files.find((e) => e.name.toLowerCase() === want) ?? files.find((e) => e.name.toLowerCase().endsWith(`/${want}`)) ?? files.find((e) => e.name.toLowerCase().includes(want));
    if (!hit) return { text: listing('Zip archive', files), format: 'Zip archive', how: 'summary', note: `Nothing inside is named like "${opts.entry}". These are the files it holds.`, entries: files.slice(0, 400).map((e) => e.name) };
    if (hit.encrypted) return { text: '', format: 'Zip archive', how: 'summary', note: `${hit.name} is locked with a password.` };
    const inner = zipRead(buf, hit);
    if (!inner) return { text: '', format: 'Zip archive', how: 'summary', note: `${hit.name} could not be unpacked (it is too large, or packed in a way this app does not read).` };
    const got = extract(hit.name, inner, { sheet: opts.sheet, formulas: opts.formulas }, depth + 1);
    return { ...got, how: got.how === 'text' ? 'document' : got.how, note: [`From ${hit.name} inside ${name}.`, got.note].filter(Boolean).join(' ') };
  }
  return {
    text: listing('Zip archive', files.map((e) => ({ name: e.name, size: e.size }))),
    format: 'Zip archive',
    how: 'summary',
    note: 'To read one of these, read this file again with entry set to its name.',
    entries: files.slice(0, 400).map((e) => e.name),
  };
}

function fromTar(name: string, buf: Buffer, opts: ExtractOptions, depth: number, label: string): Extracted | null {
  const files = tarEntries(buf);
  if (!files) return null;
  if (opts.entry) {
    const want = opts.entry.trim().toLowerCase();
    const hit = files.find((e) => e.name.toLowerCase() === want) ?? files.find((e) => e.name.toLowerCase().endsWith(`/${want}`)) ?? files.find((e) => e.name.toLowerCase().includes(want));
    if (hit && hit.at !== undefined) {
      const got = extract(hit.name, buf.subarray(hit.at, hit.at + hit.size), {}, depth + 1);
      return { ...got, how: got.how === 'text' ? 'document' : got.how, note: [`From ${hit.name} inside ${name}.`, got.note].filter(Boolean).join(' ') };
    }
  }
  return {
    text: listing(label, files),
    format: label,
    how: 'summary',
    note: opts.entry ? `Nothing inside is named like "${opts.entry}". These are the files it holds.` : 'To read one of these, read this file again with entry set to its name.',
    entries: files.slice(0, 400).map((e) => e.name),
  };
}

const KNOWN_BINARY: [(b: Buffer) => boolean, string, string][] = [
  [(b) => b.subarray(0, 16).toString('latin1').startsWith('SQLite format 3'), 'SQLite database', ''],
  [(b) => b.subarray(0, 6).toString('latin1') === '7z\xbc\xaf\x27\x1c', '7-Zip archive', 'This kind of archive cannot be opened here.'],
  [(b) => b.subarray(0, 4).toString('latin1') === 'Rar!', 'RAR archive', 'This kind of archive cannot be opened here.'],
  [(b) => b.subarray(0, 2).toString('latin1') === 'MZ', 'Windows program', ''],
  [(b) => b.readUInt32BE(0) === 0x7f454c46, 'Linux program', ''],
  [(b) => [0xfeedface, 0xfeedfacf, 0xcafebabe, 0xcffaedfe, 0xcefaedfe].includes(b.readUInt32BE(0)), 'Program or compiled code', ''],
  [(b) => b.subarray(0, 4).toString('latin1') === 'wOFF' || b.subarray(0, 4).toString('latin1') === 'wOF2' || b.readUInt32BE(0) === 0x00010000 || b.subarray(0, 4).toString('latin1') === 'OTTO', 'Font', ''],
  [(b) => b.subarray(0, 4).toString('latin1') === '8BPS', 'Photoshop image', 'It cannot be looked at here; exporting a PNG or JPEG gives a picture that can.'],
  [(b) => b.subarray(0, 8).toString('latin1') === 'bplist00', 'Apple property list (binary)', ''],
];

export function extract(name: string, buf: Buffer, opts: ExtractOptions = {}, depth = 0): Extracted {
  if (!buf.length) return { text: '', format: 'Empty file', how: 'text' };
  if (depth > 3) return { text: '', format: 'File', how: 'summary', note: 'Too many archives inside one another to open.' };
  const ext = extOf(name);

  if (buf.subarray(0, 1024).toString('latin1').includes('%PDF-')) {
    const pdf = pdfText(buf);
    const note = pdf.encrypted
      ? 'This PDF is locked with a password, so its words cannot be read.'
      : !pdf.text.trim()
        ? scanNote(buf, pdf.pages)
        : `${pdf.pages} page${pdf.pages === 1 ? '' : 's'}${pdf.fields ? `, ${pdf.fields} filled-in field${pdf.fields === 1 ? '' : 's'} listed at the end` : ''}. Words were taken from the PDF; layout, tables and signatures are not shown.`;
    return { text: pdf.text, format: 'PDF', how: pdf.text.trim() ? 'document' : 'summary', note };
  }

  if (isZip(buf)) {
    const entries = zipEntries(buf);
    if (entries) return fromZip(name, buf, entries, opts, depth);
  }

  if (isCompound(buf)) {
    const streams = compoundStreams(buf);
    if (streams) {
      if (streams.has('EncryptedPackage')) return { text: '', format: 'Office document', how: 'summary', note: 'This document is locked with a password, so it cannot be read.' };
      const r = (streams.has('WordDocument') && doc(streams)) || ((streams.has('Workbook') || streams.has('Book')) && xls(streams, opts)) || (streams.has('PowerPoint Document') && ppt(streams)) || null;
      if (r) return { ...r, how: r.text.trim() ? 'document' : 'summary' };
    }
    const runs = readableRuns(buf);
    return { text: runs, format: ext === 'msg' ? 'Outlook message' : 'Older Office or Windows file', how: 'strings', note: 'This format is not fully understood here. These are the readable fragments found in it, in the order they appear; some may be missing or out of place.' };
  }

  if (buf[0] === 0x1f && buf[1] === 0x8b) {
    const inner = gunzip(buf);
    if (!inner) return { text: '', format: 'Gzip file', how: 'summary', note: 'This could not be unpacked: it is damaged, or larger than can be opened here.' };
    const innerName = name.replace(/\.tgz$/i, '.tar').replace(/\.gz$/i, '') || 'file';
    const tar = fromTar(name, inner, opts, depth, 'Tar archive (gzip)');
    if (tar) return tar;
    const got = extract(innerName, inner, opts, depth + 1);
    return { ...got, how: got.how === 'text' ? 'document' : got.how, note: ['Unpacked from a gzip file.', got.note].filter(Boolean).join(' ') };
  }
  if (ext === 'tar' || buf.subarray(257, 262).toString('latin1') === 'ustar') {
    const tar = fromTar(name, buf, opts, depth, 'Tar archive');
    if (tar) return tar;
  }

  const image = imageFacts(buf);
  if (image) {
    const size = image.width && image.height ? `, ${image.width} × ${image.height} pixels` : '';
    // HEIC and TIFF are shown through a JPEG copy the computer makes; a Mac always can, Windows usually can.
    const seeable = ['PNG', 'JPEG', 'GIF', 'WebP', 'BMP', 'AVIF'].includes(image.type) || process.platform === 'darwin' || process.platform === 'win32';
    return {
      text: '',
      format: `${image.type} picture`,
      how: 'summary',
      note: `${image.type} picture${size}. ${seeable ? 'Use look to see it.' : 'This kind of picture cannot be looked at here; a PNG or JPEG copy can.'}`,
    };
  }

  const glb = glbFacts(buf);
  if (glb) return { text: glb, format: '3D model (GLB)', how: 'summary' };
  if (ext === 'stl') {
    const stl = stlBinary(buf);
    if (stl) return { text: stl, format: '3D model (STL)', how: 'summary' };
  }

  if (looksLikeText(buf)) {
    const got = fromText(name, buf);
    if ((ext === 'html' || ext === 'htm' || ext === 'xhtml') && opts.view === 'words') return { text: htmlToText(got.text), format: 'Web page', how: 'document', note: 'The page\'s visible words, without its code.' };
    return got;
  }

  const media = mediaFacts(buf);
  if (media) {
    return { text: '', format: media.type, how: 'summary', note: `${media.type}${media.duration ? `, ${media.duration} long` : ''}. What is said or shown in it cannot be read here.` };
  }

  for (const [test, format, extra] of KNOWN_BINARY) {
    if (test(buf)) {
      const runs = readableRuns(buf, 60_000);
      let note = `${format}. ${extra || 'It has no document text; these are the readable fragments found in it.'}`;
      if (format === 'SQLite database') {
        const tables = [...new Set([...buf.toString('latin1').matchAll(/CREATE TABLE\s+["`[]?([A-Za-z_][\w]*)/g)].map((m) => m[1]))];
        note = `SQLite database${tables.length ? ` with tables: ${tables.slice(0, 40).join(', ')}` : ''}. Its rows cannot be read here; an agent can query it at its path.`;
      }
      return { text: extra ? '' : runs, format, how: extra ? 'summary' : 'strings', note };
    }
  }

  const runs = readableRuns(buf);
  return {
    text: runs,
    format: ext ? `Unrecognised file (.${ext})` : 'Unrecognised file',
    how: runs.trim() ? 'strings' : 'summary',
    note: runs.trim()
      ? 'This is not a kind of file this app knows how to read. These are the readable fragments found in it; they may be incomplete or out of order.'
      : 'This is not a kind of file this app knows how to read, and it holds no readable text.',
  };
}

/** Text taken out of a document, made fit to show: tidy for documents, untouched for files that can be rewritten. */
export function extractTidy(name: string, buf: Buffer, opts: ExtractOptions = {}): Extracted {
  let got: Extracted;
  try {
    got = extract(name, buf, opts);
  } catch (e) {
    // A damaged file must never take the app down with it: fall back to whatever can be read plainly.
    const runs = looksLikeText(buf) ? decodeText(buf).text : readableRuns(buf);
    got = { text: runs, format: 'Damaged or unusual file', how: 'strings', note: `It could not be read as the kind of file it appears to be (${e instanceof Error ? e.message : 'unknown reason'}). These are the readable parts.` };
  }
  return got.how === 'text' ? got : { ...got, text: tidy(got.text) };
}


export interface Member { name: string; size: number; read: () => Buffer | null }

/**
 * The files inside an ordinary archive (a zip, a tar, a gzipped tar), each with a way to read it.
 * Null for anything else, including office documents, which are zips of a different kind.
 */
export function archiveMembers(buf: Buffer): Member[] | null {
  try {
    if (isZip(buf)) {
      const entries = zipEntries(buf);
      if (!entries) return null;
      const has = (n: string) => entries.some((e) => e.name === n);
      if (has('word/document.xml') || has('xl/workbook.xml') || has('ppt/presentation.xml') || has('content.xml') || has('META-INF/container.xml') || has('3D/3dmodel.model')) return null;
      return entries.filter((e) => !e.dir && !e.encrypted).map((e) => ({ name: e.name, size: e.size, read: () => zipRead(buf, e, 8 * 1024 * 1024) }));
    }
    let tar = buf;
    if (buf[0] === 0x1f && buf[1] === 0x8b) {
      const inner = gunzip(buf);
      if (!inner) return null;
      tar = inner;
    }
    const files = tarEntries(tar);
    return files ? files.map((f) => ({ name: f.name, size: f.size, read: () => (f.at === undefined ? null : tar.subarray(f.at, f.at + f.size)) })) : null;
  } catch {
    return null;
  }
}
