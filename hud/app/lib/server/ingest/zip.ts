import zlib from 'zlib';

/**
 * Reading zip archives with nothing but zlib.
 *
 * Word, Excel and PowerPoint files, OpenDocument files, EPUBs and 3MF models
 * are all zips, and so are the archives people keep. This lists what is inside
 * one and reads a single file out of it, with a cap on how much a file may
 * expand to, so a small archive cannot fill the computer's memory.
 */

export interface ZipEntry {
  name: string;
  /** Size once unpacked. */
  size: number;
  packed: number;
  method: number;
  /** Where its local header starts. */
  at: number;
  dir: boolean;
  encrypted: boolean;
}

const EOCD = 0x06054b50;
const EOCD64_LOCATOR = 0x07064b50;
const CENTRAL = 0x02014b50;

const big = (buf: Buffer, at: number) => Number(buf.readBigUInt64LE(at));

export function isZip(buf: Buffer): boolean {
  return buf.length > 22 && buf.readUInt32LE(0) === 0x04034b50;
}

/** A name written without the UTF-8 flag: UTF-8 anyway if it is valid (most tools do that), otherwise the old DOS letters as nearly as can be had. */
function legacyName(raw: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(raw);
  } catch {
    try { return new TextDecoder('ibm437').decode(raw); } catch { return raw.toString('latin1'); }
  }
}

/** Everything the archive lists, or null when it is not a readable zip. */
export function zipEntries(buf: Buffer): ZipEntry[] | null {
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65_536); i -= 1) {
    if (buf.readUInt32LE(i) === EOCD) { end = i; break; }
  }
  if (end < 0) return null;
  let count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  // Archives past four gigabytes, or with more than 65,535 files, keep the real numbers in a second record.
  if ((count === 0xffff || at === 0xffffffff) && end >= 20 && buf.readUInt32LE(end - 20) === EOCD64_LOCATOR) {
    const rec = big(buf, end - 20 + 8);
    if (rec + 56 <= buf.length) {
      count = big(buf, rec + 32);
      at = big(buf, rec + 48);
    }
  }
  const out: ZipEntry[] = [];
  for (let n = 0; n < count && at + 46 <= buf.length; n += 1) {
    if (buf.readUInt32LE(at) !== CENTRAL) break;
    const flags = buf.readUInt16LE(at + 8);
    const method = buf.readUInt16LE(at + 10);
    let packed = buf.readUInt32LE(at + 20);
    let size = buf.readUInt32LE(at + 24);
    const nameLen = buf.readUInt16LE(at + 28);
    const extraLen = buf.readUInt16LE(at + 30);
    const commentLen = buf.readUInt16LE(at + 32);
    let local = buf.readUInt32LE(at + 42);
    const raw = buf.subarray(at + 46, at + 46 + nameLen);
    // Bit 11 says the name is UTF-8; without it the name is in the old DOS code page.
    const name = flags & 0x800 ? raw.toString('utf-8') : legacyName(raw);
    // The larger sizes, when present, follow in the extra field in a fixed order.
    let x = at + 46 + nameLen;
    const xEnd = x + extraLen;
    while (x + 4 <= xEnd) {
      const id = buf.readUInt16LE(x);
      const len = buf.readUInt16LE(x + 2);
      if (id === 1) {
        let p = x + 4;
        if (size === 0xffffffff && p + 8 <= xEnd) { size = big(buf, p); p += 8; }
        if (packed === 0xffffffff && p + 8 <= xEnd) { packed = big(buf, p); p += 8; }
        if (local === 0xffffffff && p + 8 <= xEnd) { local = big(buf, p); }
      }
      x += 4 + len;
    }
    out.push({ name, size, packed, method, at: local, dir: name.endsWith('/'), encrypted: (flags & 1) === 1 });
    at += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** One file's bytes, or null when it cannot be unpacked. Refuses to expand past `limit`. */
export function zipRead(buf: Buffer, entry: ZipEntry, limit = 96 * 1024 * 1024): Buffer | null {
  if (entry.encrypted || entry.dir) return null;
  if (entry.size > limit || entry.at + 30 > buf.length) return null;
  if (buf.readUInt32LE(entry.at) !== 0x04034b50) return null;
  const dataAt = entry.at + 30 + buf.readUInt16LE(entry.at + 26) + buf.readUInt16LE(entry.at + 28);
  const data = buf.subarray(dataAt, dataAt + entry.packed);
  if (entry.method === 0) return Buffer.from(data);
  if (entry.method !== 8) return null;
  try {
    return zlib.inflateRawSync(data, { maxOutputLength: limit });
  } catch {
    return null;
  }
}

/** A file inside the archive by its exact name. */
export function zipFile(buf: Buffer, entries: ZipEntry[], name: string, limit?: number): Buffer | null {
  const entry = entries.find((e) => e.name === name) ?? entries.find((e) => e.name.toLowerCase() === name.toLowerCase());
  return entry ? zipRead(buf, entry, limit) : null;
}
