import fs from 'fs';
import path from 'path';
import { Readable } from 'node:stream';
import { NextRequest, NextResponse } from 'next/server';
import { OUT_DIR, sanitizeVideoFileName } from '@/app/lib/server/kurzgesagtStudio';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function toWebStream(nodeStream: fs.ReadStream): ReadableStream<Uint8Array> {
  const web = Readable.toWeb(nodeStream) as unknown as ReadableStream<Uint8Array>;
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const reader = web.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            controller.close();
            break;
          }
          controller.enqueue(value);
        }
      } catch (err) {
        controller.error(err);
      } finally {
        reader.releaseLock();
      }
    },
    cancel() {
      nodeStream.destroy();
    },
  });
}

export async function GET(req: NextRequest) {
  const raw = req.nextUrl.searchParams.get('file') || 'SozoProposalFilm.mp4';
  const valid = sanitizeVideoFileName(raw);
  if (!valid) {
    return NextResponse.json({ ok: false, error: 'Video file not found' }, { status: 404 });
  }

  const fullPath = path.join(OUT_DIR, valid);
  const stat = fs.statSync(fullPath);
  const total = stat.size;
  const range = req.headers.get('range');

  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
    if (!match) {
      return new NextResponse(null, {
        status: 416,
        headers: { 'Content-Range': `bytes */${total}` },
      });
    }
    const start = match[1] ? Number.parseInt(match[1], 10) : 0;
    const end = match[2] ? Math.min(total - 1, Number.parseInt(match[2], 10)) : total - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || start > end) {
      return new NextResponse(null, {
        status: 416,
        headers: { 'Content-Range': `bytes */${total}` },
      });
    }

    const stream = fs.createReadStream(fullPath, { start, end });
    return new NextResponse(toWebStream(stream), {
      status: 206,
      headers: {
        'Content-Range': `bytes ${start}-${end}/${total}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': String(end - start + 1),
        'Content-Type': 'video/mp4',
        'Cache-Control': 'no-store',
      },
    });
  }

  const stream = fs.createReadStream(fullPath);
  return new NextResponse(toWebStream(stream), {
    status: 200,
    headers: {
      'Accept-Ranges': 'bytes',
      'Content-Length': String(total),
      'Content-Type': 'video/mp4',
      'Cache-Control': 'no-store',
    },
  });
}
