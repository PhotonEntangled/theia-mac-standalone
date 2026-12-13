import { NextRequest, NextResponse } from 'next/server';
import OpenAI from 'openai';
import { toFile } from 'openai';
import { requireAiProxy } from '../../lib/aiProxy';
import { IMAGE_MODELS, isModelRefusal } from '../../lib/server/models';

export async function POST(req: NextRequest) {
  try {
    const { imageBase64 } = await req.json();

    if (!imageBase64) return NextResponse.json({ error: 'Missing image' }, { status: 400 });

    const bridge = requireAiProxy();
    if (!bridge.ok) {
      return NextResponse.json({ error: bridge.error }, { status: bridge.status });
    }

    const client = new OpenAI(bridge.proxy);

    // Convert base64 → File object for the Image edit API
    const imageBuffer = Buffer.from(imageBase64, 'base64');
    const imageFile = await toFile(imageBuffer, 'capture.png', { type: 'image/png' });

    // An edit, not a fresh image: it keeps the subject and framing of the capture.
    const edit = (model: string) => client.images.edit({
      model,
      image: imageFile,
      prompt:
        'Apply an X-ray visual effect to this exact image. Keep the identical subject, framing, and composition. Render it as a realistic X-ray scan: black background, glowing blue-white translucent internals, visible bones, anatomy, or internal components depending on the subject. Do not change or replace the subject.',
      n: 1,
      size: '1024x1024',
      quality: 'medium',
    });
    let response;
    try {
      response = await edit(IMAGE_MODELS.fast);
    } catch (error) {
      if (!isModelRefusal(error)) throw error;
      response = await edit(IMAGE_MODELS.fallback);
    }

    const imageData = response.data?.[0]?.b64_json;
    if (!imageData) {
      return NextResponse.json({ error: 'No image returned' }, { status: 500 });
    }

    return NextResponse.json({ imageBase64: imageData });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
