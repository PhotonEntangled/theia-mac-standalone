import OpenAI from 'openai';
import { NextResponse } from 'next/server';
import { getAiProxy } from '../../../lib/aiProxy';
import { ALETHEIA_BYOK_MODELS, isForbiddenModel } from '../../../lib/server/models';

const UPSTREAM_FALLBACK = [
  'gpt-6-luna',
  'gpt-6.1-terra',
  'gpt-6.1-sol',
  'gpt-4.1-mini',
];

export async function POST() {
  const ownerMode = process.env.JARVIS_LOCAL_OWNER_MODE === 'true';
  const fallback = ownerMode ? [...ALETHEIA_BYOK_MODELS] : UPSTREAM_FALLBACK;

  try {
    const proxy = getAiProxy();
    if (!proxy) {
      return NextResponse.json({ success: true, models: fallback, source: 'fallback' });
    }

    const client = new OpenAI(proxy);
    const list = await client.models.list();
    const models = list.data
      .map((m) => m.id)
      .filter((id) => {
        if (isForbiddenModel(id)) return false;
        if (/realtime|audio|transcribe|tts|whisper|embed|image|moderation|search/i.test(id)) return false;
        if (ownerMode) return true;
        return /^(gpt-4\.1|gpt-5\.[5-9]|gpt-6)/i.test(id);
      })
      .sort((a, b) => a.localeCompare(b));

    return NextResponse.json({
      success: true,
      models: models.length > 0 ? models : fallback,
      source: models.length > 0 ? (ownerMode ? 'aletheia-byok' : 'openai') : 'fallback',
    });
  } catch {
    return NextResponse.json({ success: true, models: fallback, source: 'fallback' });
  }
}
