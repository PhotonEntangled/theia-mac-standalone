import { NextRequest, NextResponse } from 'next/server';
import { getAiProxy } from '@/app/lib/aiProxy';
import { presentFast, presentSlow, type PresentRequest, type PresentResolved } from '@/app/lib/server/present';

/**
 * POST /api/present
 *   {phase: "fast", topic, kind?, symbols?}
 *     → {deckTitle, summary, panels, resolved}: the panels that are ready in a
 *       second or two (overview, pictures, diagrams; or chart, news, indices).
 *   {phase: "slow", resolved}
 *     → {panels}: the ones that take research (key facts, manual, videos,
 *       news; or the market outlook). `resolved` is what the fast call returned.
 *
 * Everything here reads public sources. The slow half uses the signed-in
 * account's AI for one web lookup; without an account those panels are skipped
 * and the rest still appear.
 */

export const dynamic = 'force-dynamic';

const KINDS = new Set(['auto', 'general', 'tech', 'market']);

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: 'Send JSON.' }, { status: 400 });
  }

  try {
    if (body.phase === 'slow') {
      const r = (body.resolved ?? {}) as Record<string, unknown>;
      const title = typeof r.title === 'string' ? r.title.trim() : '';
      if (!title) return NextResponse.json({ error: 'resolved.title is required.' }, { status: 400 });
      const resolved: PresentResolved = { recipe: r.recipe === 'market' ? 'market' : 'topic', title, tech: r.tech === true };
      const origin = `http://127.0.0.1:${process.env.PORT || 3000}`;
      const panels = await presentSlow(resolved, getAiProxy(), origin);
      return NextResponse.json({ panels });
    }

    const topic = typeof body.topic === 'string' ? body.topic.trim().slice(0, 200) : '';
    if (!topic) return NextResponse.json({ error: 'topic is required.' }, { status: 400 });
    const request: PresentRequest = {
      topic,
      kind: typeof body.kind === 'string' && KINDS.has(body.kind) ? (body.kind as PresentRequest['kind']) : 'auto',
      symbols: Array.isArray(body.symbols) ? body.symbols.filter((s): s is string => typeof s === 'string').slice(0, 3) : undefined,
    };
    return NextResponse.json(await presentFast(request));
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
