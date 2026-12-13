import { NextRequest, NextResponse } from 'next/server';
import { cameraPlan } from '@/app/lib/printers/cameras';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Creality cameras are WebRTC. The window makes the offer; this passes it to
 * the printer's own signalling address the way the printer's web page does
 * (the offer as JSON, base64-encoded, posted as text) and hands back the
 * printer's answer. The video itself then flows from the printer to the
 * window directly.
 */
export async function POST(req: NextRequest) {
  const { id, sdp } = (await req.json().catch(() => ({}))) as { id?: string; sdp?: string };
  if (!id || typeof sdp !== 'string' || !sdp.startsWith('v=0')) {
    return NextResponse.json({ error: 'A printer and an offer are needed.' }, { status: 400 });
  }
  const plan = await cameraPlan(id);
  if (plan.kind !== 'webrtc') {
    return NextResponse.json({ error: plan.kind === 'none' ? plan.note : 'This camera does not use WebRTC.' }, { status: 404 });
  }

  try {
    const origin = new URL(plan.url).origin;
    const res = await fetch(plan.url, {
      method: 'POST',
      headers: { Accept: '*/*', 'Content-Type': 'plain/text', Origin: origin, Referer: `${origin}/` },
      body: Buffer.from(JSON.stringify({ type: 'offer', sdp })).toString('base64'),
      signal: AbortSignal.timeout(10_000),
    });
    const text = (await res.text()).trim();
    if (!res.ok) throw new Error(`The printer's camera answered HTTP ${res.status}.`);

    // The answer comes back the way the offer went: JSON, usually base64-encoded.
    let answer = '';
    for (const candidate of [text, Buffer.from(text, 'base64').toString('utf8')]) {
      if (candidate.startsWith('v=0')) { answer = candidate; break; }
      try {
        const parsed = JSON.parse(candidate) as { sdp?: string };
        if (typeof parsed.sdp === 'string') { answer = parsed.sdp; break; }
      } catch { /* try the next form */ }
    }
    if (!answer.startsWith('v=0')) throw new Error('The printer\'s camera sent an answer Jarvis could not read.');
    return NextResponse.json({ sdp: answer });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: /timeout|aborted/i.test(message) ? 'The printer\'s camera did not answer.' : message }, { status: 502 });
  }
}
