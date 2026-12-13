import { NextResponse } from 'next/server';
import { proxyBridge } from '../../../lib/aiProxy';

export const runtime = 'nodejs';

/** Opens an OpenAI backup voice call: the WebRTC offer goes to the account server. */
export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { ok: false, status: 400, data: null, error: 'That voice request could not be read.' },
      { status: 400 },
    );
  }
  const { status, json } = await proxyBridge('/auth/voice-connect', { method: 'POST', body });
  return NextResponse.json(json, { status });
}
