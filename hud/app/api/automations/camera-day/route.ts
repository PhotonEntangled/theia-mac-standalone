import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * A camera automation may run once per local day. The first Jarvis screen to
 * ask wins; every later motion that day is ignored.
 */

type Ledger = Record<string, string>;

function ledgerPath(): string {
  const base = process.env.JARVIS_DATA_DIR || process.cwd();
  return path.join(base, 'jarvis-camera-automation-day.json');
}

function localDay(now = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

function readLedger(): Ledger {
  try {
    const parsed = JSON.parse(fs.readFileSync(ledgerPath(), 'utf8')) as Ledger;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ run: false });
  }
  const ruleId = body && typeof body === 'object' ? (body as { ruleId?: unknown }).ruleId : '';
  if (typeof ruleId !== 'string' || !ruleId.trim()) {
    return NextResponse.json({ run: false });
  }
  const today = localDay();
  const ledger = readLedger();
  if (ledger[ruleId] === today) return NextResponse.json({ run: false });
  ledger[ruleId] = today;
  const file = ledgerPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(ledger, null, 2));
  return NextResponse.json({ run: true });
}
