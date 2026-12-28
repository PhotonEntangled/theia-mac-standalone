export type YouTubeVideo = {
  id: string;
  title: string;
  channel: string;
  duration: string | null;
  views: string | null;
  published: string | null;
  live: boolean;
  description?: string;
  playlistItemId?: string;
  ingested?: boolean;
  vaultFile?: string;
};

/** What Jarvis asks the YouTube page to do. `play` with a query plays the top result. */
export type YouTubeCommand =
  | { type: 'search'; query: string }
  | { type: 'play'; query?: string; url?: string }
  | { type: 'open_research' }
  | { type: 'open_discord' }
  | { type: 'pull_transcript'; videoId?: string }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'stop' };

export function thumbnailUrl(id: string): string {
  return `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
}

export function watchUrl(id: string): string {
  return `https://www.youtube.com/watch?v=${id}`;
}

/** The video id in a watch URL, youtu.be link, embed/shorts/live URL, or a bare id. */
export function parseVideoId(raw: string): string | null {
  const value = raw.trim();
  const patterns = [
    /[?&]v=([a-zA-Z0-9_-]{11})/,
    /youtu\.be\/([a-zA-Z0-9_-]{11})/,
    /youtube\.com\/(?:embed|live|shorts)\/([a-zA-Z0-9_-]{11})/,
  ];
  for (const p of patterns) {
    const hit = value.match(p);
    if (hit) return hit[1];
  }
  return /^[a-zA-Z0-9_-]{11}$/.test(value) ? value : null;
}

export async function searchYouTube(query: string): Promise<YouTubeVideo[]> {
  const res = await fetch(`/api/youtube/search?q=${encodeURIComponent(query)}`);
  const data = (await res.json().catch(() => ({}))) as { videos?: YouTubeVideo[]; error?: string };
  if (!res.ok) throw new Error(data.error ?? `Search failed (HTTP ${res.status})`);
  return data.videos ?? [];
}

const RECENT_KEY = 'jarvis:youtube-recent';
const RECENT_LIMIT = 16;

export function loadRecent(): YouTubeVideo[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function rememberVideo(video: YouTubeVideo): YouTubeVideo[] {
  const next = [video, ...loadRecent().filter((v) => v.id !== video.id)].slice(0, RECENT_LIMIT);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Storage full or disabled; history is a nicety.
  }
  return next;
}

export function forgetRecent(): void {
  try {
    localStorage.removeItem(RECENT_KEY);
  } catch {
    // Nothing to clear.
  }
}
