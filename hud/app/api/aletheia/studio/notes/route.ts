import { NextRequest, NextResponse } from 'next/server';
import {
  deleteFrameThumbnail,
  loadStudioManifest,
  readNotes,
  resolveFrameContext,
  sanitizeVideoFileName,
  saveFrameThumbnail,
  type StudioDirectorNote,
  writeNotes,
} from '@/app/lib/server/kurzgesagtStudio';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const file = sanitizeVideoFileName(req.nextUrl.searchParams.get('file') || 'SozoProposalFilm.mp4');
  if (!file) {
    return NextResponse.json({ ok: false, error: 'Video file not found' }, { status: 404 });
  }
  return NextResponse.json({ ok: true, notes: readNotes(file) }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(req: NextRequest) {
  let body: {
    file?: string;
    timestampSec?: number;
    note?: string;
    remotionFix?: string;
    author?: 'user' | 'voice' | 'theia-vision';
    thumbnailDataUrl?: string;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON body' }, { status: 400 });
  }

  const file = sanitizeVideoFileName(body.file || 'SozoProposalFilm.mp4');
  if (!file) {
    return NextResponse.json({ ok: false, error: 'Video file not found' }, { status: 404 });
  }
  const noteText = typeof body.note === 'string' ? body.note.trim() : '';
  if (!noteText) {
    return NextResponse.json({ ok: false, error: 'note is required' }, { status: 400 });
  }

  const manifest = loadStudioManifest(file);
  const ctx = resolveFrameContext(manifest, Number(body.timestampSec) || 0);
  const id = `note-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const thumbnailDataUrl =
    typeof body.thumbnailDataUrl === 'string' && body.thumbnailDataUrl.startsWith('data:image/')
      ? body.thumbnailDataUrl
      : undefined;

  if (thumbnailDataUrl) saveFrameThumbnail(id, thumbnailDataUrl);

  const created: StudioDirectorNote = {
    id,
    videoFile: file,
    createdAt: Date.now(),
    author: body.author === 'voice' || body.author === 'theia-vision' ? body.author : 'user',
    status: 'open',
    timestampSec: ctx.timestampSec,
    formattedTime: ctx.formattedTime,
    frame: ctx.frame,
    fps: ctx.fps,
    sceneId: ctx.scene.id,
    sceneTitle: ctx.scene.title,
    componentName: ctx.scene.componentName,
    sourceFile: ctx.scene.sourceFile,
    beatId: ctx.beat?.id ?? '',
    beatText: ctx.beat?.text ?? '',
    note: noteText,
    ...(typeof body.remotionFix === 'string' && body.remotionFix.trim()
      ? { remotionFix: body.remotionFix.trim() }
      : {}),
    ...(thumbnailDataUrl ? { thumbnailDataUrl } : {}),
  };

  const notes = [...readNotes(file), created];
  writeNotes(file, notes);
  return NextResponse.json({ ok: true, note: created, notes: readNotes(file) });
}

export async function PATCH(req: NextRequest) {
  let body: {
    file?: string;
    id?: string;
    status?: 'open' | 'addressed';
    note?: string;
    remotionFix?: string;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON body' }, { status: 400 });
  }

  const file = sanitizeVideoFileName(body.file || 'SozoProposalFilm.mp4');
  if (!file || !body.id) {
    return NextResponse.json({ ok: false, error: 'file and id are required' }, { status: 400 });
  }

  const existing = readNotes(file);
  const updated = existing.map((n) => {
    if (n.id !== body.id) return n;
    return {
      ...n,
      ...(body.status === 'open' || body.status === 'addressed' ? { status: body.status } : {}),
      ...(typeof body.note === 'string' && body.note.trim() ? { note: body.note.trim() } : {}),
      ...(typeof body.remotionFix === 'string' ? { remotionFix: body.remotionFix.trim() || undefined } : {}),
    };
  });
  writeNotes(file, updated);
  return NextResponse.json({ ok: true, notes: readNotes(file) });
}

export async function DELETE(req: NextRequest) {
  const file = sanitizeVideoFileName(req.nextUrl.searchParams.get('file') || 'SozoProposalFilm.mp4');
  if (!file) {
    return NextResponse.json({ ok: false, error: 'Video file not found' }, { status: 404 });
  }
  const id = req.nextUrl.searchParams.get('id');
  const clearAddressed = req.nextUrl.searchParams.get('clearAddressed') === '1';

  const existing = readNotes(file);
  const next = existing.filter((n) => {
    const remove = clearAddressed ? n.status === 'addressed' : id ? n.id === id : false;
    if (remove) deleteFrameThumbnail(n.id);
    return !remove;
  });
  writeNotes(file, next);
  return NextResponse.json({ ok: true, notes: readNotes(file) });
}
