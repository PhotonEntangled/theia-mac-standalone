import { NextRequest, NextResponse } from 'next/server';
import {
  STUDIO_ROOT,
  listStudioVideos,
  loadStudioManifest,
  readNotes,
  sanitizeVideoFileName,
} from '@/app/lib/server/kurzgesagtStudio';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const videos = listStudioVideos();
  const requested = req.nextUrl.searchParams.get('file');
  const selectedFile =
    sanitizeVideoFileName(requested) ||
    sanitizeVideoFileName('SozoProposalFilm.mp4') ||
    videos[0]?.file ||
    null;

  if (!selectedFile) {
    return NextResponse.json({
      ok: true,
      studioRoot: STUDIO_ROOT,
      selectedFile: null,
      videos: [],
      manifest: null,
      notes: [],
    });
  }

  const manifest = loadStudioManifest(selectedFile);
  const notes = readNotes(selectedFile);
  return NextResponse.json(
    {
      ok: true,
      studioRoot: STUDIO_ROOT,
      selectedFile,
      videos,
      manifest,
      notes,
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
