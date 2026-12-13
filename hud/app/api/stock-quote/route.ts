import { NextResponse } from 'next/server';
import { getQuotes, RANGES, type Range } from '../../lib/server/marketData';

/**
 * Quotes for stocks, ETFs and indices. `range` (1d, 5d, 1mo, 3mo, 6mo, 1y)
 * adds a price history to each quote. Sources and caching live in marketData.
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const symbols = (searchParams.get('symbols') ?? 'AAPL,TSLA,NVDA,MSFT,AMZN,META,GOOGL')
    .split(',').map((s) => s.trim()).filter(Boolean).slice(0, 14);
  const rawRange = searchParams.get('range') as Range | null;
  const range = rawRange && RANGES.includes(rawRange) ? rawRange : undefined;

  try {
    return NextResponse.json({ quotes: await getQuotes(symbols, range) });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
