import { NextRequest, NextResponse } from 'next/server';
import { execFile } from 'child_process';
import { refuseNonLocal } from '@/app/lib/server/localOnly';

export async function POST(req: NextRequest) {
  // Opens something on this computer: this machine only.
  const refused = refuseNonLocal(req, true);
  if (refused) return refused;
  try {
    const { url } = (await req.json()) as { url?: string };
    let parsed: URL | null = null;
    try {
      parsed = url ? new URL(url) : null;
    } catch {
      parsed = null;
    }
    if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
      return NextResponse.json({ error: 'Invalid or missing URL' }, { status: 400 });
    }

    const href = parsed.toString();

    // Use macOS `open` command to open the URL in the default system browser.
    // This works from the server-side Node.js process even inside Electron.
    // No shell: the URL is one argument, so $(...) or backticks in it are not run.
    await new Promise<void>((resolve, reject) => {
      execFile('open', [href], { timeout: 5000 }, (err) => {
        if (err) reject(err);
        else resolve();
      });
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}
