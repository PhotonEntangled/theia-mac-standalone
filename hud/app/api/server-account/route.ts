import { NextRequest, NextResponse } from 'next/server';
import { accountStatus, linkAccount, unlinkAccount } from '@/app/lib/server/speakers/account';
import { fromDesktopApp } from '@/app/lib/server/speakers/bridgeAuth';
import { getHub } from '@/app/lib/server/speakers/hub';

export const dynamic = 'force-dynamic';

/** Whether the server has its own sign-in, which standalone speakers need. */
export async function GET() {
  return NextResponse.json(accountStatus());
}

/** A session the desktop app obtained from a sign-in made for the server. */
export async function POST(request: NextRequest) {
  if (!fromDesktopApp(request)) return NextResponse.json({ ok: false }, { status: 403 });
  const body = (await request.json().catch(() => null)) as Parameters<typeof linkAccount>[0] | null;
  if (
    !body?.accessToken || !body.refreshToken || !body.user?.id || !body.user.email ||
    !body.webOrigin || !body.supabaseUrl || !body.supabaseKey
  ) {
    return NextResponse.json({ ok: false, error: 'Incomplete session.' }, { status: 400 });
  }
  linkAccount(body);
  getHub().broadcast();
  return NextResponse.json({ ok: true });
}

export async function DELETE() {
  unlinkAccount();
  getHub().broadcast();
  return NextResponse.json({ ok: true });
}
