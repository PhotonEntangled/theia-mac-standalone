import { NextRequest, NextResponse } from 'next/server';
import { requireAiProxy } from '../../lib/aiProxy';
import { safeFetch } from '../../lib/server/webFetch';
import { webLookup } from '../../lib/server/webLookup';

/**
 * Data for code-built widgets.
 *  - fetch:  read any public URL server-side (no CORS limits), as JSON or text.
 *  - lookup: answer a question with live web data, as JSON.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json() as { mode?: string; url?: string; as?: string; query?: string; fields?: string };

    if (body.mode === 'fetch') {
      if (!body.url) return NextResponse.json({ error: 'url is required.' }, { status: 400 });
      const page = await safeFetch(body.url);
      if (body.as === 'json' || (body.as !== 'text' && /json/i.test(page.contentType))) {
        try {
          return NextResponse.json({ status: page.status, url: page.url, data: JSON.parse(page.body) });
        } catch {
          if (body.as === 'json') return NextResponse.json({ error: `${page.url} did not return JSON (HTTP ${page.status}).` }, { status: 502 });
        }
      }
      return NextResponse.json({ status: page.status, url: page.url, contentType: page.contentType, text: page.body, truncated: page.truncated });
    }

    if (body.mode === 'lookup') {
      const query = (body.query ?? '').trim().slice(0, 500);
      if (!query) return NextResponse.json({ error: 'query is required.' }, { status: 400 });
      const bridge = requireAiProxy();
      if (!bridge.ok) return NextResponse.json({ error: bridge.error }, { status: bridge.status });
      return NextResponse.json(await webLookup(bridge.proxy, query, body.fields?.slice(0, 600)));
    }

    return NextResponse.json({ error: 'mode must be fetch or lookup.' }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
