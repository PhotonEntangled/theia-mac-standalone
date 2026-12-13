import { NextResponse } from 'next/server';
import { isIpv4, isMakeraCommand, sendMakeraCommand } from '../../../lib/server/makera';

export const runtime = 'nodejs';
export const maxDuration = 20;

/** Sends one accessory or status command to a mill, then closes the connection. */
export async function POST(request: Request) {
  const body = await request.json().catch(() => null) as { ip?: unknown; port?: unknown; command?: unknown } | null;
  const ip = typeof body?.ip === 'string' ? body.ip.trim() : '';
  const command = typeof body?.command === 'string' ? body.command.trim() : '';
  const port = typeof body?.port === 'number' ? body.port : 2222;
  if (!isIpv4(ip)) {
    return NextResponse.json({ error: 'That address is not a machine IP.' }, { status: 400 });
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return NextResponse.json({ error: 'That port is not a machine port.' }, { status: 400 });
  }
  if (!isMakeraCommand(command)) {
    return NextResponse.json({ error: 'That command is not available.' }, { status: 400 });
  }
  try {
    const result = await sendMakeraCommand(ip, port, command);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'The machine did not answer.';
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
