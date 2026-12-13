import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { archiveMembers, extractTidy, type Extracted, type ExtractOptions } from './ingest';
import { findIn, windowOf, type Hit } from './ingest/reading';
import { looksLikeText } from './ingest/text';
import { pdfPicture, pdfPictures } from './ingest/pdf';
import { imageFacts, mediaFacts } from './ingest/media';
import { jpegCopy, needsCopy } from './ingest/viewable';

/**
 * Files Jarvis keeps.
 *
 * Anything dropped on Jarvis is stored here, on this computer, whether or not
 * it is also shown on the dashboard. Each file sits in the store under its id
 * with its own extension, and one index file describes them all.
 */

export type MemoryFileKind = 'image' | 'text' | 'pdf' | 'document' | 'audio' | 'video' | 'model' | 'archive' | 'other';

export interface MemoryFile {
  id: string;
  name: string;
  mime: string;
  size: number;
  kind: MemoryFileKind;
  /** What it is, in a line. Written by the user or by Jarvis; read back to him with the list. */
  note: string;
  addedAt: string;
  updatedAt: string;
  /** Shown as a card on the home screen as well as kept. */
  onDashboard: boolean;
  /** Where its card sits on the home screen. */
  pos?: { x: number; y: number };
  /** File name inside the store. */
  stored: string;
}

export const MAX_FILE_BYTES = 200 * 1024 * 1024;
export const MAX_FILES = 2000;
/** How much of a text file is handed to the model at once. */
export const MAX_READ_CHARS = 60_000;

const TEXT_EXT = new Set([
  'txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonl', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'env', 'log', 'xml', 'html', 'htm', 'css', 'scss',
  'js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'swift', 'c', 'h', 'cpp', 'hpp', 'cc', 'cs', 'php', 'sh', 'bash', 'zsh', 'ps1', 'bat',
  'sql', 'lua', 'r', 'ino', 'gcode', 'nc', 'tap', 'scad', 'svg', 'tex', 'rtf', 'srt', 'vtt', 'ics', 'vcf',
]);
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'heic', 'heif', 'avif', 'tif', 'tiff', 'ico']);
const AUDIO_EXT = new Set(['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'aiff', 'aif', 'wma']);
const VIDEO_EXT = new Set(['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v', 'wmv']);
const EXT_KIND: Record<string, MemoryFileKind> = {
  pdf: 'pdf',
  doc: 'document', docx: 'document', odt: 'document', pages: 'document', xls: 'document', xlsx: 'document', numbers: 'document', ppt: 'document', pptx: 'document', key: 'document',
  stl: 'model', obj: 'model', glb: 'model', gltf: 'model', step: 'model', stp: 'model', '3mf': 'model', f3d: 'model', fbx: 'model', ply: 'model',
  zip: 'archive', tar: 'archive', gz: 'archive', tgz: 'archive', '7z': 'archive', rar: 'archive',
};

function root(): string {
  return path.join(process.env.JARVIS_DATA_DIR || process.cwd(), 'memory-files');
}
const indexPath = () => path.join(root(), 'index.json');

export function extOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12) : '';
}

export function kindOf(name: string, mime: string): MemoryFileKind {
  const ext = extOf(name);
  // Vector pictures are text: they open in the editor and are never drawn from the store.
  if (ext === 'svg') return 'text';
  // A file dragged from some places arrives with no type at all, so the name counts as much as the type.
  if (mime.startsWith('image/') || IMAGE_EXT.has(ext)) return 'image';
  if (mime.startsWith('audio/') || AUDIO_EXT.has(ext)) return 'audio';
  if (mime.startsWith('video/') || VIDEO_EXT.has(ext)) return 'video';
  if (EXT_KIND[ext]) return EXT_KIND[ext];
  if (mime === 'application/pdf') return 'pdf';
  if (TEXT_EXT.has(ext) || mime.startsWith('text/') || mime === 'application/json') return 'text';
  return 'other';
}

const EXT_MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif', heic: 'image/heic', ico: 'image/x-icon',
  pdf: 'application/pdf', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', ogg: 'audio/ogg', opus: 'audio/ogg',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska',
};

/** The type to serve a file as. A file that arrived without one gets it from its name or its first bytes. */
function mimeFor(name: string, mime: string, data: Buffer): string {
  if (mime && mime !== 'application/octet-stream') return mime;
  const byName = EXT_MIME[extOf(name)];
  if (byName) return byName;
  const image = data.length ? imageFacts(data) : null;
  if (image) return EXT_MIME[image.type.toLowerCase()] ?? 'application/octet-stream';
  if (data.subarray(0, 1024).toString('latin1').includes('%PDF-')) return 'application/pdf';
  return mime || 'application/octet-stream';
}

/** The kind from the name, corrected by a look at the bytes: text with an unknown ending is still text. */
function kindFor(name: string, mime: string, data: Buffer): MemoryFileKind {
  const kind = kindOf(name, mime);
  if (kind === 'other' && data.length) {
    // No help from the name or the type: go by what the file starts with.
    if (imageFacts(data)) return 'image';
    if (data.subarray(0, 1024).toString('latin1').includes('%PDF-')) return 'pdf';
    const media = mediaFacts(data);
    if (media) return /video/i.test(media.type) ? 'video' : 'audio';
    if (looksLikeText(data)) return 'text';
  }
  // A file named like text that is not text (a renamed program, a broken export) is not offered for editing.
  if (kind === 'text' && data.length && !looksLikeText(data) && extOf(name) !== 'svg') return 'other';
  return kind;
}

/** A file name with nothing in it that could leave the store or confuse a shell. */
export function cleanName(raw: string): string {
  const base = raw.replace(/\\/g, '/').split('/').pop() ?? '';
  const name = base.replace(/[\u0000-\u001f<>:"|?*]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 120);
  return name || 'Untitled';
}

function readIndex(): MemoryFile[] {
  try {
    const raw = JSON.parse(fs.readFileSync(indexPath(), 'utf-8')) as unknown;
    return Array.isArray(raw) ? (raw as MemoryFile[]).filter((f) => f && typeof f.id === 'string' && typeof f.stored === 'string') : [];
  } catch {
    // An index that cannot be read is set aside, never written over: the files it listed are still on disk.
    try {
      if (fs.existsSync(indexPath())) fs.renameSync(indexPath(), path.join(root(), `index.unreadable-${Date.now()}.json`));
    } catch { /* left where it is */ }
    return [];
  }
}

function writeIndex(files: MemoryFile[]): void {
  fs.mkdirSync(root(), { recursive: true });
  // Written beside the index and swapped in, so a crash mid-write cannot leave half an index.
  const tmp = `${indexPath()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(files, null, 2), 'utf-8');
  fs.renameSync(tmp, indexPath());
}

export function listFiles(): MemoryFile[] {
  return readIndex().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function getFile(id: string): MemoryFile | null {
  return readIndex().find((f) => f.id === id) ?? null;
}

export function pathOf(file: MemoryFile): string {
  // The stored name is made here, from an id and a short extension; anything else is refused.
  if (!/^[a-f0-9-]{36}(\.[a-z0-9]{1,12})?$/.test(file.stored)) throw new Error('bad stored name');
  return path.join(root(), file.stored);
}

/** The file a name or id points at: an exact id, an exact name, then the closest name. */
export function findFile(ref: string): MemoryFile | null {
  const want = ref.trim().toLowerCase();
  if (!want) return null;
  const files = listFiles();
  return (
    files.find((f) => f.id === want) ??
    files.find((f) => f.name.toLowerCase() === want) ??
    files.find((f) => f.name.toLowerCase().replace(/\.[a-z0-9]+$/, '') === want.replace(/\.[a-z0-9]+$/, '')) ??
    files.find((f) => f.name.toLowerCase().includes(want)) ??
    files.find((f) => want.split(/\s+/).filter((w) => w.length > 2).every((w) => `${f.name} ${f.note}`.toLowerCase().includes(w))) ??
    null
  );
}

function freeName(name: string, files: MemoryFile[], except?: string): string {
  const taken = new Set(files.filter((f) => f.id !== except).map((f) => f.name.toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let n = 2; n < 1000; n += 1) {
    const next = `${stem} ${n}${ext}`;
    if (!taken.has(next.toLowerCase())) return next;
  }
  return `${stem} ${Date.now()}${ext}`;
}

export function addFile(input: { name: string; mime: string; data: Buffer; onDashboard?: boolean; pos?: { x: number; y: number }; note?: string }): MemoryFile {
  if (input.data.length > MAX_FILE_BYTES) throw new Error(`That file is larger than ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MB.`);
  const files = readIndex();
  if (files.length >= MAX_FILES) throw new Error(`Memory holds ${MAX_FILES} files already. Remove some first.`);
  const id = crypto.randomUUID();
  const name = freeName(cleanName(input.name), files);
  const ext = extOf(name);
  const now = new Date().toISOString();
  const file: MemoryFile = {
    id,
    name,
    mime: mimeFor(name, input.mime, input.data),
    size: input.data.length,
    kind: kindFor(name, input.mime || '', input.data),
    note: (input.note ?? '').slice(0, 500),
    addedAt: now,
    updatedAt: now,
    onDashboard: input.onDashboard === true,
    ...(input.pos ? { pos: input.pos } : {}),
    stored: ext ? `${id}.${ext}` : id,
  };
  fs.mkdirSync(root(), { recursive: true });
  fs.writeFileSync(pathOf(file), input.data);
  writeIndex([...files, file]);
  return file;
}

export function updateFile(id: string, patch: { name?: string; note?: string; onDashboard?: boolean; pos?: { x: number; y: number } | null }): MemoryFile | null {
  const files = readIndex();
  const at = files.findIndex((f) => f.id === id);
  if (at < 0) return null;
  const file = { ...files[at] };
  if (typeof patch.name === 'string' && patch.name.trim()) {
    let name = cleanName(patch.name);
    // A rename keeps the kind of file it is: the extension stays unless a new one is given.
    if (!extOf(name) && extOf(file.name)) name = `${name}.${extOf(file.name)}`;
    file.name = freeName(name, files, id);
    file.kind = kindOf(file.name, file.mime);
  }
  if (typeof patch.note === 'string') file.note = patch.note.slice(0, 500);
  if (typeof patch.onDashboard === 'boolean') file.onDashboard = patch.onDashboard;
  if (patch.pos === null) delete file.pos;
  else if (patch.pos && Number.isFinite(patch.pos.x) && Number.isFinite(patch.pos.y)) file.pos = { x: Math.round(patch.pos.x), y: Math.round(patch.pos.y) };
  files[at] = file;
  writeIndex(files);
  return file;
}

/** A file larger than this is described, not read: reading it would hold too much in memory at once. */
const MAX_EXTRACT_BYTES = 160 * 1024 * 1024;

// What was last taken out of each file, so reading on through a long one does not open it again each time.
const extracted = new Map<string, { value: Extracted; chars: number }>();
const KEEP_CHARS = 48 * 1024 * 1024;

function extractOf(file: MemoryFile, opts: ExtractOptions = {}): Extracted {
  const key = [file.id, file.size, file.updatedAt, opts.sheet ?? '', opts.entry ?? '', opts.formulas ? 'f' : '', opts.view ?? ''].join('|');
  const hit = extracted.get(key);
  if (hit) {
    // Moved to the end: the least recently read is the first to go.
    extracted.delete(key);
    extracted.set(key, hit);
    return hit.value;
  }
  let value: Extracted;
  if (file.size > MAX_EXTRACT_BYTES) {
    value = { text: '', format: 'Large file', how: 'summary', note: `This file is ${Math.round(file.size / 1024 / 1024)} MB, too large to read here. An agent can work on it at its path.` };
  } else {
    value = extractTidy(file.name, fs.readFileSync(pathOf(file)), opts);
  }
  extracted.set(key, { value, chars: value.text.length });
  let total = 0;
  for (const v of extracted.values()) total += v.chars;
  for (const k of extracted.keys()) {
    if (total <= KEEP_CHARS && extracted.size <= 16) break;
    if (k === key) continue;
    total -= extracted.get(k)!.chars;
    extracted.delete(k);
  }
  return value;
}

export interface ReadOptions extends ExtractOptions {
  /** First line wanted, counting from 1. */
  from?: number;
  /** How many lines at most. */
  lines?: number;
  maxChars?: number;
}

export interface Contents {
  text: string;
  /** The lines shown, out of how many. */
  from: number;
  to: number;
  totalLines: number;
  chars: number;
  /** There is more after the last line shown. */
  truncated: boolean;
  /** What the file was read as: "Excel workbook", "Text (.py)". */
  format: string;
  how: Extracted['how'];
  /** True when this is the file itself and can be rewritten as text. */
  editable: boolean;
  note?: string;
  sheets?: string[];
  entries?: string[];
  encoding?: string;
}

/** What can be read out of a file, whatever kind it is, a stretch of lines at a time. */
export function readContents(file: MemoryFile, opts: ReadOptions = {}): Contents {
  const got = extractOf(file, opts);
  const win = windowOf(got.text, { from: opts.from, lines: opts.lines, maxChars: opts.maxChars ?? MAX_READ_CHARS });
  return {
    text: win.text,
    from: win.from,
    to: win.to,
    totalLines: win.totalLines,
    chars: win.totalChars,
    truncated: win.more,
    format: got.format,
    how: got.how,
    editable: got.how === 'text',
    ...(got.note ? { note: got.note } : {}),
    ...(got.sheets ? { sheets: got.sheets } : {}),
    ...(got.entries ? { entries: got.entries } : {}),
    ...(got.encoding ? { encoding: got.encoding } : {}),
  };
}

/**
 * A picture as something the app can draw. Most are served as they are; a HEIC or a TIFF is
 * served as a JPEG copy the computer makes once. Null when the picture cannot be converted here.
 */
export async function viewable(file: MemoryFile): Promise<{ path: string; mime: string } | null> {
  const src = pathOf(file);
  const head = Buffer.alloc(16);
  try {
    const fd = fs.openSync(src, 'r');
    try { fs.readSync(fd, head, 0, 16, 0); } finally { fs.closeSync(fd); }
  } catch {
    return null;
  }
  if (!needsCopy(file.name, file.mime, head)) return { path: src, mime: file.mime };
  const copy = await jpegCopy(src, path.join(root(), 'views', `${file.id}.jpg`));
  return copy ? { path: copy, mime: 'image/jpeg' } : null;
}

/** One of a scanned PDF's page pictures, as something a browser can show. `page` counts from 1. */
export function pagePicture(file: MemoryFile, page: number): { mime: string; data: Buffer; pages: number } | null {
  if (file.size > MAX_EXTRACT_BYTES) return null;
  const buf = fs.readFileSync(pathOf(file));
  if (!buf.subarray(0, 1024).toString('latin1').includes('%PDF-')) return null;
  const pages = pdfPictures(buf).length;
  const pic = page >= 1 && page <= pages ? pdfPicture(buf, page - 1) : null;
  return pic && (pic.mime === 'image/jpeg' || pic.mime === 'image/png') ? { ...pic, pages } : null;
}

/** Whether the file is text that can be rewritten in place. */
export function isEditable(file: MemoryFile): boolean {
  try { return extractOf(file).how === 'text'; } catch { return false; }
}

/** The whole of an editable file's text, for changing it. Null when it is not text or is too long to rewrite here. */
export function fullText(file: MemoryFile, max = 4_000_000): string | null {
  const got = extractOf(file);
  return got.how === 'text' && got.text.length <= max ? got.text : null;
}

/** Lines that mention `query` in the readable files inside an archive, each marked with the file it is in. */
function searchArchive(file: MemoryFile, query: string, max: number, deadline: number): { hits: Hit[]; total: number } {
  const out: Hit[] = [];
  let total = 0;
  if (file.size > MAX_EXTRACT_BYTES) return { hits: out, total };
  const members = archiveMembers(fs.readFileSync(pathOf(file)));
  if (!members) return { hits: out, total };
  let opened = 0;
  for (const member of members) {
    if (opened >= 1500 || Date.now() > deadline) break;
    if (member.size > 4 * 1024 * 1024 || member.size === 0) continue;
    const data = member.read();
    if (!data) continue;
    opened += 1;
    let text: string;
    try {
      const got = extractTidy(member.name, data);
      if (got.how === 'summary' || got.how === 'strings') continue;
      text = got.text;
    } catch { continue; }
    const found = findIn(text, query, 4);
    total += found.total;
    for (const h of found.hits) if (out.length < max) out.push({ line: h.line, text: `[${member.name}] ${h.text}` });
  }
  return { hits: out, total };
}

export interface FileHits { file: MemoryFile; inName: boolean; total: number; hits: Hit[]; format: string }

/**
 * Which files mention something, and where. Looks in names and notes and in
 * everything that can be read out of each file, so a document is found by what
 * it says even when its name says nothing.
 */
export function searchFiles(query: string, only?: string, perFile = 8): { results: FileHits[]; skipped: string[] } {
  const q = query.trim().toLowerCase();
  const results: FileHits[] = [];
  const skipped: string[] = [];
  if (!q) return { results, skipped };
  const started = Date.now();
  for (const file of listFiles()) {
    if (only && file.id !== only) continue;
    const inName = `${file.name} ${file.note}`.toLowerCase().includes(q);
    // One slow or enormous file must not hold up the answer for all the others.
    if (!only && (file.size > 40 * 1024 * 1024 || Date.now() - started > 12_000)) {
      if (inName) results.push({ file, inName, total: 0, hits: [], format: '' });
      else skipped.push(file.name);
      continue;
    }
    let got: Extracted;
    try { got = extractOf(file); } catch { skipped.push(file.name); continue; }
    const found = got.text && !got.entries ? findIn(got.text, query, only ? 40 : perFile) : { hits: [] as Hit[], total: 0 };
    // An archive (a zipped project, a folder that was dropped) is searched file by file.
    if (got.entries) {
      const inside = searchArchive(file, query, only ? 40 : perFile, started + (only ? 20_000 : 12_000));
      found.hits.push(...inside.hits);
      found.total += inside.total;
    }
    if (inName || found.total) results.push({ file, inName, total: found.total, hits: found.hits, format: got.format });
  }
  // A file that says it itself comes before an archive that merely holds a copy.
  const packed = (r: FileHits) => Number(r.format.includes('archive'));
  results.sort((a, b) => Number(b.inName) - Number(a.inName) || packed(a) - packed(b) || b.total - a.total);
  return { results, skipped };
}

/** Replace what a text file holds. */
export function writeText(id: string, text: string): MemoryFile | null {
  const files = readIndex();
  const at = files.findIndex((f) => f.id === id);
  if (at < 0) return null;
  const data = Buffer.from(text, 'utf-8');
  if (data.length > MAX_FILE_BYTES) throw new Error('That is too large to keep.');
  const file = { ...files[at], size: data.length, updatedAt: new Date().toISOString() };
  fs.writeFileSync(pathOf(file), data);
  files[at] = file;
  writeIndex(files);
  return file;
}

export function removeFiles(ids: string[]): number {
  const drop = new Set(ids);
  const files = readIndex();
  const gone = files.filter((f) => drop.has(f.id));
  if (!gone.length) return 0;
  // The index goes first: a file left behind on disk is harmless, a listed file that is missing is not.
  writeIndex(files.filter((f) => !drop.has(f.id)));
  for (const f of gone) {
    try { fs.unlinkSync(path.join(root(), 'views', `${f.id}.jpg`)); } catch { /* there was no copy */ }
    try { fs.unlinkSync(pathOf(f)); } catch { /* already gone */ }
  }
  return gone.length;
}

export function totalBytes(files: MemoryFile[]): number {
  return files.reduce((n, f) => n + f.size, 0);
}
