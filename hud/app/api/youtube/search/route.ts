import { NextResponse } from 'next/server';
import type { YouTubeVideo } from '@/app/lib/youtube';

/**
 * YouTube search without an API key: fetches the public results page and reads
 * the `ytInitialData` blob it embeds. Customers never have to create a Google
 * Cloud project, at the cost of depending on a page format YouTube can change.
 */

const RESULTS_URL = 'https://www.youtube.com/results';
// "Videos" filter, so channels, playlists and Shorts shelves stay out.
const VIDEOS_ONLY = 'EgIQAQ%3D%3D';

type Text = { simpleText?: string; runs?: { text: string }[] } | undefined;

type VideoRenderer = {
  videoId?: string;
  title?: Text;
  ownerText?: Text;
  lengthText?: Text;
  shortViewCountText?: Text;
  viewCountText?: Text;
  publishedTimeText?: Text;
  badges?: { metadataBadgeRenderer?: { style?: string; label?: string } }[];
  thumbnailOverlays?: { thumbnailOverlayTimeStatusRenderer?: { style?: string } }[];
};

function text(t: Text): string {
  return t?.simpleText ?? t?.runs?.map((r) => r.text).join('') ?? '';
}

function collectVideos(node: unknown, out: VideoRenderer[]): void {
  if (Array.isArray(node)) {
    for (const child of node) collectVideos(child, out);
  } else if (node && typeof node === 'object') {
    const record = node as Record<string, unknown>;
    if (record.videoRenderer) {
      out.push(record.videoRenderer as VideoRenderer);
      return;
    }
    for (const child of Object.values(record)) collectVideos(child, out);
  }
}

function isLive(v: VideoRenderer): boolean {
  return (
    !!v.badges?.some((b) => b.metadataBadgeRenderer?.style === 'BADGE_STYLE_TYPE_LIVE_NOW') ||
    !!v.thumbnailOverlays?.some((o) => o.thumbnailOverlayTimeStatusRenderer?.style === 'LIVE')
  );
}

function toVideo(v: VideoRenderer): YouTubeVideo | null {
  if (!v.videoId) return null;
  return {
    id: v.videoId,
    title: text(v.title),
    channel: text(v.ownerText),
    duration: text(v.lengthText) || null,
    views: text(v.shortViewCountText) || text(v.viewCountText) || null,
    published: text(v.publishedTimeText) || null,
    live: isLive(v),
  };
}

export async function GET(request: Request) {
  const q = (new URL(request.url).searchParams.get('q') ?? '').trim();
  if (!q) return NextResponse.json({ error: 'Missing query' }, { status: 400 });

  try {
    const res = await fetch(`${RESULTS_URL}?search_query=${encodeURIComponent(q)}&sp=${VIDEOS_ONLY}`, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      cache: 'no-store',
    });
    if (!res.ok) {
      return NextResponse.json({ error: `YouTube answered HTTP ${res.status}` }, { status: 502 });
    }

    const html = await res.text();
    const match = html.match(/var ytInitialData = (\{[\s\S]*?\});<\/script>/);
    if (!match) {
      return NextResponse.json({ error: 'YouTube changed its results page; search needs an update.' }, { status: 502 });
    }

    const renderers: VideoRenderer[] = [];
    collectVideos(JSON.parse(match[1]), renderers);

    const seen = new Set<string>();
    const videos = renderers
      .map(toVideo)
      .filter((v): v is YouTubeVideo => !!v && !seen.has(v.id) && !!seen.add(v.id));

    return NextResponse.json({ videos });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
