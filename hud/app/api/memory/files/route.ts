import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import {
  addFile, findFile, fullText, getFile, isEditable, listFiles, pagePicture, pathOf, readContents, removeFiles, searchFiles, totalBytes, updateFile, viewable, writeText,
  MAX_FILE_BYTES, type MemoryFile,
} from '@/app/lib/server/memoryFiles';

/**
 * The files Jarvis keeps: list, fetch, add, change and remove.
 * The home screen's drop target, the Memory page and Jarvis's own
 * memory_files tool all go through here.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

/** Only these are shown in place by the app; everything else is handed over as a download. */
function inline(file: MemoryFile): boolean {
  return file.kind === 'image' || file.kind === 'pdf' || file.kind === 'audio' || file.kind === 'video';
}

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const id = q.get('id');

  // Which files mention something, and on which lines.
  const query = q.get('search');
  if (query !== null) {
    let only: string | undefined;
    if (id) {
      const one = getFile(id) ?? findFile(id);
      if (!one) return bad('No such file in memory.', 404);
      only = one.id;
    }
    try {
      const { results, skipped } = searchFiles(query, only);
      return NextResponse.json({
        results: results.map((r) => ({ file: r.file, format: r.format, in_name: r.inName, matches: r.total, lines: r.hits })),
        skipped,
      });
    } catch (e) {
      return bad(e instanceof Error && e.message ? e.message : 'The search could not be run.', 500);
    }
  }

  if (!id) {
    const files = listFiles();
    return NextResponse.json({ files, totalBytes: totalBytes(files) });
  }
  const file = getFile(id) ?? (q.get('find') ? findFile(id) : null);
  if (!file) return bad('No such file in memory.', 404);

  // Where it sits on disk, for the agents that work on files with other programs.
  if (q.get('where')) {
    try { return NextResponse.json({ file, path: pathOf(file) }); } catch { return bad('That file is missing from the store.', 404); }
  }

  // A page of a scanned PDF as a picture, so Jarvis can look at what cannot be read as text.
  const page = Number(q.get('page'));
  if (q.get('page')) {
    try {
      const pic = Number.isInteger(page) ? pagePicture(file, page) : null;
      if (!pic) return bad('That page cannot be shown as a picture.', 404);
      return new NextResponse(new Uint8Array(pic.data), {
        headers: { 'Content-Type': pic.mime, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'X-Pages': String(pic.pages) },
      });
    } catch {
      return bad('That page cannot be shown as a picture.', 404);
    }
  }

  if (q.get('text')) {
    try {
      const num = (k: string) => { const n = Number(q.get(k)); return Number.isFinite(n) && n > 0 ? n : undefined; };
      // The whole text, for the editor and for find-and-replace; refused when the file is not text.
      if (q.get('whole')) {
        const text = fullText(file);
        if (text === null) return bad('That file is not text that can be rewritten here, or it is too long.', 415);
        return NextResponse.json({ file, text, editable: true });
      }
      const contents = readContents(file, {
        from: num('from'),
        lines: num('lines'),
        maxChars: Math.min(num('max') ?? 60_000, 2_000_000),
        ...(q.get('sheet') ? { sheet: q.get('sheet')! } : {}),
        ...(q.get('entry') ? { entry: q.get('entry')! } : {}),
        ...(q.get('formulas') ? { formulas: true } : {}),
        ...(q.get('view') === 'words' ? { view: 'words' as const } : {}),
      });
      return NextResponse.json({ file, ...contents });
    } catch (e) {
      return bad(e instanceof Error && e.message ? e.message : 'That file could not be read.', 500);
    }
  }

  const show = inline(file) && !q.get('download');

  // A picture is served as something the app can draw: a HEIC or TIFF as a JPEG copy of itself.
  if (show && file.kind === 'image') {
    const view = await viewable(file).catch(() => null);
    if (!view) return bad('This kind of picture cannot be shown on this computer.', 415);
    try {
      return new NextResponse(new Uint8Array(fs.readFileSync(view.path)), {
        headers: {
          'Content-Type': view.mime,
          'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(file.name)}`,
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'",
          'Cache-Control': 'no-store',
        },
      });
    } catch {
      return bad('That file is missing from the store.', 404);
    }
  }

  let data: Buffer;
  try {
    data = fs.readFileSync(pathOf(file));
  } catch {
    return bad('That file is missing from the store.', 404);
  }
  return new NextResponse(new Uint8Array(data), {
    headers: {
      // A stored file is never run as a page of this app, whatever it claims to be.
      'Content-Type': show ? file.mime : 'application/octet-stream',
      'Content-Disposition': `${show ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      'X-Content-Type-Options': 'nosniff',
      ...(file.kind === 'pdf' ? {} : { 'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'" }),
      'Cache-Control': 'no-store',
    },
  });
}

export async function POST(req: NextRequest) {
  const type = req.headers.get('content-type') ?? '';

  // A new text file written by Jarvis or typed on the Memory page.
  if (type.includes('application/json')) {
    let body: Record<string, unknown>;
    try { body = await req.json(); } catch { return bad('Invalid JSON'); }
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const text = typeof body.text === 'string' ? body.text : '';
    if (!name) return bad('A file name is required.');
    try {
      const file = addFile({
        name: /\.[A-Za-z0-9]{1,12}$/.test(name) ? name : `${name}.txt`,
        mime: 'text/plain',
        data: Buffer.from(text, 'utf-8'),
        note: typeof body.note === 'string' ? body.note : '',
        onDashboard: body.onDashboard === true,
      });
      return NextResponse.json({ ok: true, files: [file] });
    } catch (e) {
      return bad(e instanceof Error ? e.message : 'Could not keep that file.', 413);
    }
  }

  let form: FormData;
  try { form = await req.formData(); } catch { return bad('Expected files.'); }
  const onDashboard = form.get('onDashboard') === '1';
  const x = Number(form.get('x'));
  const y = Number(form.get('y'));
  const added: MemoryFile[] = [];
  const refused: { name: string; reason: string }[] = [];
  let n = 0;
  for (const entry of form.getAll('file')) {
    if (!(entry instanceof File)) continue;
    if (entry.size > MAX_FILE_BYTES) {
      refused.push({ name: entry.name, reason: `larger than ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MB` });
      continue;
    }
    try {
      added.push(addFile({
        name: entry.name,
        mime: entry.type,
        data: Buffer.from(await entry.arrayBuffer()),
        onDashboard,
        // Several dropped together fan out from where they landed.
        ...(onDashboard && Number.isFinite(x) && Number.isFinite(y) ? { pos: { x: Math.round(x + n * 28), y: Math.round(y + n * 28) } } : {}),
      }));
      n += 1;
    } catch (e) {
      refused.push({ name: entry.name, reason: e instanceof Error ? e.message : 'could not be kept' });
    }
  }
  if (!added.length && !refused.length) return bad('No files were sent.');
  return NextResponse.json({ ok: added.length > 0, files: added, refused }, { status: added.length ? 200 : 413 });
}

export async function PATCH(req: NextRequest) {
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return bad('Invalid JSON'); }
  const id = typeof body.id === 'string' ? body.id : '';
  const current = getFile(id);
  if (!current) return bad('No such file in memory.', 404);

  try {
    if (typeof body.text === 'string') {
      if (current.size > 0 && !isEditable(current)) return bad('Only text files can be rewritten here.', 415);
      writeText(id, body.text);
    }
    const pos = body.pos as { x?: unknown; y?: unknown } | null | undefined;
    const file = updateFile(id, {
      ...(typeof body.name === 'string' ? { name: body.name } : {}),
      ...(typeof body.note === 'string' ? { note: body.note } : {}),
      ...(typeof body.onDashboard === 'boolean' ? { onDashboard: body.onDashboard } : {}),
      ...(pos === null ? { pos: null } : pos && typeof pos.x === 'number' && typeof pos.y === 'number' ? { pos: { x: pos.x, y: pos.y } } : {}),
    });
    return NextResponse.json({ ok: true, file });
  } catch (e) {
    return bad(e instanceof Error ? e.message : 'Could not change that file.', 500);
  }
}

export async function DELETE(req: NextRequest) {
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return bad('Invalid JSON'); }
  const ids = Array.isArray(body.ids) ? body.ids.filter((v): v is string => typeof v === 'string') : [];
  if (!ids.length) return bad('ids is required.');
  return NextResponse.json({ ok: true, removed: removeFiles(ids) });
}
