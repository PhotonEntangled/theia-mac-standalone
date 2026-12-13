import { NextRequest, NextResponse } from 'next/server';
import { searchWeb } from '@/app/lib/server/webSearch';

export async function POST(req: NextRequest) {
  const { query } = await req.json();
  if (!query) return NextResponse.json({ error: 'No query provided.' }, { status: 400 });

  try {
    const { results, tried } = await searchWeb(String(query), 8);
    if (results.length === 0) {
      return NextResponse.json({ error: `Every search source came back empty (${tried.join('; ')}).` }, { status: 502 });
    }
    return NextResponse.json({ results });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
