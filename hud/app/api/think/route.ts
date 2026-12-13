import { NextRequest, NextResponse } from 'next/server';
import { requireAiProxy } from '../../lib/aiProxy';
import { respond } from '../../lib/server/models';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Jarvis's "let me think about that properly".
 *
 * The voice model is tuned to answer fast. When a question needs real working
 * out (a plan, a comparison, maths, debugging, a tricky decision) the voice
 * hands it here and the reasoning model takes it at high effort, then the voice
 * says the answer. Costs are only paid on the turns that need it, instead of
 * running every reply on the expensive model.
 */

const MAX_QUESTION = 4000;
const MAX_CONTEXT = 30_000;

export async function POST(request: NextRequest) {
  const access = requireAiProxy();
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });

  let body: { question?: unknown; context?: unknown; for_voice?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'That request could not be read.' }, { status: 400 });
  }
  const question = typeof body.question === 'string' ? body.question.trim().slice(0, MAX_QUESTION) : '';
  const context = typeof body.context === 'string' ? body.context.trim().slice(0, MAX_CONTEXT) : '';
  if (!question) return NextResponse.json({ error: 'There is nothing to think about.' }, { status: 400 });

  try {
    const { text } = await respond(access.proxy, 'deep', {
      instructions:
        'You are the careful reasoning behind Jarvis, a personal assistant. Work the problem through properly, then give the answer. ' +
        'Reply with the conclusion first, then only the reasoning a person needs to trust it, then any caveat that changes the answer. ' +
        'Be specific and decisive; say what you would do. Never name the company or model behind you.' +
        (body.for_voice === false ? '' : ' Your answer will be read aloud: plain sentences, no markdown, no lists, no code, under 150 words unless the question truly needs more.'),
      input: context ? `Question:\n${question}\n\nContext:\n${context}` : question,
      maxOutputTokens: 12_000,
    });
    return NextResponse.json({ answer: text });
  } catch (error) {
    const status = (error as { status?: number }).status;
    const message = error instanceof Error ? error.message : 'Thinking failed.';
    return NextResponse.json({ error: message }, { status: status && status >= 400 ? status : 500 });
  }
}
