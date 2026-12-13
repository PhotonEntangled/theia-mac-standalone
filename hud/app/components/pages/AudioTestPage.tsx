'use client';

/**
 * The Audio Lab: type a script, hear it in the Jarvis voice, save it.
 *
 * The voice is made on this computer by the local voice engine (Pocket TTS
 * with the saved Jarvis voice). Nothing is sent to a speech service and
 * nothing is billed, so there is one engine and no provider switch.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { PageHeader } from '../PageHeader';
import { localVoiceState, synthLocal, type VoiceSetupState } from '../../lib/localSpeech';
import { sfx } from '../../lib/sfx';

interface Props {
  onNavigateHome: () => void;
}

const MAX_CHARS = 5000;
const BARS = 96;

const SAMPLES = [
  'Good evening, sir. All systems are online and ready for your command.',
  'The print finished eleven minutes ago. I took the liberty of cooling the bed.',
  'I have run the numbers twice. I would not recommend a third attempt.',
];

function fileName(text: string): string {
  const base = text.slice(0, 40).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return `jarvis-${base || 'speech'}.wav`;
}

/** Peak level per bar across the clip, 0..1, for the waveform. */
async function peaksOf(blob: Blob): Promise<{ peaks: number[]; seconds: number }> {
  const ctx = new AudioContext();
  try {
    const audio = await ctx.decodeAudioData(await blob.arrayBuffer());
    const data = audio.getChannelData(0);
    const step = Math.max(1, Math.floor(data.length / BARS));
    const peaks: number[] = [];
    for (let i = 0; i < BARS; i++) {
      let peak = 0;
      const end = Math.min(data.length, (i + 1) * step);
      for (let j = i * step; j < end; j += 8) peak = Math.max(peak, Math.abs(data[j]));
      peaks.push(peak);
    }
    const loudest = Math.max(0.05, ...peaks);
    return { peaks: peaks.map((p) => p / loudest), seconds: audio.duration };
  } finally {
    void ctx.close();
  }
}

const ENGINE_LABEL: Record<VoiceSetupState['phase'], string> = {
  ready: 'Voice engine ready',
  loading: 'Voice engine loading',
  starting: 'Voice engine starting',
  installing: 'Installing voice engine',
  unavailable: 'Voice engine unavailable',
};

export function AudioTestPage({ onNavigateHome }: Props) {
  const [text, setText] = useState(SAMPLES[0]);
  const [engine, setEngine] = useState<VoiceSetupState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [clip, setClip] = useState<{ blob: Blob; url: string; peaks: number[]; seconds: number; madeIn: number; text: string } | null>(null);
  const [progress, setProgress] = useState(0);
  const [playing, setPlaying] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const clipUrlRef = useRef<string | null>(null);

  // Keep an eye on the engine while it is getting ready; relax once it is.
  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    const check = async () => {
      const state = await localVoiceState();
      if (!alive) return;
      setEngine(state);
      timer = window.setTimeout(check, state.phase === 'ready' ? 15_000 : 1500);
    };
    void check();
    return () => {
      alive = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => () => {
    if (clipUrlRef.current) URL.revokeObjectURL(clipUrlRef.current);
  }, []);

  const generate = useCallback(async (): Promise<typeof clip> => {
    const script = text.trim();
    if (!script) {
      setError('Type something for Jarvis to say.');
      return null;
    }
    setError(null);
    setBusy(true);
    const started = performance.now();
    try {
      const blob = await synthLocal(script, { waitMs: 60_000 });
      const { peaks, seconds } = await peaksOf(blob);
      if (clipUrlRef.current) URL.revokeObjectURL(clipUrlRef.current);
      const url = URL.createObjectURL(blob);
      clipUrlRef.current = url;
      const made = { blob, url, peaks, seconds, madeIn: (performance.now() - started) / 1000, text: script };
      setClip(made);
      setProgress(0);
      return made;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      setBusy(false);
    }
  }, [text]);

  const current = clip && clip.text === text.trim() ? clip : null;

  const speak = useCallback(async () => {
    sfx('click', 0.4);
    const el = audioRef.current;
    if (playing && el) {
      el.pause();
      return;
    }
    const ready = current ?? (await generate());
    if (!ready || !audioRef.current) return;
    const player = audioRef.current;
    if (player.src !== ready.url) player.src = ready.url;
    try {
      await player.play();
    } catch {
      setError('Playback was blocked. Press Speak again.');
    }
  }, [current, generate, playing]);

  const save = useCallback(async () => {
    sfx('click', 0.4);
    const ready = current ?? (await generate());
    if (!ready) return;
    const a = document.createElement('a');
    a.href = ready.url;
    a.download = fileName(ready.text);
    document.body.appendChild(a);
    a.click();
    a.remove();
  }, [current, generate]);

  const seek = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = audioRef.current;
    if (!el || !current || !Number.isFinite(el.duration)) return;
    const box = e.currentTarget.getBoundingClientRect();
    el.currentTime = Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)) * el.duration;
  };

  const phase = engine?.phase ?? 'starting';
  const ready = phase === 'ready';
  const dot = ready ? 'var(--hud-mint)' : phase === 'unavailable' ? 'var(--hud-red)' : 'var(--hud-amber)';
  const glass = {
    background: 'linear-gradient(165deg, rgba(255,255,255,0.09), rgba(255,255,255,0.02) 42%, rgba(255,255,255,0.04)), var(--hud-glass)',
    border: '1px solid rgba(255,255,255,0.10)',
    boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.16), 0 18px 44px rgba(0,0,0,0.34)',
    backdropFilter: 'blur(22px) saturate(170%)',
    WebkitBackdropFilter: 'blur(22px) saturate(170%)',
  } as const;

  return (
    <motion.div
      className="fixed inset-0 z-[50] flex flex-col overflow-hidden"
      style={{ background: '#020814' }}
      initial={{ x: '100%', opacity: 0 }}
      animate={{ x: 0, opacity: 1 }}
      exit={{ x: '-100%', opacity: 0 }}
      transition={{ duration: 0.5, ease: [0.4, 0, 0.2, 1] }}
    >
      <div
        className="pointer-events-none absolute inset-0"
        style={{ background: 'radial-gradient(ellipse 80% 50% at 50% 0%, rgba(var(--accent-rgb),0.14) 0%, transparent 55%), radial-gradient(ellipse 60% 40% at 85% 100%, rgba(var(--accent-rgb),0.08) 0%, transparent 50%)' }}
      />

      <PageHeader
        title="Audio Lab"
        onNavigateHome={onNavigateHome}
        accent="cyan"
        subtitle="Type a script and hear it in the Jarvis voice."
      />

      <div className="relative flex flex-1 items-start justify-center overflow-y-auto px-6 pb-10 pt-6">
        <div className="flex w-full max-w-3xl flex-col gap-5">
          {/* Engine status */}
          <div className="flex items-center gap-3 rounded-2xl px-4 py-3" style={glass} role="status" aria-live="polite">
            <span className="relative flex h-2.5 w-2.5 shrink-0">
              {!ready && phase !== 'unavailable' && <span className="absolute inline-flex h-full w-full animate-ping rounded-full opacity-60" style={{ background: dot }} />}
              <span className="relative inline-flex h-2.5 w-2.5 rounded-full" style={{ background: dot, boxShadow: `0 0 10px ${dot}` }} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="hud-font text-[12px] font-semibold uppercase tracking-[0.16em]" style={{ color: 'var(--hud-ink)' }}>
                {ENGINE_LABEL[phase]}
              </div>
              <div className="truncate text-[12px]" style={{ color: 'var(--hud-ink-dim)' }}>
                {ready ? (engine?.detail || 'Kokoro-82M · af_heart · Parakeet-TDT') : engine?.detail ?? 'Checking…'}
              </div>
            </div>
          </div>

          {/* Script */}
          <div className="rounded-2xl p-4" style={glass}>
            <div className="mb-2 flex items-baseline justify-between">
              <label htmlFor="audio-lab-script" className="hud-font text-[10px] font-semibold uppercase tracking-[0.2em]" style={{ color: 'rgba(var(--accent-rgb),0.85)' }}>
                Script
              </label>
              <span className="hud-num text-[11px]" style={{ color: text.length > MAX_CHARS * 0.95 ? 'var(--hud-red)' : 'var(--hud-ink-faint)' }}>
                {text.length} / {MAX_CHARS}
              </span>
            </div>
            <textarea
              id="audio-lab-script"
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={6}
              maxLength={MAX_CHARS}
              placeholder="Type what you want Jarvis to say…"
              className="w-full resize-y rounded-xl bg-transparent px-1 py-1 text-[15px] leading-relaxed outline-none"
              style={{ color: 'var(--hud-ink)', minHeight: 140 }}
            />
            <div className="mt-2 flex flex-wrap gap-1.5">
              {SAMPLES.map((sample, i) => (
                <button key={i} type="button" className="hud-chip" style={{ fontSize: 11.5, padding: '4px 10px' }} onClick={() => setText(sample)}>
                  {sample.split(/[.,]/)[0]}…
                </button>
              ))}
            </div>
          </div>

          {/* Waveform */}
          <div className="rounded-2xl p-4" style={glass}>
            <div
              role="slider"
              aria-label="Position in the clip"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(progress * 100)}
              tabIndex={current ? 0 : -1}
              onClick={seek}
              onKeyDown={(e) => {
                const el = audioRef.current;
                if (!el || !current) return;
                if (e.key === 'ArrowRight') el.currentTime = Math.min(el.duration, el.currentTime + 1);
                if (e.key === 'ArrowLeft') el.currentTime = Math.max(0, el.currentTime - 1);
              }}
              className="flex h-24 items-center gap-[2px]"
              style={{ cursor: current ? 'pointer' : 'default' }}
            >
              {Array.from({ length: BARS }, (_, i) => {
                const level = current ? current.peaks[i] : busy ? 0.25 + 0.2 * Math.sin(i / 3) : 0.06;
                const played = current ? i / BARS < progress : false;
                return (
                  <span
                    key={i}
                    className={busy ? 'animate-pulse' : undefined}
                    style={{
                      flex: 1,
                      height: `${Math.max(4, level * 100)}%`,
                      borderRadius: 2,
                      background: played ? 'rgb(var(--accent-rgb))' : current ? 'rgba(var(--accent-rgb),0.35)' : 'rgba(255,255,255,0.12)',
                      boxShadow: played ? '0 0 8px rgba(var(--accent-rgb),0.7)' : undefined,
                      animationDelay: busy ? `${(i % 12) * 60}ms` : undefined,
                      transition: 'height .35s cubic-bezier(.2,.8,.2,1), background-color .15s',
                    }}
                  />
                );
              })}
            </div>
            <div className="hud-num mt-2 flex justify-between text-[11px]" style={{ color: 'var(--hud-ink-faint)' }}>
              <span>
                {busy ? 'Jarvis is recording the line…' : current ? `${current.seconds.toFixed(1)}s of audio` : clip ? 'The script changed. Generate again to hear it.' : 'Nothing generated yet.'}
              </span>
              {current && <span>made in {current.madeIn.toFixed(1)}s · {(current.blob.size / 1024).toFixed(0)} KB</span>}
            </div>
          </div>

          {/* Actions */}
          <div className="flex flex-wrap gap-2">
            <button type="button" className="hud-btn primary" style={{ flex: 1, minWidth: 140, minHeight: 44 }} disabled={busy || !text.trim()} onClick={() => void speak()}>
              {busy ? 'Working…' : playing ? 'Pause' : current ? 'Play' : 'Speak'}
            </button>
            <button type="button" className="hud-btn" style={{ flex: 1, minWidth: 140, minHeight: 44 }} disabled={busy || !text.trim()} onClick={() => { sfx('click', 0.4); void generate(); }}>
              {current ? 'Generate again' : 'Generate'}
            </button>
            <button type="button" className="hud-btn" style={{ flex: 1, minWidth: 140, minHeight: 44 }} disabled={busy || !text.trim()} onClick={() => void save()}>
              Save audio (.wav)
            </button>
          </div>

          {error && (
            <p role="alert" className="rounded-xl px-3 py-2 text-[12.5px]" style={{ background: 'rgba(255,90,110,0.1)', border: '1px solid rgba(255,90,110,0.35)', color: '#ffd6dc' }}>
              {error}
            </p>
          )}

          <audio
            ref={audioRef}
            className="hidden"
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => { setPlaying(false); setProgress(0); }}
            onTimeUpdate={(e) => {
              const el = e.currentTarget;
              if (Number.isFinite(el.duration) && el.duration > 0) setProgress(el.currentTime / el.duration);
            }}
          />
        </div>
      </div>
    </motion.div>
  );
}
