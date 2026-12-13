import zlib from 'zlib';
import { zipFile, type ZipEntry } from './zip';
import { attr } from './xml';

/**
 * Facts about files that hold no words: pictures, sound, video, 3D models and
 * archives. Jarvis cannot read these as text, but he can say what they are,
 * how big, how long, and what is inside.
 */

// ── Pictures ────────────────────────────────────────────────────────────────

export function imageFacts(buf: Buffer): { type: string; width: number; height: number } | null {
  if (buf.length < 24) return null;
  if (buf.readUInt32BE(0) === 0x89504e47) return { type: 'PNG', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (buf.subarray(0, 3).toString('latin1') === 'GIF') return { type: 'GIF', width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  if (buf.subarray(0, 2).toString('latin1') === 'BM') return { type: 'BMP', width: buf.readInt32LE(18), height: Math.abs(buf.readInt32LE(22)) };
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') {
    const kind = buf.subarray(12, 16).toString('latin1');
    if (kind === 'VP8X' && buf.length >= 30) return { type: 'WebP', width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
    if (kind === 'VP8 ' && buf.length >= 30) return { type: 'WebP', width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    if (kind === 'VP8L' && buf.length >= 25) {
      const b = buf.readUInt32LE(21);
      return { type: 'WebP', width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
    }
    return { type: 'WebP', width: 0, height: 0 };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    // The size is in the first "start of frame" block.
    let at = 2;
    while (at + 9 < buf.length) {
      if (buf[at] !== 0xff) { at += 1; continue; }
      const marker = buf[at + 1];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { type: 'JPEG', width: buf.readUInt16BE(at + 7), height: buf.readUInt16BE(at + 5) };
      }
      if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01 || marker === 0xff) { at += 2; continue; }
      at += 2 + buf.readUInt16BE(at + 2);
    }
    return { type: 'JPEG', width: 0, height: 0 };
  }
  const brand = buf.subarray(4, 12).toString('latin1');
  if (/^ftyp(heic|heix|hevc|mif1|msf1|avif)/.test(brand)) return { type: brand.includes('avif') ? 'AVIF' : 'HEIC', width: 0, height: 0 };
  if ((buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 42) || (buf[0] === 0x4d && buf[1] === 0x4d && buf[3] === 42)) return { type: 'TIFF', width: 0, height: 0 };
  return null;
}

// ── Sound and video ─────────────────────────────────────────────────────────

const clock = (secs: number) => {
  const s = Math.round(secs);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${m}:${String(s % 60).padStart(2, '0')}`;
};

/** How long a recording runs, where the file says so in a place that is cheap to find. */
export function mediaFacts(buf: Buffer): { type: string; duration?: string } | null {
  const head = buf.subarray(0, 12).toString('latin1');
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WAVE') {
    let rate = 0;
    let at = 12;
    while (at + 8 <= buf.length) {
      const id = buf.subarray(at, at + 4).toString('latin1');
      const size = buf.readUInt32LE(at + 4);
      if (id === 'fmt ' && at + 20 <= buf.length) rate = buf.readUInt32LE(at + 16);
      if (id === 'data') return { type: 'WAV audio', ...(rate ? { duration: clock(size / rate) } : {}) };
      at += 8 + size + (size & 1);
    }
    return { type: 'WAV audio' };
  }
  if (head.slice(4, 8) === 'ftyp') {
    // The movie header gives a length in ticks and how many ticks make a second.
    const brand = head.slice(8, 12);
    const type = /^M4A|^M4B/.test(brand) ? 'M4A audio' : /^qt/.test(brand) ? 'QuickTime video' : 'MP4 video';
    for (const part of [buf.subarray(0, Math.min(buf.length, 4_000_000)), buf.subarray(Math.max(0, buf.length - 4_000_000))]) {
      const at = part.indexOf('mvhd', 0, 'latin1');
      if (at < 0 || at + 32 > part.length) continue;
      const v1 = part[at + 4] === 1;
      const scale = part.readUInt32BE(at + (v1 ? 24 : 16));
      const ticks = v1 ? Number(part.readBigUInt64BE(at + 28)) : part.readUInt32BE(at + 20);
      if (scale > 0 && ticks > 0) return { type, duration: clock(ticks / scale) };
    }
    return { type };
  }
  if (head.startsWith('ID3') || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)) return { type: 'MP3 audio' };
  if (head.startsWith('OggS')) return { type: 'Ogg audio' };
  if (head.startsWith('fLaC')) return { type: 'FLAC audio' };
  if (buf.readUInt32BE(0) === 0x1a45dfa3) return { type: 'WebM or Matroska video' };
  return null;
}

// ── 3D models ───────────────────────────────────────────────────────────────

class Bounds {
  min = [Infinity, Infinity, Infinity];
  max = [-Infinity, -Infinity, -Infinity];
  add(x: number, y: number, z: number) {
    if (x < this.min[0]) this.min[0] = x;
    if (y < this.min[1]) this.min[1] = y;
    if (z < this.min[2]) this.min[2] = z;
    if (x > this.max[0]) this.max[0] = x;
    if (y > this.max[1]) this.max[1] = y;
    if (z > this.max[2]) this.max[2] = z;
  }
  size(): string | null {
    if (!Number.isFinite(this.min[0])) return null;
    const r = (v: number) => String(parseFloat(v.toPrecision(5)));
    return `${r(this.max[0] - this.min[0])} × ${r(this.max[1] - this.min[1])} × ${r(this.max[2] - this.min[2])}`;
  }
}

/** A binary STL is exactly a header, a count, and fifty bytes for each triangle. */
export function stlBinary(buf: Buffer): string | null {
  if (buf.length < 84) return null;
  const count = buf.readUInt32LE(80);
  if (84 + count * 50 !== buf.length) return null;
  const b = new Bounds();
  for (let t = 0; t < count; t += 1) {
    const at = 84 + t * 50 + 12;
    for (let v = 0; v < 3; v += 1) b.add(buf.readFloatLE(at + v * 12), buf.readFloatLE(at + v * 12 + 4), buf.readFloatLE(at + v * 12 + 8));
  }
  const size = b.size();
  return `STL model: ${count.toLocaleString('en-US')} triangles${size ? `, bounding box ${size} (in the file's own units, usually millimetres)` : ''}.`;
}

export function stlAscii(text: string): string | null {
  if (!/^\s*solid\b/.test(text) || !/facet\s+normal/.test(text)) return null;
  const b = new Bounds();
  let count = 0;
  for (const m of text.matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)) {
    b.add(Number(m[1]), Number(m[2]), Number(m[3]));
    count += 1;
  }
  const size = b.size();
  return `STL model (text form): ${Math.floor(count / 3).toLocaleString('en-US')} triangles${size ? `, bounding box ${size}` : ''}.`;
}

export function objFacts(text: string): string {
  const b = new Bounds();
  let v = 0;
  let f = 0;
  const names = new Set<string>();
  const mats = new Set<string>();
  for (const line of text.split('\n')) {
    if (line.startsWith('v ')) {
      const p = line.split(/\s+/);
      b.add(Number(p[1]), Number(p[2]), Number(p[3]));
      v += 1;
    } else if (line.startsWith('f ')) f += 1;
    else if (line.startsWith('o ') || line.startsWith('g ')) names.add(line.slice(2).trim());
    else if (line.startsWith('usemtl ')) mats.add(line.slice(7).trim());
  }
  const size = b.size();
  return `OBJ model: ${v.toLocaleString('en-US')} vertices, ${f.toLocaleString('en-US')} faces${size ? `, bounding box ${size}` : ''}${names.size ? `; parts: ${[...names].slice(0, 12).join(', ')}` : ''}${mats.size ? `; materials: ${[...mats].slice(0, 12).join(', ')}` : ''}.`;
}

export function gltfFacts(json: string, binary: boolean): string | null {
  let g: Record<string, unknown>;
  try { g = JSON.parse(json); } catch { return null; }
  const list = (k: string) => (Array.isArray(g[k]) ? (g[k] as Record<string, unknown>[]) : []);
  const names = (k: string) => list(k).map((x) => x.name).filter((x): x is string => typeof x === 'string' && !!x);
  const accessors = list('accessors');
  let vertices = 0;
  for (const mesh of list('meshes')) {
    for (const prim of (mesh.primitives as { attributes?: { POSITION?: number } }[] | undefined) ?? []) {
      const acc = accessors[prim.attributes?.POSITION ?? -1];
      if (acc && typeof acc.count === 'number') vertices += acc.count;
    }
  }
  const parts = [
    `${list('meshes').length} mesh${list('meshes').length === 1 ? '' : 'es'}`,
    vertices ? `${vertices.toLocaleString('en-US')} vertices` : '',
    list('materials').length ? `${list('materials').length} materials` : '',
    list('animations').length ? `${list('animations').length} animations` : '',
    list('images').length ? `${list('images').length} textures` : '',
  ].filter(Boolean);
  const named = [...new Set([...names('nodes'), ...names('meshes')])].slice(0, 20);
  return `${binary ? 'GLB' : 'glTF'} model: ${parts.join(', ')}${named.length ? `; parts: ${named.join(', ')}` : ''}.`;
}

export function glbFacts(buf: Buffer): string | null {
  if (buf.length < 20 || buf.subarray(0, 4).toString('latin1') !== 'glTF') return null;
  const len = buf.readUInt32LE(12);
  if (buf.subarray(16, 20).toString('latin1') !== 'JSON' || 20 + len > buf.length) return 'GLB model.';
  return gltfFacts(buf.subarray(20, 20 + len).toString('utf-8'), true) ?? 'GLB model.';
}

export function threeMfFacts(buf: Buffer, entries: ZipEntry[]): string | null {
  const model = zipFile(buf, entries, '3D/3dmodel.model')?.toString('utf-8');
  if (!model) return null;
  const unit = attr(/<model\b[^>]*>/.exec(model)?.[0] ?? '', 'unit') ?? 'millimeter';
  const objects = [...model.matchAll(/<object\b[^>]*>/g)];
  const names = objects.map((o) => attr(o[0], 'name')).filter((x): x is string => !!x);
  const count = (re: RegExp) => (model.match(re) ?? []).length;
  return `3MF model: ${objects.length} object${objects.length === 1 ? '' : 's'}, ${count(/<vertex\b/g).toLocaleString('en-US')} vertices, ${count(/<triangle\b/g).toLocaleString('en-US')} triangles, units ${unit}${names.length ? `; parts: ${names.slice(0, 12).join(', ')}` : ''}.`;
}

/** What a slicer wrote at the top and bottom of a print file. */
export function gcodeFacts(text: string): string | null {
  const lines = text.split('\n');
  const comments = [...lines.slice(0, 400), ...lines.slice(-400)].filter((l) => l.startsWith(';')).join('\n');
  const pick = (re: RegExp) => re.exec(comments)?.[1]?.trim();
  const facts = [
    pick(/generated by\s+(.+)/i) && `sliced by ${pick(/generated by\s+(.+)/i)}`,
    pick(/estimated printing time[^=:]*[=:]\s*(.+)/i) && `estimated time ${pick(/estimated printing time[^=:]*[=:]\s*(.+)/i)}`,
    pick(/;\s*TIME:\s*(\d+)/) && `estimated time ${clock(Number(pick(/;\s*TIME:\s*(\d+)/)))}`,
    pick(/filament used \[g\]\s*=\s*(.+)/i) && `filament ${pick(/filament used \[g\]\s*=\s*(.+)/i)} g`,
    pick(/filament_type\s*=\s*(.+)/i) && `material ${pick(/filament_type\s*=\s*(.+)/i)}`,
    pick(/layer_height\s*=\s*(.+)/i) && `layer height ${pick(/layer_height\s*=\s*(.+)/i)}`,
    pick(/;\s*LAYER_COUNT:\s*(\d+)/) && `${pick(/;\s*LAYER_COUNT:\s*(\d+)/)} layers`,
  ].filter(Boolean);
  return `G-code: ${lines.length.toLocaleString('en-US')} lines${facts.length ? `; ${facts.join(', ')}` : ''}.`;
}

// ── Archives ────────────────────────────────────────────────────────────────

export interface Listed { name: string; size: number; at?: number }

/** What a tar archive holds. `at` is where each file's bytes start. */
export function tarEntries(buf: Buffer): Listed[] | null {
  if (buf.length < 512) return null;
  const magic = buf.subarray(257, 262).toString('latin1');
  if (magic !== 'ustar') {
    // Older tars have no magic word; trust the checksum of the first header instead.
    let sum = 0;
    for (let i = 0; i < 512; i += 1) sum += i >= 148 && i < 156 ? 32 : buf[i];
    if (sum !== parseInt(buf.subarray(148, 156).toString('latin1').replace(/[^0-7]/g, ''), 8)) return null;
  }
  const out: Listed[] = [];
  let at = 0;
  let longName: string | null = null;
  const str = (from: number, len: number) => buf.subarray(from, from + len).toString('utf-8').replace(/\0.*$/, '');
  while (at + 512 <= buf.length && out.length < 100_000) {
    if (buf[at] === 0) break;
    const size = parseInt(str(at + 124, 12).trim() || '0', 8) || 0;
    const type = String.fromCharCode(buf[at + 156] || 48);
    const prefix = str(at + 345, 155);
    let name = (prefix ? `${prefix}/` : '') + str(at, 100);
    const data = at + 512;
    if (type === 'L') longName = buf.subarray(data, data + size).toString('utf-8').replace(/\0.*$/, '');
    else if (type === 'x') {
      const path = /\d+ path=([^\n]+)\n/.exec(buf.subarray(data, data + size).toString('utf-8'))?.[1];
      if (path) longName = path;
    } else if (type !== 'g') {
      if (longName) { name = longName; longName = null; }
      if (type === '0' || type === '\0' || type === '7') out.push({ name, size, at: data });
    }
    at = data + Math.ceil(size / 512) * 512;
  }
  return out;
}

export function gunzip(buf: Buffer, limit = 96 * 1024 * 1024): Buffer | null {
  try { return zlib.gunzipSync(buf, { maxOutputLength: limit }); } catch { return null; }
}

const human = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB` : `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`);

/** An archive's contents as a list a person can read and pick from. */
export function listing(kind: string, files: Listed[]): string {
  const total = files.reduce((n, f) => n + f.size, 0);
  const shown = files.slice(0, 400);
  const lines = shown.map((f) => `${f.name}\t${human(f.size)}`);
  return `${kind}: ${files.length.toLocaleString('en-US')} file${files.length === 1 ? '' : 's'}, ${human(total)} unpacked.\n${lines.join('\n')}${files.length > shown.length ? `\n… and ${files.length - shown.length} more` : ''}`;
}
