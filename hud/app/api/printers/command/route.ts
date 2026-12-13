import { NextRequest, NextResponse } from 'next/server';
import { commandPrinter } from '@/app/lib/printers';
import type { PrinterCommand } from '@/app/lib/printers/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const COMMANDS: PrinterCommand[] = ['pause', 'resume', 'stop'];

export async function POST(req: NextRequest) {
  const { id, command } = (await req.json().catch(() => ({}))) as { id?: string; command?: string };
  if (!id || !COMMANDS.includes(command as PrinterCommand)) {
    return NextResponse.json({ error: 'A printer and one of pause, resume or stop are needed.' }, { status: 400 });
  }
  try {
    await commandPrinter(id, command as PrinterCommand);
    return NextResponse.json({ success: true });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }
}
