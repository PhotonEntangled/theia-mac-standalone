import { NextRequest, NextResponse } from 'next/server';
import { requireAiProxy } from '../../../lib/aiProxy';
import { respond } from '../../../lib/server/models';
import { isProjectId } from '../../../lib/server/projects';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Jarvis's eyes for pictures in a project.
 *
 * The voice conversation is words only, so a picture cannot be put in front
 * of it directly. Instead the pictures are shown to the vision model here and
 * what it sees comes back as words Jarvis can use. The window sends them
 * already decoded and sized (see lib/imagePrep).
 *
 * POST { id, images: [{ path, dataUrl }], question? } → { seen }
 */

const MAX_IMAGES = 6;
const MAX_DATA_URL = 3_000_000;

const EYES =
  'You are describing pictures for an assistant that cannot see them and will act on what you say. ' +
  'For each picture, under its file name, say plainly what it shows: what the thing is, its overall shape and proportions, each distinct part and where it sits, colours and materials, any text or numbers that can be read, and anything in the frame that gives scale. ' +
  'Describe only what is visible. If something cannot be made out, say so instead of guessing. No opinions, no preamble. ' +
  'Up to about 120 words per picture. If a question is asked, answer it first, in one or two sentences, then describe.';

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as { id?: unknown; images?: unknown; question?: unknown } | null;
  if (!body || !isProjectId(body.id)) return NextResponse.json({ error: 'That project does not exist.' }, { status: 404 });

  const images = (Array.isArray(body.images) ? body.images : [])
    .filter((i): i is { path: string; dataUrl: string } =>
      !!i && typeof i.path === 'string' && typeof i.dataUrl === 'string'
      && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(i.dataUrl) && i.dataUrl.length < MAX_DATA_URL)
    .slice(0, MAX_IMAGES);
  if (!images.length) return NextResponse.json({ error: 'There was no picture to look at.' }, { status: 400 });

  const bridge = requireAiProxy();
  if (!bridge.ok) return NextResponse.json({ error: bridge.error }, { status: bridge.status });

  const question = typeof body.question === 'string' ? body.question.trim().slice(0, 500) : '';
  try {
    const { text } = await respond(bridge.proxy, 'vision', {
      instructions: EYES,
      input: [{
        role: 'user',
        content: [
          { type: 'input_text', text: `${question ? `Question: ${question}\n\n` : ''}Pictures, in order: ${images.map((i) => i.path).join(', ')}` },
          ...images.map((i) => ({ type: 'input_image' as const, image_url: i.dataUrl, detail: 'high' as const })),
        ],
      }],
      maxOutputTokens: 1600,
    });
    if (!text.trim()) return NextResponse.json({ error: 'The pictures could not be read.' }, { status: 502 });
    return NextResponse.json({ seen: text.trim() });
  } catch (err) {
    return NextResponse.json({ error: `The pictures could not be read: ${err instanceof Error ? err.message : String(err)}` }, { status: 502 });
  }
}
