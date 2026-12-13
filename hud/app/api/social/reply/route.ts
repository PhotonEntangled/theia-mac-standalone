import OpenAI from 'openai';
import { NextRequest, NextResponse } from 'next/server';
import { requireAiProxy } from '../../../lib/aiProxy';
import { isForbiddenModel, MODELS } from '../../../lib/server/models';

const DEFAULT_MODEL = MODELS.writing.id;

/** Newer models reason first and set their own sampling; they take an effort instead of a temperature. */
const reasons = (model: string) => /^(gpt-5|gpt-6|o[0-9])/i.test(model);

export async function POST(req: NextRequest) {
  try {
    const body = await req.json() as {
      model?: string;
      persona?: string;
      platform?: string;
      comment?: string;
      author?: string;
    };

    const bridge = requireAiProxy();
    if (!bridge.ok) {
      return NextResponse.json({ success: false, error: bridge.error }, { status: bridge.status });
    }

    const comment = (body.comment ?? '').trim();
    if (!comment) {
      return NextResponse.json({ success: false, error: 'Missing comment' }, { status: 400 });
    }

    const requestedModel = (body.model ?? DEFAULT_MODEL).trim() || DEFAULT_MODEL;
    if (isForbiddenModel(requestedModel)) {
      return NextResponse.json(
        { success: false, error: `Model "${requestedModel}" is blocked by Aletheia policy.` },
        { status: 403 },
      );
    }
    const model = requestedModel;
    const platform = body.platform ?? 'social';
    const author = body.author?.trim() || 'viewer';
    const persona = (body.persona ?? '').trim() ||
      'You are a friendly creator replying to comments on social media. Keep replies short, natural, and on-brand. Never be rude.';

    const client = new OpenAI(bridge.proxy);
    const completion = await client.chat.completions.create({
      model,
      ...(reasons(model) ? { reasoning_effort: 'low' as const } : { temperature: 0.85 }),
      max_completion_tokens: 180,
      messages: [
        {
          role: 'system',
          content:
            `${persona}\n\n` +
            `Platform: ${platform}. You are the post/reel creator replying in-thread. ` +
            `Follow the instructions above exactly. No quotation marks around the whole reply.`,
        },
        {
          role: 'user',
          content: `Comment from @${author}:\n${comment}`,
        },
      ],
    });

    const reply = completion.choices[0]?.message?.content?.trim() ?? '';
    if (!reply) {
      return NextResponse.json({ success: false, error: 'Model returned an empty reply' }, { status: 502 });
    }

    return NextResponse.json({ success: true, reply, model });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Reply generation failed';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
