import { NextRequest } from 'next/server';
import { getHub } from '@/app/lib/server/speakers/hub';

export const dynamic = 'force-dynamic';

/** Server-sent events: the full speaker snapshot whenever anything changes. */
export async function GET(request: NextRequest) {
  const hub = getHub();
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const push = (text: string) => {
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          cleanup();
        }
      };
      const unsubscribe = hub.subscribe((snapshot) => push(`data: ${JSON.stringify(snapshot)}\n\n`));
      const keepAlive = setInterval(() => push(': keep-alive\n\n'), 15_000);
      function cleanup() {
        unsubscribe();
        clearInterval(keepAlive);
      }
      request.signal.addEventListener('abort', () => {
        cleanup();
        try {
          controller.close();
        } catch {
          // Already closed.
        }
      });
      push(`data: ${JSON.stringify(hub.snapshot())}\n\n`);
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
