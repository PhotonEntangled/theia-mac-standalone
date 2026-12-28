import { NextRequest, NextResponse } from 'next/server';
import { exchangeYouTubeCode } from '@/app/lib/server/youtubeAuth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function renderResultHtml(ok: boolean, message: string): string {
  const safeMsg = message.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c] || c));
  return `<!doctype html>
<html>
<head><meta charset="utf-8"><title>THEIA YouTube OAuth</title></head>
<body style="background:#0a0e14;color:#e6edf3;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;">
  <div style="max-width:420px;padding:24px;border:1px solid rgba(255,255,255,0.14);border-radius:12px;background:#111824;text-align:center;">
    <h2 style="margin:0 0 8px;color:${ok ? '#34d399' : '#f87171'};">${ok ? 'YouTube Connected' : 'YouTube OAuth Failed'}</h2>
    <p style="margin:0 0 16px;font-size:14px;color:#9fb0c3;">${safeMsg}</p>
    <p style="margin:0;font-size:12px;color:#64748b;">You can close this window and return to THEIA.</p>
  </div>
  <script>
    try {
      if (window.opener) {
        window.opener.postMessage({ type: 'theia:youtube-oauth-done', ok: ${ok ? 'true' : 'false'} }, '*');
      }
      if (${ok ? 'true' : 'false'}) {
        setTimeout(() => { window.close(); }, 900);
      }
    } catch {}
  </script>
</body>
</html>`;
}

export async function GET(req: NextRequest) {
  const errParam = req.nextUrl.searchParams.get('error');
  const code = req.nextUrl.searchParams.get('code');
  if (errParam) {
    return new NextResponse(renderResultHtml(false, `Google returned: ${errParam}`), {
      status: 400,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  }
  if (!code) {
    return new NextResponse(renderResultHtml(false, 'Missing authorization code.'), {
      status: 400,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  }
  try {
    await exchangeYouTubeCode(code);
    return new NextResponse(renderResultHtml(true, 'Read-only YouTube access granted and saved locally.'), {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  } catch (err) {
    return new NextResponse(renderResultHtml(false, err instanceof Error ? err.message : String(err)), {
      status: 500,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  }
}
