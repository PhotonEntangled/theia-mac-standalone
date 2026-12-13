import { NextRequest, NextResponse } from 'next/server';
import { cameraPlan } from '@/app/lib/printers/cameras';
import { watchFeed } from '@/app/lib/printers/feeds';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * A printer's H.264 camera, passed through for the window to decode.
 *
 * The body is a run of records: one byte for the kind, four for the length,
 * then the payload.
 *   0  settings   JSON {"codec":"avc1.xxxxxx"}
 *   1  key frame  four bytes of timestamp (90 kHz), then the frame (Annex B)
 *   2  frame      the same, for a frame that depends on the ones before it
 *   3  ended      why, in words for the person
 */
const KIND = { config: 0, key: 1, delta: 2, ended: 3 } as const;

function record(kind: number, payload: Buffer): Buffer {
  const head = Buffer.alloc(5);
  head[0] = kind;
  head.writeUInt32BE(payload.length, 1);
  return Buffer.concat([head, payload]);
}

export async function GET(req: NextRequest) {
  const plan = await cameraPlan(req.nextUrl.searchParams.get('id') ?? '');
  if (plan.kind !== 'h264') {
    return NextResponse.json({ error: plan.kind === 'none' ? plan.note : 'This camera is not a video stream.' }, { status: 404 });
  }

  let leave = () => {};
  // After frames are dropped, later ones cannot be decoded until the next key frame.
  let waitForKey = true;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      leave = watchFeed(
        plan.key,
        plan.source,
        (item) => {
          try {
            if (item.kind === 'config') {
              controller.enqueue(record(KIND.config, Buffer.from(JSON.stringify({ codec: item.codec }))));
              return;
            }
            if ((controller.desiredSize ?? 0) < -60) waitForKey = true;
            if (waitForKey && item.kind !== 'key') return;
            waitForKey = false;
            const stamp = Buffer.alloc(4);
            stamp.writeUInt32BE(item.timestamp >>> 0, 0);
            controller.enqueue(record(item.kind === 'key' ? KIND.key : KIND.delta, Buffer.concat([stamp, item.data])));
          } catch { leave(); }
        },
        (reason) => {
          try {
            controller.enqueue(record(KIND.ended, Buffer.from(reason || 'The camera stopped.')));
            controller.close();
          } catch { /* already closed */ }
        },
      );
    },
    cancel() { leave(); },
  });
  req.signal.addEventListener('abort', () => leave());

  return new Response(stream, {
    headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', Connection: 'close' },
  });
}
