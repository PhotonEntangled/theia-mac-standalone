import { NextRequest, NextResponse } from 'next/server';
import { requireAiProxy } from '../../lib/aiProxy';

/**
 * Backup speech synthesis, through OpenAI.
 *
 * Jarvis's own voice is made on the user's computer by the local voice engine
 * (see app/lib/localSpeech.ts) and never comes through here. This route is
 * what a scripted line falls back to when that engine cannot run: a browser on
 * the LAN, or a computer the engine has no build for. It goes through the
 * signed-in account's metered OpenAI relay, like every other AI call.
 */

interface TtsBody {
  text?: string;
  /** OpenAI voice id */
  voice?: string;
  /** gpt-4o-mini-tts | tts-1 | tts-1-hd */
  openaiModel?: string;
}

const MAX_CHARS = 4096;

export async function POST(req: NextRequest) {
  let body: TtsBody;
  try {
    body = (await req.json()) as TtsBody;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const text = (body.text ?? '').trim();
  if (!text) return NextResponse.json({ error: 'Text is required' }, { status: 400 });
  if (text.length > MAX_CHARS) {
    return NextResponse.json({ error: `Text must be ${MAX_CHARS} characters or fewer` }, { status: 400 });
  }

  const bridge = requireAiProxy();
  if (!bridge.ok) return NextResponse.json({ error: bridge.error }, { status: bridge.status });

  const voice = (body.voice ?? 'echo').trim();
  const model = (body.openaiModel ?? 'gpt-4o-mini-tts').trim();
  const call = (withModel: string) =>
    fetch(`${bridge.proxy.baseURL}/audio/speech`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${bridge.proxy.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: withModel, input: text, voice, response_format: 'mp3' }),
    });

  try {
    let res = await call(model);
    // Not every account has gpt-4o-mini-tts enabled.
    if (!res.ok && model === 'gpt-4o-mini-tts') res = await call('tts-1-hd');
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      return NextResponse.json(
        { error: `Backup speech failed (${res.status}): ${detail.slice(0, 300)}` },
        { status: res.status === 402 || res.status === 403 ? res.status : 502 },
      );
    }
    return new NextResponse(await res.arrayBuffer(), {
      status: 200,
      headers: {
        'Content-Type': 'audio/mpeg',
        'Content-Disposition': 'attachment; filename="jarvis-speech.mp3"',
        'Cache-Control': 'no-store',
        'X-Jarvis-Provider': 'openai',
        'X-Jarvis-Voice': voice,
      },
    });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
