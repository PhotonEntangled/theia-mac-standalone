import { NextRequest, NextResponse } from 'next/server';
import { cameraPlan } from '@/app/lib/printers/cameras';
import { MJPEG_BOUNDARY, mjpegPart, watchFeed } from '@/app/lib/printers/feeds';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * A printer's camera as an MJPEG stream an <img> can show. With ?plan=1 it
 * only says which kind of stream this printer has, so the window knows how to
 * show it (see PrinterCamera).
 */
export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get('id') ?? '';
  const plan = await cameraPlan(id);

  if (req.nextUrl.searchParams.get('plan')) {
    return NextResponse.json(plan.kind === 'none' ? { kind: 'none', note: plan.note } : { kind: plan.kind }, { headers: { 'Cache-Control': 'no-store' } });
  }
  if (plan.kind !== 'mjpeg') {
    return NextResponse.json({ error: plan.kind === 'none' ? plan.note : 'This camera is not a picture stream.' }, { status: 404 });
  }

  let leave = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      leave = watchFeed(
        plan.key,
        plan.source,
        (jpeg) => {
          // A window that has fallen behind gets the next picture instead of a backlog.
          if ((controller.desiredSize ?? 0) < -2) return;
          try { controller.enqueue(mjpegPart(jpeg)); } catch { leave(); }
        },
        () => { try { controller.close(); } catch { /* already closed */ } },
      );
    },
    cancel() { leave(); },
  });
  req.signal.addEventListener('abort', () => leave());

  return new Response(stream, {
    headers: {
      'Content-Type': `multipart/x-mixed-replace; boundary=${MJPEG_BOUNDARY}`,
      'Cache-Control': 'no-store',
      Connection: 'close',
    },
  });
}
