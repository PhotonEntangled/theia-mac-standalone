'use client';

/**
 * YouTube inside Jarvis: search, watch, and pick up where you left off.
 *
 * Search goes through /api/youtube/search, so no Google API key is needed.
 * Playback uses the official embed with its JS API enabled, which is how
 * Jarvis pauses and resumes by voice and how the next result plays when a
 * video ends. Some uploaders block embedding; those offer to open on YouTube.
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
  'Lofi beats',
  'Today’s top news',
  'Workout music',
  'Easy dinner recipes',
  'Rain sounds for sleep',
  'Stand-up comedy',
  'Science explained',
  'Guided meditation',
];

/** Embed error codes that mean "the uploader won't allow this outside YouTube". */
const NOT_EMBEDDABLE = new Set([101, 150, 153]);

const COMMAND_EVENT = 'jarvis:youtube';

/** The embed's YT.PlayerState.ENDED. */
const ENDED = 0;

interface YouTubePageProps {
  onNavigateHome: () => void;
  pendingCommand?: YouTubeCommand | null;
  onPendingCommandConsumed?: () => void;
}

export function YouTubePage({ onNavigateHome, pendingCommand, onPendingCommandConsumed }: YouTubePageProps) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<YouTubeVideo[]>([]);
  const [lastSearch, setLastSearch] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [recent, setRecent] = useState<YouTubeVideo[]>(() => (typeof window === 'undefined' ? [] : loadRecent()));
  const [current, setCurrent] = useState<YouTubeVideo | null>(null);
  const [playerError, setPlayerError] = useState<number | null>(null);

  const iframeRef = useRef<HTMLIFrameElement>(null);
  const searchSeq = useRef(0);
  const playNextRef = useRef<() => void>(() => {});
  const listenTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const queue = results.length ? results : recent;

  const play = useCallback((video: YouTubeVideo) => {
    setCurrent(video);
    setPlayerError(null);
    setRecent(rememberVideo(video));
  }, []);

  const runSearch = useCallback(async (text: string): Promise<YouTubeVideo[]> => {
    const q = text.trim();
    if (!q) return [];
    const seq = ++searchSeq.current;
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

  /** A pasted link plays straight away; anything else is a search. */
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

  // The embed only reports errors and state after it is told someone is
  // listening, and ignores that until it has booted — so keep asking until it answers.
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
      if (data.event === 'onError' && typeof data.info === 'number') {
        setPlayerError(data.info);
      } else if (data.event === 'onStateChange' && data.info === ENDED) {
        playNextRef.current();
      }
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
      } else if (cmd.type === 'search') {
        setCurrent(null);
        void runSearch(cmd.query);
      } else if (cmd.type === 'play') {
        const id = cmd.url ? parseVideoId(cmd.url) : null;
        if (id) {
          submit(id);
        } else if (cmd.query) {
          void runSearch(cmd.query).then((videos) => {
            const first = videos.find((v) => !v.live) ?? videos[0];
            if (first) play(first);
          });
        } else {
          send('playVideo');
        }
      }
    };
    window.addEventListener(COMMAND_EVENT, onCommand);
    return () => window.removeEventListener(COMMAND_EVENT, onCommand);
  }, [play, runSearch, send, submit]);

  // Voice commands arrive as a prop so one sent before the page mounted still runs.
  useEffect(() => {
    if (!pendingCommand) return;
    onPendingCommandConsumed?.();
    window.dispatchEvent(new CustomEvent(COMMAND_EVENT, { detail: pendingCommand }));
  }, [pendingCommand, onPendingCommandConsumed]);

  const showingResults = results.length > 0 || searching || !!searchError;
  const sideList = results.length ? results : recent;

  return (
    <motion.div
      key="youtube-page"
      className="fixed inset-0 flex flex-col bg-[#0f0f0f] text-white z-[50]"
      initial={{ x: '100%', filter: 'blur(24px)', opacity: 0 }}
      animate={{ x: 0, filter: 'blur(0px)', opacity: 1 }}
      exit={{ x: '-100%', filter: 'blur(24px)', opacity: 0 }}
      transition={{ duration: 0.36, ease: [0.3, 0, 0.1, 1] }}
    >
      <PageHeader title="YouTube" onNavigateHome={onNavigateHome} accent="red" />

      <div className="flex items-center gap-6 px-6 py-2.5 shrink-0 border-b border-white/[0.08] bg-[#0f0f0f]">
        <button
          type="button"
          onClick={() => {
            setCurrent(null);
            setResults([]);
            setLastSearch(null);
            setSearchError(null);
            setQuery('');
          }}
          className="flex items-center gap-1.5"
          title="YouTube home"
        >
          <YouTubeLogo />
          <span className="text-[17px] font-semibold tracking-[-0.04em] leading-none">YouTube</span>
        </button>

        <form
          className="flex items-center flex-1 max-w-2xl h-9 rounded-full border border-white/15 bg-[#121212] focus-within:border-blue-500/70 overflow-hidden"
          onSubmit={(e) => {
            e.preventDefault();
            submit(query);
          }}
        >
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search, or paste a YouTube link"
            className="flex-1 min-w-0 h-full bg-transparent px-4 text-[13px] outline-none placeholder:text-white/30"
            spellCheck={false}
          />
          {query && (
            <button type="button" onClick={() => setQuery('')} className="px-2 text-white/40 hover:text-white" aria-label="Clear">
              ×
            </button>
          )}
          <button type="submit" className="h-full px-5 border-l border-white/10 bg-white/[0.06] hover:bg-white/[0.1]" aria-label="Search">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="11" cy="11" r="7" />
              <path d="M20 20l-4-4" />
            </svg>
          </button>
        </form>
      </div>

      <div className="flex-1 min-h-0 overflow-hidden">
        {current ? (
          <div className="flex h-full gap-5 px-6 pt-4">
            <div className="flex-1 flex flex-col min-w-0 gap-3">
              <div
                className="relative w-full rounded-xl overflow-hidden bg-black shrink-0"
                style={{ aspectRatio: '16 / 9', maxHeight: '64vh' }}
              >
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
                      {NOT_EMBEDDABLE.has(playerError)
                        ? 'The uploader only allows this video on YouTube.'
                        : 'This video can’t be played.'}
                    </p>
                    <div className="flex gap-2">
                      <a
                        href={watchUrl(current.id)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-4 h-9 flex items-center rounded-full bg-white text-black text-[13px] font-medium"
                      >
                        Open on YouTube
                      </a>
                      {queue.some((v) => v.id !== current.id) && (
                        <button
                          type="button"
                          onClick={playNext}
                          className="px-4 h-9 rounded-full bg-white/[0.1] text-[13px]"
                        >
                          Play next
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              <h1 className="text-[18px] font-semibold leading-snug shrink-0 line-clamp-2">{current.title}</h1>
              <div className="flex items-center gap-3 shrink-0 text-[12px] text-white/55">
                {current.channel && <span className="text-white/85 font-medium">{current.channel}</span>}
                {[current.views && `${current.views} views`, current.published].filter(Boolean).join(' · ')}
                <div className="ml-auto flex items-center gap-2">
                  <a
                    href={watchUrl(current.id)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="h-8 px-4 flex items-center rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-white text-[12px]"
                  >
                    Open on YouTube
                  </a>
                  <button
                    type="button"
                    onClick={() => setCurrent(null)}
                    className="h-8 px-4 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-white text-[12px]"
                  >
                    {results.length ? 'Back to results' : 'Close'}
                  </button>
                </div>
              </div>
            </div>

            <aside className="w-[360px] shrink-0 flex flex-col min-h-0">
              <h2 className="text-[13px] font-semibold text-white/70 pb-2 shrink-0">
                {results.length ? `More for “${lastSearch}”` : 'Recently watched'}
              </h2>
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
                      {v.views && <p className="text-[11px] text-white/40">{v.views} views</p>}
                    </div>
                  </button>
                ))}
              </div>
            </aside>
          </div>
        ) : (
          <div className="h-full overflow-y-auto px-6 pt-5 pb-40">
            {showingResults ? (
              <>
                {searching && <p className="text-[13px] text-white/50 mb-4">Searching YouTube…</p>}
                {searchError && (
                  <ErrorNote className="mb-4" error={searchError} service="YouTube" onRetry={() => void runSearch(query)} />
                )}
                {!searching && !searchError && lastSearch && (
                  <h2 className="text-[15px] font-semibold mb-4">Results for “{lastSearch}”</h2>
                )}
                <VideoGrid videos={results} onPlay={play} />
              </>
            ) : (
              <>
                <div className="flex flex-wrap gap-2 mb-6">
                  {SUGGESTIONS.map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => void runSearch(s)}
                      className="h-8 px-3.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.16] text-[13px]"
                    >
                      {s}
                    </button>
                  ))}
                </div>

                {recent.length > 0 ? (
                  <>
                    <div className="flex items-center mb-4">
                      <h2 className="text-[15px] font-semibold">Recently watched</h2>
                      <button
                        type="button"
                        onClick={() => {
                          forgetRecent();
                          setRecent([]);
                        }}
                        className="ml-auto text-[12px] text-white/45 hover:text-white"
                      >
                        Clear history
                      </button>
                    </div>
                    <VideoGrid videos={recent} onPlay={play} />
                  </>
                ) : (
                  <div className="flex flex-col items-center justify-center text-center mt-20 gap-3">
                    <YouTubeLogo size={56} />
                    <p className="text-[16px] font-medium">Search for anything to watch</p>
                    <p className="text-[13px] text-white/50 max-w-md">
                      Type above, paste a link, or just ask — “Jarvis, play some jazz on YouTube.”
                    </p>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </motion.div>
  );
}

function VideoGrid({ videos, onPlay }: { videos: YouTubeVideo[]; onPlay: (v: YouTubeVideo) => void }) {
  return (
    <div className="grid gap-x-4 gap-y-6" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))' }}>
      {videos.map((v) => (
        <button key={v.id} type="button" onClick={() => onPlay(v)} className="text-left group">
          <Thumb video={v} className="w-full group-hover:brightness-110" />
          <p className="text-[14px] font-medium leading-snug mt-2.5 line-clamp-2">{v.title}</p>
          <p className="text-[12px] text-white/55 mt-1 truncate">{v.channel}</p>
          <p className="text-[12px] text-white/45">
            {[v.views && `${v.views} views`, v.published].filter(Boolean).join(' · ')}
          </p>
        </button>
      ))}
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
