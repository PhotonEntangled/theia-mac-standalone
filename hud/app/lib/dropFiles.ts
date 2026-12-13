/**
 * What was dropped, as files ready to keep.
 *
 * A single file is taken as it is. A folder cannot be kept as a folder, so it
 * is packed into one zip named after it, with the bulky things nobody means to
 * hand over (installed packages, build output, version history) left out.
 * Jarvis can list what is in the zip, read any file in it and search across it.
 */

const SKIP_DIRS = new Set(['node_modules', '.git', '.next', '.nuxt', 'dist', 'build', 'out', 'target', '__pycache__', '.venv', 'venv', '.idea', '.gradle', 'Pods', '.cache', '.turbo', '.pytest_cache', 'DerivedData']);
const SKIP_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);
const MAX_FOLDER_FILES = 4000;
const MAX_FOLDER_BYTES = 150 * 1024 * 1024;

export interface Dropped {
  files: File[];
  /** What was said about folders: how many files were packed, and what was left out. */
  notes: string[];
}

interface Entry { isFile: boolean; isDirectory: boolean; name: string; fullPath: string }
interface FileEntry extends Entry { file: (ok: (f: File) => void, err: (e: unknown) => void) => void }
interface DirEntry extends Entry { createReader: () => { readEntries: (ok: (e: Entry[]) => void, err: (e: unknown) => void) => void } }

const fileOf = (entry: FileEntry) => new Promise<File>((ok, err) => entry.file(ok, err));

async function children(dir: DirEntry): Promise<Entry[]> {
  const reader = dir.createReader();
  const out: Entry[] = [];
  // A folder is handed over a batch at a time; an empty batch means that was all of it.
  for (;;) {
    const batch = await new Promise<Entry[]>((ok, err) => reader.readEntries(ok, err));
    if (!batch.length) return out;
    out.push(...batch);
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

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) c = CRC[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A zip of the given files, stored as they are. Nothing here needs to be small, only whole. */
export function zipOf(items: { path: string; data: Uint8Array }[]): Blob {
  const enc = new TextEncoder();
  const parts: BlobPart[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const item of items) {
    const name = enc.encode(item.path);
    const crc = crc32(item.data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // names are UTF-8
    local.setUint32(14, crc, true);
    local.setUint32(18, item.data.length, true);
    local.setUint32(22, item.data.length, true);
    local.setUint16(26, name.length, true);
    parts.push(local.buffer, name, item.data as BlobPart);

    const dir = new DataView(new ArrayBuffer(46));
    dir.setUint32(0, 0x02014b50, true);
    dir.setUint16(4, 20, true);
    dir.setUint16(6, 20, true);
    dir.setUint16(8, 0x0800, true);
    dir.setUint32(16, crc, true);
    dir.setUint32(20, item.data.length, true);
    dir.setUint32(24, item.data.length, true);
    dir.setUint16(28, name.length, true);
    dir.setUint32(42, offset, true);
    const record = new Uint8Array(46 + name.length);
    record.set(new Uint8Array(dir.buffer), 0);
    record.set(name, 46);
    central.push(record);
    offset += 30 + name.length + item.data.length;
  }
  const size = central.reduce((n, c) => n + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, items.length, true);
  end.setUint16(10, items.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...(central as BlobPart[]), end.buffer], { type: 'application/zip' });
}

async function packFolder(root: DirEntry): Promise<{ file: File | null; note: string }> {
  const items: { path: string; data: Uint8Array }[] = [];
  let bytes = 0;
  let skipped = 0;
  let cut = false;
  const walk = async (dir: DirEntry, prefix: string): Promise<void> => {
    for (const child of await children(dir)) {
      if (cut) return;
      if (child.isDirectory) {
        if (SKIP_DIRS.has(child.name)) { skipped += 1; continue; }
        await walk(child as DirEntry, `${prefix}${child.name}/`);
      } else if (child.isFile) {
        if (SKIP_FILES.has(child.name)) continue;
        const f = await fileOf(child as FileEntry).catch(() => null);
        if (!f) continue;
        if (items.length >= MAX_FOLDER_FILES || bytes + f.size > MAX_FOLDER_BYTES) { cut = true; return; }
        items.push({ path: `${prefix}${child.name}`, data: new Uint8Array(await f.arrayBuffer()) });
        bytes += f.size;
      }
    }
  };
  await walk(root, '');
  if (!items.length) return { file: null, note: `${root.name} has nothing in it to keep.` };
  const parts = [`${root.name}: ${items.length.toLocaleString()} file${items.length === 1 ? '' : 's'} kept as ${root.name}.zip`];
  if (skipped) parts.push(`${skipped} folder${skipped === 1 ? '' : 's'} of installed packages or build output left out`);
  if (cut) parts.push('it was too large to take whole, so the rest was left out');
  return { file: new File([zipOf(items)], `${root.name}.zip`, { type: 'application/zip' }), note: `${parts.join('; ')}.` };
}

/**
 * Must be called during the drop itself: what was dropped can only be asked for while the event is being handled.
 * The returned promise does the reading afterwards.
 */
export function takeDropped(transfer: DataTransfer): Promise<Dropped> {
  const plain = Array.from(transfer.files);
  const entries: (Entry | null)[] = Array.from(transfer.items ?? []).map((item) => {
    try {
      return item.kind === 'file' ? ((item as DataTransferItem & { webkitGetAsEntry?: () => Entry | null }).webkitGetAsEntry?.() ?? null) : null;
    } catch {
      return null;
    }
  });
  const folders = entries.filter((e): e is DirEntry => !!e && e.isDirectory);
  if (!folders.length) return Promise.resolve({ files: plain, notes: [] });

  return (async () => {
    const names = new Set(folders.map((f) => f.name));
    // A folder also appears in the plain list, as an entry with nothing readable in it.
    const files = plain.filter((f) => !names.has(f.name));
    const notes: string[] = [];
    for (const folder of folders) {
      try {
        const packed = await packFolder(folder);
        if (packed.file) files.push(packed.file);
        notes.push(packed.note);
      } catch {
        notes.push(`${folder.name} could not be read.`);
      }
    }
    return { files, notes };
  })();
}
