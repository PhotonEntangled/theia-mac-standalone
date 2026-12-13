import { NextRequest, NextResponse } from 'next/server';
import { requireAiProxy } from '../../../lib/aiProxy';
import { respond } from '../../../lib/server/models';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Names a typed conversation from how it started: a short summary for the list on the Message page. */
export async function POST(request: NextRequest) {
  const access = requireAiProxy();
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });

  const body = (await request.json().catch(() => null)) as { user?: unknown; jarvis?: unknown } | null;
  const user = typeof body?.user === 'string' ? body.user.slice(0, 1500) : '';
  const jarvis = typeof body?.jarvis === 'string' ? body.jarvis.slice(0, 1500) : '';
  if (!user.trim()) return NextResponse.json({ error: 'There is nothing to name.' }, { status: 400 });

  try {
    const { text } = await respond(access.proxy, 'quick', {
      instructions:
        'Name this conversation for a list of past conversations. Reply with the title only: 2 to 5 words that say what it is about, ' +
        'in the language the user wrote in, capitalised like a sentence, no quotes, no full stop, no emoji. Name the subject, not the act of asking.',
      input: `The user wrote:\n${user}\n\nThe assistant replied:\n${jarvis || '(no reply yet)'}`,
      maxOutputTokens: 40,
    });
    const title = text.split('\n')[0].replace(/^["'“”‘’\s]+|["'“”‘’.\s]+$/g, '').slice(0, 60);
    return NextResponse.json({ title });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Could not name it.' }, { status: 502 });
  }
}
