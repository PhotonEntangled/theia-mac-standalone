'use client';

/**
 * YouTube & Research Workstation inside THEIA:
 * - Private "Research" playlist via Google OAuth 2.0 (youtube.readonly)
 * - YouTube Data API v3 search (with public ytInitialData fallback)
 * - Bounded transcript extraction (hard 5-video batch cap) -> THEIA-Vault/Sources/youtube (AI_PROPOSED)
 * - Discord Frontier research panel: 1-click clipboard ingest + Official Read-Only Bot sync
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { PageHeader } from '../PageHeader';
import { ErrorNote } from '../ErrorNote';
import {
  forgetRecent,
  loadRecent,
  parseVideoId,
  rememberVideo,
  searchYouTube,
  thumbnailUrl,
  watchUrl,
  type YouTubeCommand,
  type YouTubeVideo,
} from '@/app/lib/youtube';

const SUGGESTIONS = [
  'Eastern Orthodoxy',
  'Palamas Essence Energies',
  'Natural Theology Critique',
  'Maximus the Confessor',
  'Lofi beats',
  'Science explained',
];

const NOT_EMBEDDABLE = new Set([101, 150, 153]);
const COMMAND_EVENT = 'jarvis:youtube';
const ENDED = 0;
const MAX_RESEARCH_BATCH = 5;

type ActiveTab = 'research' | 'search' | 'library' | 'queue' | 'discord';

interface YouTubeOAuthState {
  credentialsPresent: boolean;
  connected: boolean;
  hasApiKey: boolean;
  researchPlaylistId: string;
}

interface PlaylistSummary {
  id: string;
  title: string;
  itemCount: number;
  thumbnail: string;
}

interface DirectiveSummary {
  fileName: string;
  directivePath: string;
  sourceType: string;
  title: string;
  authorOrChannel?: string;
  quotesCount?: number;
  leadsCount?: number;
  targetGraph?: string;
  editorialState: string;
  compiledAt: string;
}

interface DiscordChannelItem {
  id: string;
  guildId: string;
  guildName: string;
  name: string;
}

interface YouTubePageProps {
  onNavigateHome: () => void;
  pendingCommand?: YouTubeCommand | null;
  onPendingCommandConsumed?: () => void;
}

export function YouTubePage({ onNavigateHome, pendingCommand, onPendingCommandConsumed }: YouTubePageProps) {
  const [tab, setTab] = useState<ActiveTab>('research');
  const [auth, setAuth] = useState<YouTubeOAuthState>({
    credentialsPresent: false,
    connected: false,
    hasApiKey: false,
    researchPlaylistId: '',
  });
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<YouTubeVideo[]>([]);
  const [lastSearch, setLastSearch] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [recent, setRecent] = useState<YouTubeVideo[]>(() => (typeof window === 'undefined' ? [] : loadRecent()));
  const [current, setCurrent] = useState<YouTubeVideo | null>(null);
  const [playerError, setPlayerError] = useState<number | null>(null);

  // Research Playlist & Library
  const [researchVideos, setResearchVideos] = useState<YouTubeVideo[]>([]);
  const [researchMeta, setResearchMeta] = useState<{ title?: string; newCount?: number; id?: string | null }>({});
  const [loadingResearch, setLoadingResearch] = useState(false);
  const [researchError, setResearchError] = useState<string | null>(null);
  const [playlists, setPlaylists] = useState<PlaylistSummary[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [extracting, setExtracting] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  // Directives & Discord
  const [directives, setDirectives] = useState<DirectiveSummary[]>([]);
  const [discordStatus, setDiscordStatus] = useState<{ configured?: boolean; connected?: boolean; botTag?: string }>({});
  const [discordChannels, setDiscordChannels] = useState<DiscordChannelItem[]>([]);
  const [selectedChannelKey, setSelectedChannelKey] = useState('');
  const [pasteChannel, setPasteChannel] = useState('orthodoxy-frontier');
  const [pasteText, setPasteText] = useState('');
  const [discordBusy, setDiscordBusy] = useState(false);

  const iframeRef = useRef<HTMLIFrameElement>(null);
  const searchSeq = useRef(0);
  const playNextRef = useRef<() => void>(() => {});
  const listenTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const queue = results.length ? results : researchVideos.length ? researchVideos : recent;

  const refreshAuth = useCallback(async () => {
    try {
      const res = await fetch('/api/youtube/oauth', { cache: 'no-store' });
      const data = (await res.json()) as Partial<YouTubeOAuthState>;
      setAuth({
        credentialsPresent: Boolean(data.credentialsPresent),
        connected: Boolean(data.connected),
        hasApiKey: Boolean(data.hasApiKey),
        researchPlaylistId: data.researchPlaylistId || '',
      });
      return Boolean(data.connected);
    } catch {
      return false;
    }
  }, []);

  const loadResearchPlaylist = useCallback(async (playlistId?: string) => {
    setLoadingResearch(true);
    setResearchError(null);
    try {
      const qs = playlistId ? `?playlistId=${encodeURIComponent(playlistId)}` : '';
      const res = await fetch(`/api/youtube/playlists${qs}`, { cache: 'no-store' });
      const data = (await res.json()) as {
        ok?: boolean;
        needsAuth?: boolean;
        error?: string;
        playlistId?: string | null;
        playlistTitle?: string | null;
        newCount?: number;
        videos?: YouTubeVideo[];
      };
      if (!res.ok || data.needsAuth) {
        setResearchError(data.error || 'Connect YouTube OAuth to load your Research playlist.');
        setResearchVideos([]);
        return;
      }
      setResearchVideos(data.videos ?? []);
      setResearchMeta({
        id: data.playlistId,
        title: data.playlistTitle || 'Research',
        newCount: data.newCount ?? 0,
      });
    } catch (err) {
      setResearchError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingResearch(false);
    }
  }, []);

  const loadLibrary = useCallback(async () => {
    try {
      const res = await fetch('/api/youtube/playlists?action=list', { cache: 'no-store' });
      const data = (await res.json()) as { playlists?: PlaylistSummary[] };
      setPlaylists(data.playlists ?? []);
    } catch {
      /* ignore */
    }
  }, []);

  const loadDirectivesAndDiscord = useCallback(async () => {
    try {
      const [rRes, dRes] = await Promise.all([
        fetch('/api/aletheia/research', { cache: 'no-store' }),
        fetch('/api/aletheia/research/discord', { cache: 'no-store' }),
      ]);
      if (rRes.ok) {
        const rData = (await rRes.json()) as {
          status?: { discord?: { configured?: boolean; connected?: boolean; botTag?: string } };
          directives?: DirectiveSummary[];
        };
        if (rData.status?.discord) setDiscordStatus(rData.status.discord);
        setDirectives(rData.directives ?? []);
      }
      if (dRes.ok) {
        const dData = (await dRes.json()) as { channels?: DiscordChannelItem[] };
        const chans = dData.channels ?? [];
        setDiscordChannels(chans);
        if (chans.length > 0 && !selectedChannelKey) {
          setSelectedChannelKey(`${chans[0].guildId}:${chans[0].id}`);
        }
      }
    } catch {
      /* ignore */
    }
  }, [selectedChannelKey]);

  useEffect(() => {
    void refreshAuth().then((isConnected) => {
      if (isConnected || auth.researchPlaylistId) {
        void loadResearchPlaylist();
        void loadLibrary();
      }
    });
    void loadDirectivesAndDiscord();
  }, [auth.researchPlaylistId, loadDirectivesAndDiscord, loadLibrary, loadResearchPlaylist, refreshAuth]);

  useEffect(() => {
    const onMsg = (ev: MessageEvent) => {
      if (ev.data && typeof ev.data === 'object' && (ev.data as { type?: string }).type === 'theia:youtube-oauth-done') {
        void refreshAuth().then((ok) => {
          if (ok) {
            void loadResearchPlaylist();
            void loadLibrary();
            setStatusBanner('YouTube OAuth connected. Loaded your Research playlist.');
          }
        });
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [loadLibrary, loadResearchPlaylist, refreshAuth]);

  const startOAuthPopup = () => {
    const w = 520;
    const h = 640;
    const left = window.screenX + Math.max(0, (window.outerWidth - w) / 2);
    const top = window.screenY + Math.max(0, (window.outerHeight - h) / 2);
    window.open(
      '/api/youtube/oauth?action=start',
      'theia-youtube-oauth',
      `width=${w},height=${h},left=${left},top=${top}`,
    );
  };

  const toggleSelectVideo = (id: string) => {
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= MAX_RESEARCH_BATCH) {
        setStatusBanner(`Batch cap is ${MAX_RESEARCH_BATCH} videos per run.`);
        return prev;
      }
      return [...prev, id];
    });
  };

  const pullTranscripts = useCallback(
    async (videosToPull: YouTubeVideo[]) => {
      if (videosToPull.length === 0 || extracting) return;
      const batch = videosToPull.slice(0, MAX_RESEARCH_BATCH);
      setExtracting(true);
      setStatusBanner(`Pulling transcript(s) for ${batch.length} video(s) -> THEIA-Vault/Sources/youtube...`);
      try {
        const res = await fetch('/api/youtube/transcript', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ videos: batch, compileDirective: true }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          results?: Array<{ videoId: string; ok: boolean; error?: string; lineCount?: number }>;
          error?: string;
        };
        if (!res.ok) {
          setStatusBanner(data.error || 'Transcript extraction failed.');
          return;
        }
        const okCount = (data.results ?? []).filter((r) => r.ok).length;
        const fail = (data.results ?? []).find((r) => !r.ok);
        setStatusBanner(
          okCount > 0
            ? `Saved ${okCount}/${batch.length} transcript(s) & AI_PROPOSED Debby directive(s).`
            : `No captions extracted (${fail?.error || 'unavailable'}).`,
        );
        setSelectedIds([]);
        void loadResearchPlaylist(researchMeta.id || undefined);
        void loadDirectivesAndDiscord();
      } catch (err) {
        setStatusBanner(err instanceof Error ? err.message : 'Transcript request failed.');
      } finally {
        setExtracting(false);
      }
    },
    [extracting, loadDirectivesAndDiscord, loadResearchPlaylist, researchMeta.id],
  );

  const handleIngestClipboard = async () => {
    if (discordBusy) return;
    setDiscordBusy(true);
    try {
      let text = pasteText.trim();
      if (!text && navigator.clipboard?.readText) {
        text = (await navigator.clipboard.readText()).trim();
      }
      if (!text) {
        setStatusBanner('Clipboard is empty. Copy a Discord thread first or paste below.');
        return;
      }
      const res = await fetch('/api/aletheia/research/discord', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'import',
          text,
          channelName: pasteChannel.trim() || 'orthodoxy-frontier',
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        parsedCount?: number;
        directive?: { fileName?: string };
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setStatusBanner(data.error || 'Discord import failed.');
        return;
      }
      setPasteText('');
      setStatusBanner(
        `Compiled ${data.parsedCount ?? 0} message(s) into AI_PROPOSED directive: ${data.directive?.fileName ?? 'saved'}.`,
      );
      void loadDirectivesAndDiscord();
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : 'Clipboard ingest failed.');
    } finally {
      setDiscordBusy(false);
    }
  };

  const handleDiscordBotSync = async () => {
    if (discordBusy || !selectedChannelKey) return;
    const [guildId, channelId] = selectedChannelKey.split(':');
    const chan = discordChannels.find((c) => c.guildId === guildId && c.id === channelId);
    setDiscordBusy(true);
    try {
      const res = await fetch('/api/aletheia/research/discord', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'sync',
          guildId,
          channelId,
          channelName: chan?.name,
          limit: 100,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        newMessages?: number;
        message?: string;
        directive?: { fileName?: string };
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setStatusBanner(data.error || 'Discord sync failed.');
        return;
      }
      setStatusBanner(
        data.newMessages
          ? `Synced ${data.newMessages} new message(s) -> ${data.directive?.fileName ?? 'directive saved'}.`
          : data.message || 'No new messages since last checkpoint.',
      );
      void loadDirectivesAndDiscord();
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : 'Discord sync failed.');
    } finally {
      setDiscordBusy(false);
    }
  };

  const play = useCallback((video: YouTubeVideo) => {
    setCurrent(video);
    setPlayerError(null);
    setRecent(rememberVideo(video));
  }, []);

  const runSearch = useCallback(async (text: string): Promise<YouTubeVideo[]> => {
    const q = text.trim();
    if (!q) return [];
    const seq = ++searchSeq.current;
    setTab('search');
    setQuery(q);
    setSearching(true);
    setSearchError(null);
    try {
      const videos = await searchYouTube(q);
      if (seq !== searchSeq.current) return videos;
      setResults(videos);
      setLastSearch(q);
      return videos;
    } catch (err) {
      if (seq === searchSeq.current) setSearchError(err instanceof Error ? err.message : String(err));
      return [];
    } finally {
      if (seq === searchSeq.current) setSearching(false);
    }
  }, []);

  const submit = useCallback(
    (text: string) => {
      const id = parseVideoId(text);
      if (id) {
        play({ id, title: 'YouTube video', channel: '', duration: null, views: null, published: null, live: false });
        return;
      }
      setCurrent(null);
      void runSearch(text);
    },
    [play, runSearch],
  );

  const send = useCallback((func: 'playVideo' | 'pauseVideo' | 'stopVideo') => {
    iframeRef.current?.contentWindow?.postMessage(
      JSON.stringify({ event: 'command', func, args: [] }),
      'https://www.youtube.com',
    );
  }, []);

  const playNext = useCallback(() => {
    if (!current) return;
    const index = queue.findIndex((v) => v.id === current.id);
    const next = queue[index + 1];
    if (next) play(next);
  }, [current, queue, play]);

  useEffect(() => {
    playNextRef.current = playNext;
  }, [playNext]);

  const stopListening = useCallback(() => {
    if (listenTimer.current) clearInterval(listenTimer.current);
    listenTimer.current = null;
  }, []);

  const listen = () => {
    stopListening();
    let tries = 0;
    listenTimer.current = setInterval(() => {
      if (++tries > 40) return stopListening();
      iframeRef.current?.contentWindow?.postMessage(
        JSON.stringify({ event: 'listening', id: 'jarvis-youtube' }),
        'https://www.youtube.com',
      );
    }, 250);
  };

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== 'https://www.youtube.com' || event.source !== iframeRef.current?.contentWindow) return;
      let data: { event?: string; info?: unknown };
      try {
        data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
      } catch {
        return;
      }
      if (listenTimer.current) {
        stopListening();
        for (const name of ['onStateChange', 'onError']) {
          iframeRef.current?.contentWindow?.postMessage(
            JSON.stringify({ event: 'command', func: 'addEventListener', args: [name], id: 'jarvis-youtube' }),
            'https://www.youtube.com',
          );
        }
      }
      if (data.event === 'onError' && typeof data.info === 'number') setPlayerError(data.info);
      else if (data.event === 'onStateChange' && data.info === ENDED) playNextRef.current();
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      stopListening();
    };
  }, [stopListening]);

  useEffect(() => {
    const onCommand = (event: Event) => {
      const cmd = (event as CustomEvent<YouTubeCommand>).detail;
      if (cmd.type === 'pause') send('pauseVideo');
      else if (cmd.type === 'resume') send('playVideo');
      else if (cmd.type === 'stop') {
        send('stopVideo');
        setCurrent(null);
      } else if (cmd.type === 'open_research') {
        setCurrent(null);
        setTab('research');
        void loadResearchPlaylist();
      } else if (cmd.type === 'open_discord') {
        setCurrent(null);
        setTab('discord');
      } else if (cmd.type === 'pull_transcript') {
        const vid = cmd.videoId ? parseVideoId(cmd.videoId) : current?.id;
        if (vid) {
          const target = current?.id === vid ? current : { id: vid, title: vid, channel: '', duration: null, views: null, published: null, live: false };
          void pullTranscripts([target]);
        }
      } else if (cmd.type === 'search') {
        setCurrent(null);
        void runSearch(cmd.query);
      } else if (cmd.type === 'play') {
        const id = cmd.url ? parseVideoId(cmd.url) : null;
        if (id) submit(id);
        else if (cmd.query) {
          void runSearch(cmd.query).then((videos) => {
            const first = videos.find((v) => !v.live) ?? videos[0];
            if (first) play(first);
          });
        } else send('playVideo');
      }
    };
    window.addEventListener(COMMAND_EVENT, onCommand);
    return () => window.removeEventListener(COMMAND_EVENT, onCommand);
  }, [current, loadResearchPlaylist, play, pullTranscripts, runSearch, send, submit]);

  useEffect(() => {
    if (!pendingCommand) return;
    onPendingCommandConsumed?.();
    window.dispatchEvent(new CustomEvent(COMMAND_EVENT, { detail: pendingCommand }));
  }, [pendingCommand, onPendingCommandConsumed]);

  const sideList = results.length ? results : researchVideos.length ? researchVideos : recent;
  const selectedVideos = researchVideos.filter((v) => selectedIds.includes(v.id));

  return (
    <motion.div
      key="youtube-page"
      className="fixed inset-0 flex flex-col bg-[#0f0f0f] text-white z-[50]"
      initial={{ x: '100%', filter: 'blur(24px)', opacity: 0 }}
      animate={{ x: 0, filter: 'blur(0px)', opacity: 1 }}
      exit={{ x: '-100%', filter: 'blur(24px)', opacity: 0 }}
      transition={{ duration: 0.36, ease: [0.3, 0, 0.1, 1] }}
    >
      <PageHeader title="YouTube & Research" onNavigateHome={onNavigateHome} accent="red" />

      {/* Top Search & OAuth Bar */}
      <div className="flex flex-wrap items-center gap-4 px-6 py-2.5 shrink-0 border-b border-white/[0.08] bg-[#0f0f0f]">
        <button
          type="button"
          onClick={() => {
            setCurrent(null);
            setTab('research');
          }}
          className="flex items-center gap-1.5"
        >
          <YouTubeLogo />
          <span className="text-[17px] font-semibold tracking-[-0.04em] leading-none">Research</span>
        </button>

        <form
          className="flex items-center flex-1 min-w-[260px] max-w-xl h-9 rounded-full border border-white/15 bg-[#121212] focus-within:border-blue-500/70 overflow-hidden"
          onSubmit={(e) => {
            e.preventDefault();
            submit(query);
          }}
        >
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search YouTube or paste a video link"
            className="flex-1 min-w-0 h-full bg-transparent px-4 text-[13px] outline-none placeholder:text-white/30"
            spellCheck={false}
          />
          {query && (
            <button type="button" onClick={() => setQuery('')} className="px-2 text-white/40 hover:text-white">
              ×
            </button>
          )}
          <button type="submit" className="h-full px-5 border-l border-white/10 bg-white/[0.06] hover:bg-white/[0.1]">
            Search
          </button>
        </form>

        {/* Mode Tabs */}
        <div className="flex items-center gap-1.5">
          {(
            [
              ['research', `Research Playlist${researchMeta.newCount ? ` (${researchMeta.newCount} new)` : ''}`],
              ['search', 'Search'],
              ['library', 'My Playlists'],
              ['queue', `Directives (${directives.length})`],
              ['discord', 'Discord Frontier'],
            ] as Array<[ActiveTab, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setCurrent(null);
                setTab(id);
              }}
              className={`h-8 px-3 rounded-full text-[12px] font-medium transition ${
                tab === id && !current ? 'bg-white text-black' : 'bg-white/[0.08] text-white/80 hover:bg-white/[0.15]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* OAuth Status Pill */}
        <div className="ml-auto flex items-center gap-2">
          {auth.connected ? (
            <span className="h-8 px-3 flex items-center rounded-full border border-emerald-500/40 bg-emerald-500/15 text-emerald-300 text-[12px]">
              OAuth Connected
            </span>
          ) : auth.credentialsPresent ? (
            <button
              type="button"
              onClick={startOAuthPopup}
              className="h-8 px-3.5 rounded-full bg-red-600 hover:bg-red-500 text-white text-[12px] font-medium"
            >
              Connect YouTube (Google OAuth)
            </button>
          ) : (
            <span className="text-[12px] text-white/50">API / Fallback Mode</span>
          )}
        </div>
      </div>

      {statusBanner && (
        <div className="flex items-center justify-between px-6 py-1.5 bg-cyan-950/60 border-b border-cyan-500/30 text-[12px] text-cyan-200 shrink-0">
          <span>{statusBanner}</span>
          <button type="button" onClick={() => setStatusBanner(null)} className="text-white/60 hover:text-white">
            ×
          </button>
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-hidden">
        {current ? (
          <div className="flex h-full gap-5 px-6 pt-4">
            <div className="flex-1 flex flex-col min-w-0 gap-3">
              <div className="relative w-full rounded-xl overflow-hidden bg-black shrink-0" style={{ aspectRatio: '16 / 9', maxHeight: '64vh' }}>
                <iframe
                  key={current.id}
                  ref={iframeRef}
                  onLoad={listen}
                  src={`https://www.youtube.com/embed/${current.id}?autoplay=1&playsinline=1&rel=0&modestbranding=1&enablejsapi=1&origin=${encodeURIComponent(typeof window === 'undefined' ? '' : window.location.origin)}`}
                  title={current.title}
                  className="w-full h-full"
                  allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
                  allowFullScreen
                  style={{ border: 'none', display: 'block' }}
                />
                {playerError !== null && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/85 text-center px-6">
                    <p className="text-[15px] font-medium">
                      {NOT_EMBEDDABLE.has(playerError) ? 'The uploader only allows this video on YouTube.' : 'This video can’t be played.'}
                    </p>
                    <a href={watchUrl(current.id)} target="_blank" rel="noopener noreferrer" className="px-4 h-9 flex items-center rounded-full bg-white text-black text-[13px] font-medium">
                      Open on YouTube
                    </a>
                  </div>
                )}
              </div>

              <h1 className="text-[18px] font-semibold leading-snug shrink-0 line-clamp-2">{current.title}</h1>
              <div className="flex flex-wrap items-center gap-3 shrink-0 text-[12px] text-white/55">
                {current.channel && <span className="text-white/85 font-medium">{current.channel}</span>}
                {[current.views && `${current.views} views`, current.published].filter(Boolean).join(' · ')}
                <div className="ml-auto flex items-center gap-2">
                  <button
                    type="button"
                    disabled={extracting}
                    onClick={() => void pullTranscripts([current])}
                    className="h-8 px-4 rounded-full bg-cyan-600 hover:bg-cyan-500 text-white text-[12px] font-medium disabled:opacity-50"
                  >
                    {extracting ? 'Extracting…' : 'Pull Transcript -> Debby'}
                  </button>
                  <a href={watchUrl(current.id)} target="_blank" rel="noopener noreferrer" className="h-8 px-4 flex items-center rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-white text-[12px]">
                    Open on YouTube
                  </a>
                  <button type="button" onClick={() => setCurrent(null)} className="h-8 px-4 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-white text-[12px]">
                    Back
                  </button>
                </div>
              </div>
            </div>

            <aside className="w-[360px] shrink-0 flex flex-col min-h-0">
              <h2 className="text-[13px] font-semibold text-white/70 pb-2 shrink-0">Up Next</h2>
              <div className="flex-1 overflow-y-auto min-h-0 pr-1 pb-40 space-y-2">
                {sideList.map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    onClick={() => play(v)}
                    className={`flex w-full gap-2.5 text-left rounded-lg p-1 hover:bg-white/[0.06] ${v.id === current.id ? 'bg-white/[0.08]' : ''}`}
                  >
                    <Thumb video={v} className="w-40 shrink-0" />
                    <div className="min-w-0">
                      <p className="text-[12px] font-medium leading-snug line-clamp-2">{v.title}</p>
                      <p className="text-[11px] text-white/50 mt-1 truncate">{v.channel}</p>
                    </div>
                  </button>
                ))}
              </div>
            </aside>
          </div>
        ) : (
          <div className="h-full overflow-y-auto px-6 pt-5 pb-40">
            {tab === 'research' && (
              <div>
                <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                  <div>
                    <h2 className="text-[16px] font-semibold">
                      {researchMeta.title || 'Research'} Playlist
                    </h2>
                    <p className="text-[12px] text-white/50">
                      Batch cap: up to {MAX_RESEARCH_BATCH} videos per extraction run (Gate A: AI_PROPOSED).
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void loadResearchPlaylist(researchMeta.id || undefined)}
                      className="h-8 px-3.5 rounded-full bg-white/[0.08] hover:bg-white/[0.16] text-[12px]"
                    >
                      {loadingResearch ? 'Refreshing…' : 'Refresh'}
                    </button>
                    <button
                      type="button"
                      disabled={selectedVideos.length === 0 || extracting}
                      onClick={() => void pullTranscripts(selectedVideos)}
                      className="h-8 px-4 rounded-full bg-cyan-600 hover:bg-cyan-500 text-white text-[12px] font-medium disabled:opacity-40"
                    >
                      {extracting ? 'Extracting…' : `Pull Selected (${selectedVideos.length}/${MAX_RESEARCH_BATCH})`}
                    </button>
                  </div>
                </div>

                {researchError && (
                  <div className="mb-4 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 flex items-center justify-between gap-3">
                    <span className="text-[13px] text-amber-200">{researchError}</span>
                    {auth.credentialsPresent && !auth.connected && (
                      <button type="button" onClick={startOAuthPopup} className="h-8 px-4 rounded-full bg-red-600 hover:bg-red-500 text-white text-[12px] font-medium shrink-0">
                        Connect YouTube Now
                      </button>
                    )}
                  </div>
                )}

                <VideoGrid
                  videos={researchVideos}
                  onPlay={play}
                  selectedIds={selectedIds}
                  onToggleSelect={toggleSelectVideo}
                  onPullSingle={(v) => void pullTranscripts([v])}
                />
              </div>
            )}

            {tab === 'search' && (
              <div>
                <div className="flex flex-wrap gap-2 mb-5">
                  {SUGGESTIONS.map((s) => (
                    <button key={s} type="button" onClick={() => void runSearch(s)} className="h-8 px-3.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.16] text-[13px]">
                      {s}
                    </button>
                  ))}
                </div>
                {searching && <p className="text-[13px] text-white/50 mb-4">Searching YouTube…</p>}
                {searchError && <ErrorNote className="mb-4" error={searchError} service="YouTube" onRetry={() => void runSearch(query)} />}
                {!searching && !searchError && lastSearch && <h2 className="text-[15px] font-semibold mb-4">Results for “{lastSearch}”</h2>}
                <VideoGrid videos={results} onPlay={play} onPullSingle={(v) => void pullTranscripts([v])} />
                {recent.length > 0 && results.length === 0 && (
                  <div className="mt-6">
                    <div className="flex items-center mb-3">
                      <h2 className="text-[15px] font-semibold">Recently watched</h2>
                      <button type="button" onClick={() => { forgetRecent(); setRecent([]); }} className="ml-auto text-[12px] text-white/45 hover:text-white">
                        Clear history
                      </button>
                    </div>
                    <VideoGrid videos={recent} onPlay={play} onPullSingle={(v) => void pullTranscripts([v])} />
                  </div>
                )}
              </div>
            )}

            {tab === 'library' && (
              <div>
                <div className="flex items-center justify-between mb-4">
                  <h2 className="text-[16px] font-semibold">Your YouTube Playlists</h2>
                  <button type="button" onClick={() => void loadLibrary()} className="h-8 px-3.5 rounded-full bg-white/[0.08] text-[12px]">
                    Reload
                  </button>
                </div>
                {playlists.length === 0 ? (
                  <p className="text-[13px] text-white/55">Connect YouTube OAuth above to browse your private and public playlists.</p>
                ) : (
                  <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))' }}>
                    {playlists.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          setTab('research');
                          void loadResearchPlaylist(p.id);
                        }}
                        className="text-left rounded-xl border border-white/10 bg-white/[0.04] hover:bg-white/[0.08] p-3"
                      >
                        <p className="text-[14px] font-semibold truncate">{p.title}</p>
                        <p className="text-[12px] text-white/50 mt-1">{p.itemCount} videos</p>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {tab === 'queue' && (
              <div>
                <div className="flex items-center justify-between mb-4">
                  <div>
                    <h2 className="text-[16px] font-semibold">Compiled AI_PROPOSED Directives</h2>
                    <p className="text-[12px] text-white/50">Stored in THEIA-Vault/Sources/youtube &amp; discord (Gate A).</p>
                  </div>
                  <button type="button" onClick={() => void loadDirectivesAndDiscord()} className="h-8 px-3.5 rounded-full bg-white/[0.08] text-[12px]">
                    Refresh
                  </button>
                </div>
                <div className="space-y-2.5">
                  {directives.map((d) => (
                    <div key={d.fileName} className="rounded-xl border border-white/10 bg-white/[0.04] p-3.5">
                      <div className="flex items-center gap-2">
                        <span className="rounded bg-cyan-500/20 px-2 py-0.5 text-[10px] uppercase font-mono text-cyan-300">
                          {d.sourceType}
                        </span>
                        <span className="rounded bg-amber-500/20 px-2 py-0.5 text-[10px] uppercase font-mono text-amber-300">
                          {d.editorialState}
                        </span>
                        <span className="text-[14px] font-medium">{d.title}</span>
                      </div>
                      <p className="text-[11px] font-mono text-white/45 mt-1.5">{d.directivePath}</p>
                    </div>
                  ))}
                  {directives.length === 0 && <p className="text-[13px] text-white/50">No compiled directives yet.</p>}
                </div>
              </div>
            )}

            {tab === 'discord' && (
              <div className="grid gap-5 md:grid-cols-2">
                <div className="rounded-xl border border-white/12 bg-white/[0.04] p-4 flex flex-col gap-3">
                  <div>
                    <h2 className="text-[15px] font-semibold">1-Click Clipboard / Thread Ingest</h2>
                    <p className="text-[12px] text-white/55 mt-0.5">
                      Copy any Discord discussion and click ingest (or tell Jarvis: “ingest my clipboard to Debby”). Zero drag-and-drop.
                    </p>
                  </div>
                  <input
                    value={pasteChannel}
                    onChange={(e) => setPasteChannel(e.target.value)}
                    placeholder="Channel / thread label (e.g. orthodoxy-frontier)"
                    className="h-9 rounded-lg border border-white/15 bg-black/50 px-3 text-[13px] outline-none"
                  />
                  <textarea
                    value={pasteText}
                    onChange={(e) => setPasteText(e.target.value)}
                    rows={6}
                    placeholder="Optional: leave blank to read directly from clipboard, or paste Discord text / JSON export here..."
                    className="rounded-lg border border-white/15 bg-black/50 p-3 text-[12px] outline-none resize-y"
                  />
                  <button
                    type="button"
                    disabled={discordBusy}
                    onClick={() => void handleIngestClipboard()}
                    className="h-9 px-4 rounded-full bg-cyan-600 hover:bg-cyan-500 text-white text-[13px] font-medium disabled:opacity-50"
                  >
                    {discordBusy ? 'Compiling…' : pasteText.trim() ? 'Ingest Text -> Debby Directive' : 'Ingest Clipboard -> Debby Directive'}
                  </button>
                </div>

                <div className="rounded-xl border border-white/12 bg-white/[0.04] p-4 flex flex-col gap-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-[15px] font-semibold">Official Read-Only Discord Bot</h2>
                    <span className={`rounded-full px-2.5 py-0.5 text-[11px] ${discordStatus.connected ? 'bg-emerald-500/20 text-emerald-300' : 'bg-white/10 text-white/60'}`}>
                      {discordStatus.connected ? `Connected ${discordStatus.botTag || ''}` : 'Awaiting DISCORD_BOT_TOKEN'}
                    </span>
                  </div>
                  <p className="text-[12px] text-white/55">
                    Sanctioned REST API v10 sync with incremental checkpoints. Paste <code>DISCORD_BOT_TOKEN=...</code> into THEIA Paste Receiver once the server admin invites your read-only bot.
                  </p>
                  {discordChannels.length > 0 && (
                    <select
                      value={selectedChannelKey}
                      onChange={(e) => setSelectedChannelKey(e.target.value)}
                      className="h-9 rounded-lg border border-white/15 bg-black/50 px-3 text-[13px] outline-none"
                    >
                      {discordChannels.map((c) => (
                        <option key={`${c.guildId}:${c.id}`} value={`${c.guildId}:${c.id}`} className="bg-neutral-900">
                          {c.guildName} / #{c.name}
                        </option>
                      ))}
                    </select>
                  )}
                  <button
                    type="button"
                    disabled={discordBusy || !discordStatus.connected || !selectedChannelKey}
                    onClick={() => void handleDiscordBotSync()}
                    className="h-9 px-4 rounded-full bg-white text-black text-[13px] font-medium disabled:opacity-40"
                  >
                    Sync Selected Channel
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </motion.div>
  );
}

function VideoGrid({
  videos,
  onPlay,
  selectedIds = [],
  onToggleSelect,
  onPullSingle,
}: {
  videos: YouTubeVideo[];
  onPlay: (v: YouTubeVideo) => void;
  selectedIds?: string[];
  onToggleSelect?: (id: string) => void;
  onPullSingle?: (v: YouTubeVideo) => void;
}) {
  return (
    <div className="grid gap-x-4 gap-y-6" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))' }}>
      {videos.map((v) => {
        const selected = selectedIds.includes(v.id);
        return (
          <div key={v.id} className={`rounded-xl p-1.5 transition ${selected ? 'bg-cyan-500/15 ring-1 ring-cyan-400/60' : ''}`}>
            <button type="button" onClick={() => onPlay(v)} className="w-full text-left group">
              <Thumb video={v} className="w-full group-hover:brightness-110" />
              <p className="text-[14px] font-medium leading-snug mt-2 line-clamp-2">{v.title}</p>
              <p className="text-[12px] text-white/55 mt-1 truncate">{v.channel}</p>
              <p className="text-[12px] text-white/45">
                {[v.views && `${v.views} views`, v.published].filter(Boolean).join(' · ')}
              </p>
            </button>
            <div className="mt-2 flex items-center gap-2">
              {onToggleSelect && (
                <button
                  type="button"
                  onClick={() => onToggleSelect(v.id)}
                  className={`h-7 px-2.5 rounded-full text-[11px] font-medium ${selected ? 'bg-cyan-500 text-black' : 'bg-white/[0.08] text-white/80 hover:bg-white/[0.15]'}`}
                >
                  {selected ? 'Selected' : 'Select'}
                </button>
              )}
              {onPullSingle && (
                <button
                  type="button"
                  onClick={() => onPullSingle(v)}
                  className="h-7 px-2.5 rounded-full bg-white/[0.08] hover:bg-white/[0.16] text-[11px] text-white/85"
                >
                  {v.ingested ? 'Re-Pull Transcript' : 'Pull Transcript'}
                </button>
              )}
              {v.ingested && (
                <span className="ml-auto rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-mono text-emerald-300">
                  IN VAULT
                </span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function Thumb({ video, className = '' }: { video: YouTubeVideo; className?: string }) {
  return (
    <div className={`relative rounded-lg overflow-hidden bg-white/[0.06] ${className}`} style={{ aspectRatio: '16 / 9' }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={thumbnailUrl(video.id)} alt="" loading="lazy" className="w-full h-full object-cover" />
      {video.live ? (
        <span className="absolute bottom-1.5 right-1.5 rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-semibold">LIVE</span>
      ) : video.duration ? (
        <span className="absolute bottom-1.5 right-1.5 rounded bg-black/80 px-1.5 py-0.5 text-[11px] font-medium">
          {video.duration}
        </span>
      ) : null}
    </div>
  );
}

function YouTubeLogo({ size = 30 }: { size?: number }) {
  return (
    <svg viewBox="0 0 28 20" width={size} height={(size * 20) / 28} aria-hidden>
      <rect x="0" y="0" width="28" height="20" rx="5" fill="#FF0033" />
      <path d="M11 5.5v9l7.5-4.5z" fill="white" />
    </svg>
  );
}
