import { NextRequest, NextResponse } from 'next/server';
import {
  buildYouTubeOAuthUrl,
  clearStoredYouTubeTokens,
  getYouTubeAuthStatus,
} from '@/app/lib/server/youtubeAuth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const action = req.nextUrl.searchParams.get('action');
  if (action === 'start') {
    try {
      const authUrl = buildYouTubeOAuthUrl();
      return NextResponse.redirect(authUrl);
    } catch (err) {
      return NextResponse.json(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        { status: 400 },
      );
    }
  }
  return NextResponse.json({ ok: true, ...getYouTubeAuthStatus() }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function DELETE() {
  clearStoredYouTubeTokens();
  return NextResponse.json({ ok: true, ...getYouTubeAuthStatus() });
}
