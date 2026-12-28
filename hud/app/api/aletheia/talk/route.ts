import { NextRequest, NextResponse } from 'next/server';

const DEFAULT_ORIGIN = 'http://127.0.0.1:30190';

function aletheiaOrigin(): string {
  const explicit = process.env.ALETHEIA_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  const proxy = process.env.JARVIS_AI_PROXY?.trim();
  if (proxy) return proxy.replace(/\/api\/aletheia(?:\/v1)?\/?$/i, '').replace(/\/+$/, '');
  return DEFAULT_ORIGIN;
}

function authHeaders(json = false): Record<string, string> {
  const token = process.env.ALETHEIA_AUTH_TOKEN?.trim() || process.env.JARVIS_AI_PROXY_SECRET?.trim();
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (json) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

export async function GET(req: NextRequest) {
  const sessionKey = req.nextUrl.searchParams.get('sessionKey')?.trim() || 'agent:main:main';
  try {
    const res = await fetch(
      `${aletheiaOrigin()}/api/aletheia/talk/history?sessionKey=${encodeURIComponent(sessionKey)}`,
      {
        headers: authHeaders(),
        cache: 'no-store',
        signal: AbortSignal.timeout(12_000),
      },
    );
    const data = await res.json().catch(() => ({ ok: false, messages: [] }));
    return NextResponse.json(data, { status: res.status });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Talk history unreachable', messages: [] },
      { status: 502 },
    );
  }
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const action = String(body.action || 'talk').trim();

  let targetPath = '/api/aletheia/talk';
  let payload: Record<string, unknown> = body;
  if (action === 'compact') {
    targetPath = '/api/aletheia/talk/compact';
    payload = { sessionKey: body.sessionKey || 'agent:main:main' };
  } else if (action === 'distill') {
    targetPath = '/api/aletheia/memory/distill';
    payload = {
      sessionKey: body.sessionKey || 'agent:main:main',
      title: body.title || 'Desktop Session Memory',
      text: body.text || '',
    };
  } else if (action === 'rollback') {
    targetPath = '/api/aletheia/talk/rollback';
    payload = {
      sessionKey: body.sessionKey || 'agent:main:main',
      ...(typeof body.messageId === 'string' && body.messageId.trim() ? { messageId: body.messageId.trim() } : {}),
      ...(typeof body.messageIndex === 'number' ? { messageIndex: body.messageIndex } : {}),
      ...(typeof body.userMessageIndex === 'number' ? { userMessageIndex: body.userMessageIndex } : {}),
    };
  } else if (action === 'abort') {
    targetPath = '/api/aletheia/talk/abort';
    payload = { sessionKey: body.sessionKey || 'agent:main:main' };
  } else if (action === 'handoff') {
    targetPath = '/api/aletheia/talk/handoff';
    payload = {
      sourceSessionKey: body.sourceSessionKey || body.sessionKey,
      targetSessionKey: body.targetSessionKey || 'agent:main:main',
    };
  } else {
    const rawImages = Array.isArray(body.images)
      ? body.images.filter((u): u is string => typeof u === 'string' && u.startsWith('data:image/'))
      : [];
    const rawAttachments = Array.isArray(body.attachments) ? body.attachments : [];
    const synthesizedAttachments =
      rawAttachments.length > 0
        ? rawAttachments
        : rawImages.map((dataUrl, idx) => {
            const mimeMatch = /^data:(image\/[a-z0-9.+-]+);/i.exec(dataUrl);
            const mimeType = mimeMatch?.[1]?.toLowerCase() || 'image/jpeg';
            const ext = mimeType.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'jpg';
            return {
              name: `attached-image-${idx + 1}.${ext}`,
              mimeType,
              sizeBytes: dataUrl.length,
              savedPath: 'inline-data-url',
              imageDataUrl: dataUrl,
            };
          });
    payload = {
      message: body.message,
      ...(synthesizedAttachments.length > 0 ? { attachments: synthesizedAttachments } : {}),
      ...(rawImages.length > 0 ? { images: rawImages } : {}),
      ...(typeof body.model === 'string' && body.model.trim() ? { model: body.model.trim() } : {}),
      mode: body.mode || 'auto',
      sessionKey: body.sessionKey || 'agent:main:main',
      async: body.async !== false,
      stream: false,
    };
  }

  try {
    const res = await fetch(`${aletheiaOrigin()}${targetPath}`, {
      method: 'POST',
      headers: authHeaders(true),
      body: JSON.stringify(payload),
      cache: 'no-store',
      signal: AbortSignal.timeout(600_000),
    });
    const data = await res.json().catch(() => ({ ok: false }));
    return NextResponse.json(data, { status: res.status });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Server talk request failed' },
      { status: 502 },
    );
  }
}
