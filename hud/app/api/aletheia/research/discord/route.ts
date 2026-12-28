import fs from 'fs';
import os from 'os';
import path from 'path';
import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DEFAULT_ORIGIN = 'http://127.0.0.1:30190';
const CAPTURES_DIR = path.resolve(path.join(os.homedir(), '.aletheia', 'computer-use-captures'));
const LOCAL_DISCORD_DIR = path.join(
  process.env.ALETHEIA_VAULT_DIR?.trim() || 'C:\\Projects\\Aletheia Nexus\\THEIA-Vault',
  'Sources',
  'discord',
);

function resolveSafeCaptureFile(captureFile?: string, fromLatestCapture?: boolean): { text?: string; error?: string; status?: number } {
  if (typeof captureFile === 'string' && captureFile.trim()) {
    const raw = captureFile.trim();
    const candidate = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(CAPTURES_DIR, raw);
    const prefix = CAPTURES_DIR.endsWith(path.sep) ? CAPTURES_DIR : `${CAPTURES_DIR}${path.sep}`;
    if (!candidate.startsWith(prefix) || path.extname(candidate).toLowerCase() !== '.txt') {
      return { error: 'captureFile must be a .txt file inside ~/.aletheia/computer-use-captures.', status: 400 };
    }
    if (!fs.existsSync(candidate)) {
      return { error: `Capture file not found: ${path.basename(candidate)}`, status: 404 };
    }
    return { text: fs.readFileSync(candidate, 'utf-8') };
  }

  if (fromLatestCapture) {
    if (!fs.existsSync(CAPTURES_DIR)) {
      return { error: 'No computer-use captures directory found yet.', status: 404 };
    }
    const files = fs
      .readdirSync(CAPTURES_DIR)
      .filter((name) => /^capture-.*\.txt$/i.test(name))
      .map((name) => {
        const full = path.join(CAPTURES_DIR, name);
        return { full, mtimeMs: fs.statSync(full).mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    if (files.length === 0) {
      return { error: 'No capture-*.txt files found in ~/.aletheia/computer-use-captures.', status: 404 };
    }
    return { text: fs.readFileSync(files[0]!.full, 'utf-8') };
  }

  return {};
}

function spineOrigin(): string {
  const explicit = process.env.ALETHEIA_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  const proxy = process.env.JARVIS_AI_PROXY?.trim();
  if (proxy) return proxy.replace(/\/api\/aletheia(?:\/v1)?\/?$/i, '').replace(/\/+$/, '');
  return DEFAULT_ORIGIN;
}

function authHeaders(): Record<string, string> {
  const token = process.env.ALETHEIA_AUTH_TOKEN?.trim() || process.env.JARVIS_AI_PROXY_SECRET?.trim();
  const h: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

export async function GET() {
  try {
    const res = await fetch(`${spineOrigin()}/api/aletheia/research/discord/channels`, {
      headers: authHeaders(),
      cache: 'no-store',
      signal: AbortSignal.timeout(6000),
    });
    const data = await res.json();
    return NextResponse.json(data, { status: res.ok ? 200 : res.status });
  } catch (err) {
    return NextResponse.json(
      { ok: false, discord: { configured: false, connected: false }, channels: [], error: err instanceof Error ? err.message : String(err) },
      { status: 502 },
    );
  }
}

export async function POST(req: NextRequest) {
  let body: {
    action?: 'sync' | 'import';
    guildId?: string;
    channelId?: string;
    channelName?: string;
    limit?: number;
    text?: unknown;
    topic?: string;
    compileDirective?: boolean;
    captureFile?: string;
    fromLatestCapture?: boolean;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON request.' }, { status: 400 });
  }

  const forwardBody: Record<string, unknown> = { ...body };
  if (body.action !== 'sync') {
    const rawText = typeof body.text === 'string' ? body.text : '';
    const shouldLoadCapture = Boolean(body.captureFile?.trim() || body.fromLatestCapture || !rawText.trim());
    if (shouldLoadCapture && (body.captureFile?.trim() || body.fromLatestCapture || body.text === undefined || !rawText.trim())) {
      const loaded = resolveSafeCaptureFile(body.captureFile, body.fromLatestCapture || !rawText.trim());
      if (loaded.error) {
        return NextResponse.json({ ok: false, error: loaded.error }, { status: loaded.status ?? 400 });
      }
      if (typeof loaded.text === 'string') {
        forwardBody.text = loaded.text;
      }
    }
    delete forwardBody.captureFile;
    delete forwardBody.fromLatestCapture;
  }

  const endpoint =
    body.action === 'sync'
      ? `${spineOrigin()}/api/aletheia/research/discord/sync`
      : `${spineOrigin()}/api/aletheia/research/discord/import`;

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(forwardBody),
      signal: AbortSignal.timeout(90_000),
    });
    const data = (await res.json()) as {
      ok?: boolean;
      directive?: { fileName?: string; markdown?: string; directivePath?: string } | null;
      [k: string]: unknown;
    };

    // Mirror compiled AI_PROPOSED directive locally into THEIA-Vault/Sources/discord/
    if (res.ok && data.directive?.fileName && data.directive?.markdown) {
      try {
        fs.mkdirSync(LOCAL_DISCORD_DIR, { recursive: true });
        fs.writeFileSync(path.join(LOCAL_DISCORD_DIR, data.directive.fileName), data.directive.markdown, 'utf-8');
      } catch {
        // non-fatal
      }
    }

    return NextResponse.json(data, { status: res.status });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 502 },
    );
  }
}
