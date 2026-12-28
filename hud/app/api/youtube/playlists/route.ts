import { NextRequest, NextResponse } from 'next/server';
import {
  formatViewCount,
  getYouTubeAuthStatus,
  indexIngestedYouTubeVideos,
  parseIsoDuration,
  youtubeApiGet,
} from '@/app/lib/server/youtubeAuth';
import type { YouTubeVideo } from '@/app/lib/youtube';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface PlaylistItemRaw {
  id: string;
  snippet?: {
    title?: string;
    description?: string;
    publishedAt?: string;
    videoOwnerChannelTitle?: string;
    channelTitle?: string;
    resourceId?: { videoId?: string };
  };
  contentDetails?: { videoId?: string; videoPublishedAt?: string };
}

interface VideoDetailsRaw {
  id: string;
  contentDetails?: { duration?: string };
  statistics?: { viewCount?: string };
  snippet?: { liveBroadcastContent?: string; channelTitle?: string };
}

export async function GET(req: NextRequest) {
  const action = req.nextUrl.searchParams.get('action') || 'items';
  const status = getYouTubeAuthStatus();
  const ingestedMap = indexIngestedYouTubeVideos();

  try {
    if (action === 'list') {
      if (!status.connected) {
        return NextResponse.json({
          ok: true,
          connected: false,
          playlists: [],
          researchPlaylist: null,
        });
      }
      const data = await youtubeApiGet<{
        items?: Array<{
          id: string;
          snippet?: { title?: string; description?: string; thumbnails?: { medium?: { url?: string } } };
          contentDetails?: { itemCount?: number };
        }>;
      }>('playlists', {
        part: 'snippet,contentDetails',
        mine: 'true',
        maxResults: 50,
      }, { requireOAuth: true });

      const playlists = (data.items ?? []).map((p) => ({
        id: p.id,
        title: p.snippet?.title || 'Untitled Playlist',
        itemCount: p.contentDetails?.itemCount ?? 0,
        thumbnail: p.snippet?.thumbnails?.medium?.url || '',
      }));

      const pinnedId = status.researchPlaylistId;
      const researchPlaylist =
        (pinnedId ? playlists.find((p) => p.id === pinnedId) : null) ??
        playlists.find((p) => p.title.trim().toLowerCase() === 'research') ??
        playlists.find((p) => p.title.toLowerCase().includes('research')) ??
        null;

      return NextResponse.json({ ok: true, connected: true, playlists, researchPlaylist });
    }

    if (action === 'subscriptions') {
      const data = await youtubeApiGet<{
        items?: Array<{
          snippet?: { title?: string; resourceId?: { channelId?: string }; thumbnails?: { default?: { url?: string } } };
        }>;
      }>('subscriptions', {
        part: 'snippet',
        mine: 'true',
        maxResults: 30,
        order: 'alphabetical',
      }, { requireOAuth: true });
      const subscriptions = (data.items ?? []).map((s) => ({
        channelId: s.snippet?.resourceId?.channelId || '',
        title: s.snippet?.title || '',
        thumbnail: s.snippet?.thumbnails?.default?.url || '',
      })).filter((s) => s.channelId);
      return NextResponse.json({ ok: true, subscriptions });
    }

    // Default: fetch items for a playlistId (or auto-resolve "Research" playlist)
    let playlistId = req.nextUrl.searchParams.get('playlistId')?.trim() || status.researchPlaylistId;
    let playlistTitle = 'Research';
    if (!playlistId) {
      if (!status.connected) {
        return NextResponse.json({
          ok: false,
          needsAuth: true,
          error: 'Connect YouTube OAuth to load your private Research playlist.',
          videos: [],
        }, { status: 401 });
      }
      const listRes = await youtubeApiGet<{
        items?: Array<{ id: string; snippet?: { title?: string } }>;
      }>('playlists', { part: 'snippet', mine: 'true', maxResults: 50 }, { requireOAuth: true });
      const match =
        (listRes.items ?? []).find((p) => p.snippet?.title?.trim().toLowerCase() === 'research') ??
        (listRes.items ?? []).find((p) => p.snippet?.title?.toLowerCase().includes('research'));
      if (!match) {
        return NextResponse.json({ ok: true, playlistId: null, playlistTitle: null, videos: [], newCount: 0 });
      }
      playlistId = match.id;
      playlistTitle = match.snippet?.title || 'Research';
    }

    const pageToken = req.nextUrl.searchParams.get('pageToken')?.trim() || undefined;
    const itemsRes = await youtubeApiGet<{
      nextPageToken?: string;
      items?: PlaylistItemRaw[];
    }>('playlistItems', {
      part: 'snippet,contentDetails',
      playlistId,
      maxResults: 25,
      pageToken,
    }, { requireOAuth: !status.hasApiKey && status.connected });

    const rawItems = (itemsRes.items ?? []).filter(
      (it) => it.snippet?.title !== 'Private video' && it.snippet?.title !== 'Deleted video',
    );
    const ids = rawItems
      .map((it) => it.contentDetails?.videoId || it.snippet?.resourceId?.videoId || '')
      .filter(Boolean);

    const detailsMap = new Map<string, VideoDetailsRaw>();
    if (ids.length > 0) {
      const vRes = await youtubeApiGet<{ items?: VideoDetailsRaw[] }>('videos', {
        part: 'contentDetails,statistics,snippet',
        id: ids.join(','),
      });
      for (const v of vRes.items ?? []) detailsMap.set(v.id, v);
    }

    const videos: YouTubeVideo[] = [];
    for (const it of rawItems) {
      const vid = it.contentDetails?.videoId || it.snippet?.resourceId?.videoId || '';
      if (!vid) continue;
      const d = detailsMap.get(vid);
      const publishedRaw = it.contentDetails?.videoPublishedAt || it.snippet?.publishedAt;
      const vaultFile = ingestedMap.get(vid);
      videos.push({
        id: vid,
        title: it.snippet?.title || 'Untitled Video',
        channel: it.snippet?.videoOwnerChannelTitle || d?.snippet?.channelTitle || it.snippet?.channelTitle || '',
        duration: parseIsoDuration(d?.contentDetails?.duration),
        views: formatViewCount(d?.statistics?.viewCount),
        published: publishedRaw ? publishedRaw.slice(0, 10) : null,
        live: d?.snippet?.liveBroadcastContent === 'live',
        description: it.snippet?.description?.slice(0, 280) || undefined,
        playlistItemId: it.id,
        ingested: Boolean(vaultFile),
        ...(vaultFile ? { vaultFile } : {}),
      });
    }

    return NextResponse.json({
      ok: true,
      playlistId,
      playlistTitle,
      nextPageToken: itemsRes.nextPageToken || null,
      newCount: videos.filter((v) => !v.ingested).length,
      videos,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err), videos: [] },
      { status: 500 },
    );
  }
}
