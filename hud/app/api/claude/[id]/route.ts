import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DISABLED = { error: 'This route is permanently disabled under Aletheia policy.' };

export async function GET() {
  return NextResponse.json(DISABLED, { status: 403, headers: { 'Cache-Control': 'no-store' } });
}

export async function DELETE() {
  return NextResponse.json(DISABLED, { status: 403, headers: { 'Cache-Control': 'no-store' } });
}
