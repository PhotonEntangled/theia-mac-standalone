import { NextRequest, NextResponse } from 'next/server';
import OpenAI from 'openai';
import { toFile } from 'openai';
import { requireAiProxy } from '../../lib/aiProxy';
import { IMAGE_MODELS, isModelRefusal, respond } from '../../lib/server/models';

/**
 * Makes or edits an image.
 *
 * Everyday requests go to the fast image model at low quality, which is quick
 * and costs a few cents. Asking for more detail moves to the detailed model.
 * With a reference image the request becomes an edit, which keeps the subject
 * and composition and changes what was asked.
 *
 * "transparent" renders on a transparent background (stickers, logos, icons).
 */

const SIZES = new Set(['1024x1024', '1536x1024', '1024x1536']);
const QUALITIES = new Set(['low', 'medium', 'high']);
type Size = '1024x1024' | '1536x1024' | '1024x1536';
type Quality = 'low' | 'medium' | 'high';

async function optimizePrompt(proxy: { baseURL: string; apiKey: string }, prompt: string, hasReference: boolean) {
  try {
    const { text, model } = await respond(proxy, 'quick', {
      instructions:
        'Rewrite the user image request into a concise, production-ready prompt for an image generation model. ' +
        'Keep the user intent exactly. Be specific about subject, composition, environment, style, lighting, and constraints. ' +
        'If a reference image is available, include "preserve key visual identity and composition cues from the reference image" as a constraint. ' +
        'Return strict JSON only with keys: optimized_prompt, short_title (2-6 words).',
      input: `User request: ${prompt}\nReference image present: ${hasReference ? 'yes' : 'no'}`,
      json: true,
      maxOutputTokens: 600,
    });
    const parsed = JSON.parse(text) as { optimized_prompt?: string; short_title?: string };
    const optimized = parsed.optimized_prompt?.trim();
    if (optimized) return { optimizedPrompt: optimized, shortTitle: parsed.short_title?.trim() || null, modelUsed: model };
  } catch {
    // Fall through to the original prompt.
  }
  return { optimizedPrompt: prompt, shortTitle: null as string | null, modelUsed: null as string | null };
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { prompt, size, quality, referenceImageBase64, enhancePrompt, transparent } = body as {
      prompt?: string;
      size?: string;
      quality?: string;
      referenceImageBase64?: string;
      enhancePrompt?: boolean;
      transparent?: boolean;
    };

    if (!prompt?.trim()) {
      return NextResponse.json({ error: 'Missing prompt' }, { status: 400 });
    }

    const bridge = requireAiProxy();
    if (!bridge.ok) {
      return NextResponse.json({ error: bridge.error }, { status: bridge.status });
    }

    const imageSize = (size && SIZES.has(size) ? size : '1024x1024') as Size;
    // "auto" used to mean the slow high tier. A normal request renders at low.
    const imageQuality = (quality && QUALITIES.has(quality) ? quality : 'low') as Quality;
    const primary = imageQuality === 'high' ? IMAGE_MODELS.best : IMAGE_MODELS.fast;

    const client = new OpenAI(bridge.proxy);
    const normalizedRef = referenceImageBase64?.trim();
    const optimized = enhancePrompt === true
      ? await optimizePrompt(bridge.proxy, prompt.trim(), !!normalizedRef)
      : { optimizedPrompt: prompt.trim(), shortTitle: null, modelUsed: null };
    const finalPrompt = optimized.optimizedPrompt;

    const extras = transparent === true ? { background: 'transparent' as const, output_format: 'png' as const } : {};

    const render = async (model: string) => {
      if (normalizedRef) {
        const base64Payload = normalizedRef.includes(',') ? normalizedRef.split(',')[1] : normalizedRef;
        const imageFile = await toFile(Buffer.from(base64Payload, 'base64'), 'reference.png', { type: 'image/png' });
        return client.images.edit({ model, image: imageFile, prompt: finalPrompt, n: 1, size: imageSize, quality: imageQuality, ...extras });
      }
      return client.images.generate({ model, prompt: finalPrompt, n: 1, size: imageSize, quality: imageQuality, ...extras });
    };

    let response;
    let modelUsed = primary;
    try {
      response = await render(primary);
    } catch (error) {
      if (!isModelRefusal(error)) throw error;
      console.warn(`[image] ${primary} refused; using ${IMAGE_MODELS.fallback}.`, (error as Error).message);
      modelUsed = IMAGE_MODELS.fallback;
      response = await render(IMAGE_MODELS.fallback);
    }

    const imageData = response.data?.[0]?.b64_json;
    if (!imageData) {
      return NextResponse.json({ error: 'No image returned' }, { status: 500 });
    }

    return NextResponse.json({
      imageBase64: imageData,
      optimizedPrompt: finalPrompt,
      optimizedTitle: optimized.shortTitle,
      optimizerModel: optimized.modelUsed,
      imageModel: modelUsed,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
