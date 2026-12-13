import { NextResponse } from 'next/server';
import { proxyBridge } from '../../../lib/aiProxy';

export const runtime = 'nodejs';

/** Spends a voice minute on the signed-in desktop account. */
export async function POST(request: Request) {
  if (process.env.JARVIS_LOCAL_OWNER_MODE === 'true') {
    return NextResponse.json({ ok: true, status: 200, data: { ok: true } }, { status: 200 });
  }

  let minutes = 1;
  let conversationId: string | undefined;
  let usage: unknown;
  try {
    const body = (await request.json()) as { minutes?: unknown; conversation_id?: unknown; usage?: unknown };
    if (body.usage && typeof body.usage === 'object') usage = body.usage;
    if (typeof body.minutes === 'number' && Number.isFinite(body.minutes)) {
      minutes = body.minutes;
    }
    if (typeof body.conversation_id === 'string' && body.conversation_id) {
      conversationId = body.conversation_id;
    }
  } catch {
    // One minute is the default billing tick.
  }

  const { status, json } = await proxyBridge('/auth/voice-heartbeat', {
    method: 'POST',
    body: {
      minutes,
      ...(conversationId ? { conversation_id: conversationId } : {}),
      ...(usage ? { usage } : {}),
    },
  });
  return NextResponse.json(json, { status });
}
