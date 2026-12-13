import { NextRequest, NextResponse } from 'next/server';
import { getLocalVoiceSidecarInfo } from '@/app/lib/server/localVoiceSidecar';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const info = await getLocalVoiceSidecarInfo();
  if (!info.available || !info.origin || !info.secret) {
    return NextResponse.json(
      { ok: false, error: info.detail || info.reason || 'Local voice engine unavailable' },
      { status: 503 },
    );
  }

  let buf: Buffer;
  try {
    buf = Buffer.from(await req.arrayBuffer());
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid audio payload' }, { status: 400 });
  }

  try {
    const res = await fetch(`${info.origin}/transcribe`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${info.secret}`,
        'Content-Type': 'application/octet-stream',
      },
      body: new Uint8Array(buf),
      cache: 'no-store',
      signal: AbortSignal.timeout(20_000),
    });

    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      text?: string;
      stt_ms?: number;
      error?: string;
    } | null;

    if (!res.ok || !data) {
      return NextResponse.json(
        { ok: false, error: data?.error || `Transcribe failed (${res.status})` },
        { status: res.status >= 400 ? res.status : 502 },
      );
    }

    return NextResponse.json({
      ok: true,
      text: data.text ?? '',
      stt_ms: data.stt_ms ?? 0,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Local voice sidecar unreachable' },
      { status: 502 },
    );
  }
}
