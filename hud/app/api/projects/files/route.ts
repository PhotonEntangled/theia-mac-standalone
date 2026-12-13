import { NextRequest, NextResponse } from 'next/server';
import { execFile } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import { extOf } from '../../../lib/projects';
import { jpegCopy, needsCopy } from '../../../lib/server/ingest/viewable';
import {
  MAX_FILE_BYTES,
  addFile,
  createFolder,
  filePath,
  importFile,
  isProjectId,
  moveInto,
  pruneFolders,
  renamePath,
  trashPath,
} from '../../../lib/server/projects';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  svg: 'image/svg+xml', bmp: 'image/bmp', avif: 'image/avif',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
  mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg', flac: 'audio/flac',
  pdf: 'application/pdf',
  stl: 'model/stl', '3mf': 'model/3mf', obj: 'model/obj', glb: 'model/gltf-binary', gltf: 'model/gltf+json',
};

/**
 * A picture the app cannot draw (an iPhone's HEIC, a TIFF) as a JPEG copy the computer makes.
 * The copy is kept outside the project, so nothing is added to the user's folder, and it is
 * named for the file's path, size and date, so an edited picture gets a new copy.
 * Null when it is not such a picture, or this computer has nothing that can read it.
 */
async function drawable(full: string, name: string, stat: fs.Stats): Promise<string | null> {
  const head = Buffer.alloc(16);
  try {
    const fd = fs.openSync(full, 'r');
    try { fs.readSync(fd, head, 0, 16, 0); } finally { fs.closeSync(fd); }
  } catch {
    return null;
  }
  if (!needsCopy(name, '', head)) return null;
  const key = crypto.createHash('sha1').update(`${full}\n${stat.size}\n${stat.mtimeMs}`).digest('hex');
  return jpegCopy(full, path.join(os.tmpdir(), 'jarvis-picture-views', `${key}.jpg`)).catch(() => null);
}

const NEEDS_COPY = new Set(['heic', 'heif', 'tif', 'tiff']);

/** The file itself. `head=N` returns only the first N bytes, for previews. */
export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get('id') ?? '';
  const name = req.nextUrl.searchParams.get('name') ?? '';
  const full = filePath(id, name);
  if (!full) return NextResponse.json({ error: 'That file does not exist.' }, { status: 404 });
  let stat: fs.Stats;
  try {
    stat = fs.statSync(full);
  } catch {
    return NextResponse.json({ error: 'That file does not exist.' }, { status: 404 });
  }
  if (!stat.isFile()) return NextResponse.json({ error: 'That file does not exist.' }, { status: 404 });

  const ext = extOf(name);
  const asText = req.nextUrl.searchParams.get('as') === 'text';

  // Shown, not downloaded: a HEIC or TIFF goes out as a JPEG the app can draw.
  if (NEEDS_COPY.has(ext) && !asText && req.nextUrl.searchParams.get('download') !== '1' && !req.nextUrl.searchParams.get('head')) {
    const copy = await drawable(full, name, stat);
    if (!copy) return NextResponse.json({ error: 'This kind of picture cannot be shown on this computer.' }, { status: 415 });
    try {
      const size = fs.statSync(copy).size;
      const picture = Readable.toWeb(fs.createReadStream(copy)) as unknown as ReadableStream<Uint8Array>;
      return new NextResponse(picture, {
        headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(size), 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-cache' },
      });
    } catch {
      return NextResponse.json({ error: 'That file does not exist.' }, { status: 404 });
    }
  }
  // Anything without a known media type is sent as plain text or bytes, never
  // as HTML, so a file dropped into a project can't run as a page here.
  const type = asText ? 'text/plain; charset=utf-8' : TYPES[ext] ?? 'application/octet-stream';
  const headers: Record<string, string> = {
    'Content-Type': type,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-cache',
  };
  if (ext === 'svg') headers['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
  if (req.nextUrl.searchParams.get('download') === '1') {
    headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(name)}`;
  }

  const head = Number(req.nextUrl.searchParams.get('head'));
  if (Number.isFinite(head) && head > 0) {
    const length = Math.min(stat.size, Math.min(head, 64 * 1024));
    const buf = Buffer.alloc(length);
    const fd = fs.openSync(full, 'r');
    try { fs.readSync(fd, buf, 0, length, 0); } finally { fs.closeSync(fd); }
    return new NextResponse(new Uint8Array(buf), { headers });
  }

  headers['Content-Length'] = String(stat.size);
  const stream = Readable.toWeb(fs.createReadStream(full)) as unknown as ReadableStream<Uint8Array>;
  return new NextResponse(stream, { headers });
}

/**
 * Adds a file. Three shapes:
 *  - multipart form: `id`, `file`, optional `dir` (the folder being viewed),
 *    `relPath` (where the file sat inside a dropped folder) and `x`/`y`
 *  - JSON `{ id, name, content }` for text, or `{ id, name, base64 }` for bytes;
 *    `name` may include folders ("docs/wiring.md")
 *  - JSON `{ id, sourcePath }` to copy a file already on this machine
 */
export async function POST(req: NextRequest) {
  const contentType = req.headers.get('content-type') ?? '';

  if (contentType.includes('multipart/form-data')) {
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      return NextResponse.json({ error: 'The upload could not be read.' }, { status: 400 });
    }
    const id = String(form.get('id') ?? '');
    const file = form.get('file');
    if (!isProjectId(id) || !(file instanceof File)) {
      return NextResponse.json({ error: 'Missing project or file.' }, { status: 400 });
    }
    if (file.size > MAX_FILE_BYTES) return NextResponse.json({ error: 'Files must be under 300 MB.' }, { status: 413 });
    const hasSpot = form.get('x') !== null && form.get('y') !== null;
    const x = Number(form.get('x'));
    const y = Number(form.get('y'));
    const relPath = form.get('relPath');
    const nested = typeof relPath === 'string' && relPath.includes('/');
    const result = addFile(id, nested ? relPath : file.name, Buffer.from(await file.arrayBuffer()), {
      dir: typeof form.get('dir') === 'string' ? String(form.get('dir')) : '',
      // One line in the activity log per dropped folder, not one per file inside it.
      quiet: nested,
      ...(hasSpot && Number.isFinite(x) && Number.isFinite(y) ? { x, y } : {}),
    });
    if ('error' in result) return NextResponse.json(result, { status: 400 });
    return NextResponse.json(result);
  }

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || !isProjectId(body.id)) return NextResponse.json({ error: 'That project does not exist.' }, { status: 404 });
  const who = body.who === 'jarvis' ? 'jarvis' : 'user';

  if (typeof body.sourcePath === 'string') {
    const result = importFile(body.id, body.sourcePath, who);
    if ('error' in result) return NextResponse.json(result, { status: 400 });
    return NextResponse.json(result);
  }

  let data: Buffer;
  if (typeof body.content === 'string') data = Buffer.from(body.content, 'utf-8');
  else if (typeof body.base64 === 'string') data = Buffer.from(body.base64.includes(',') ? body.base64.split(',')[1] : body.base64, 'base64');
  else return NextResponse.json({ error: 'Nothing to save.' }, { status: 400 });

  const result = addFile(body.id, body.name, data, {
    who,
    overwrite: body.overwrite === true,
    dir: typeof body.dir === 'string' ? body.dir : '',
  });
  if ('error' in result) return NextResponse.json(result, { status: 400 });
  return NextResponse.json(result);
}

/**
 * Changes something that is already in the project. `name` is its path.
 *  - `{ id, name, to }` renames a file or folder
 *  - `{ id, name, reveal: true }` shows it in Finder / Explorer
 *  - `{ id, move: [paths], dir }` moves files or folders into another folder
 *  - `{ id, mkdir: "Name", dir, x, y }` makes an empty folder
 *  - `{ id, prune: [paths] }` takes away those folders if they are empty
 */
export async function PATCH(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || !isProjectId(body.id)) {
    return NextResponse.json({ error: 'That project does not exist.' }, { status: 404 });
  }
  if (Array.isArray(body.move)) {
    const result = moveInto(body.id, body.move, body.dir ?? '');
    if ('error' in result) return NextResponse.json(result, { status: 400 });
    return NextResponse.json({ project: result });
  }
  if (Array.isArray(body.prune)) {
    const result = pruneFolders(body.id, body.prune);
    if ('error' in result) return NextResponse.json(result, { status: 400 });
    return NextResponse.json(result);
  }
  if (typeof body.mkdir === 'string') {
    const spot = typeof body.x === 'number' && typeof body.y === 'number' ? { x: body.x, y: body.y } : undefined;
    const result = createFolder(body.id, body.dir ?? '', body.mkdir, spot);
    if ('error' in result) return NextResponse.json(result, { status: 400 });
    return NextResponse.json(result);
  }
  if (typeof body.name !== 'string') {
    return NextResponse.json({ error: 'That file does not exist.' }, { status: 404 });
  }
  if (body.reveal === true) {
    const full = filePath(body.id, body.name);
    if (!full || !fs.existsSync(full)) return NextResponse.json({ error: 'That file does not exist.' }, { status: 404 });
    const [cmd, args] =
      process.platform === 'darwin' ? ['open', ['-R', full]]
      : process.platform === 'win32' ? ['explorer.exe', [`/select,${full}`]]
      : ['xdg-open', [full.slice(0, full.lastIndexOf('/'))]];
    // Explorer exits non-zero even when it worked, so the result is not checked.
    execFile(cmd as string, args as string[], { timeout: 8000 }, () => {});
    return NextResponse.json({ ok: true });
  }
  const result = renamePath(body.id, body.name, body.to);
  if ('error' in result) return NextResponse.json(result, { status: 400 });
  return NextResponse.json(result);
}

/** Moves a file or folder to jarvis-projects/.trash; nothing is erased. */
export async function DELETE(req: NextRequest) {
  const id = req.nextUrl.searchParams.get('id') ?? '';
  const name = req.nextUrl.searchParams.get('name') ?? '';
  const result = trashPath(id, name);
  if ('error' in result) return NextResponse.json(result, { status: 404 });
  return NextResponse.json({ project: result });
}
