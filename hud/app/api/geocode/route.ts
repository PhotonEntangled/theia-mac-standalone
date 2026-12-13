import { NextResponse } from 'next/server';

/**
 * GET ?q=place → the look-up service's matches, best first (an array).
 *
 * Answers are kept for a day: several widgets ask for the same place when the
 * app opens, and the service allows about one request a second.
 */

const KEEP_MS = 24 * 60 * 60_000;
const MAX_KEPT = 200;
const kept = new Map<string, { at: number; data: unknown }>();

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const q = (searchParams.get('q') ?? '').trim();
  if (!q) return NextResponse.json({ error: 'Missing query' }, { status: 400 });

  const key = q.toLowerCase();
  const hit = kept.get(key);
  if (hit && Date.now() - hit.at < KEEP_MS) return NextResponse.json(hit.data);

  try {
    const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=json&limit=5&addressdetails=1`;
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'JarvisClient/1.0 (personal desktop assistant)',
        Accept: 'application/json',
        'Accept-Language': 'en',
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return NextResponse.json({ error: `Nominatim HTTP ${res.status}` }, { status: 502 });
    const data = await res.json();
    // Only a real answer is kept; "no such place" may be a typo the user is about to fix.
    if (Array.isArray(data) && data.length > 0) {
      if (kept.size >= MAX_KEPT) kept.delete(kept.keys().next().value as string);
      kept.set(key, { at: Date.now(), data });
    }
    return NextResponse.json(data);
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 502 });
  }
}
