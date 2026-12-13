'use client';

/**
 * Devices: Jarvis Speakers (ESP32-S3 AI Smart Speaker boards) on the local
 * network. Setup flashes and pairs a speaker over USB; after that it only needs
 * power. Each speaker is either its own Jarvis, answering "Jarvis" through the
 * server even with the desktop app closed, or an extra speaker that plays what
 * the computer or another speaker says.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import type { JarvisServerAccount, JarvisSpeaker } from '@/app/window-electron';
import { PageHeader } from '../PageHeader';
import { SpeakerSetup } from '../devices/SpeakerSetup';
import {
  firmwareAtLeast,
  setMuteComputer,
  signalLabel,
  speakersApi,
  speakerSetupSupported,
  useMuteComputer,
  useSpeakerHub,
} from '@/app/lib/speakers';
import { sfx } from '@/app/lib/sfx';

const BUY_URL = 'https://www.amazon.com/dp/B0FP5QYZM9?ref_=ppx_hzsearch_conn_dt_b_fed_asin_title_1';
const SPEAKER_ART = ['/assets/speakers/speaker-top.png', '/assets/speakers/speaker-grille.png'] as const;

interface DevicesPageProps {
  onNavigateHome: () => void;
}

function speakerLive(speaker: JarvisSpeaker | undefined, testingId: string | null) {
  if (!speaker) return false;
  return speaker.listening || speaker.hearsComputer || testingId === speaker.id;
}

export function DevicesPage({ onNavigateHome }: DevicesPageProps) {
  const { speakers, account, lastError } = useSpeakerHub();
  const [setupOpen, setSetupOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const supported = speakerSetupSupported();
  const online = speakers.filter((s) => s.online).length;
  const playingOnSpeaker = speakers.some((s) => s.hearsComputer);
  const muteComputer = useMuteComputer();
  const standalone = speakers.some((s) => s.mode === 'jarvis');
  const selected = speakers.find((s) => s.id === selectedId) ?? speakers[0] ?? null;
  const anyLive = speakers.some((s) => speakerLive(s, testingId));

  const openSetup = () => {
    if (!supported) return;
    sfx('click', 0.4);
    setSetupOpen(true);
  };

  const markTesting = (id: string) => {
    setTestingId(id);
    window.setTimeout(() => setTestingId((current) => (current === id ? null : current)), 2200);
  };

  return (
    <motion.div
      className="jv-page fixed inset-0 z-[50] flex flex-col"
      initial={{ x: '100%', filter: 'blur(24px)', opacity: 0 }}
      animate={{ x: 0, filter: 'blur(0px)', opacity: 1 }}
      exit={{ x: '-100%', filter: 'blur(24px)', opacity: 0 }}
      transition={{ duration: 0.36, ease: [0.3, 0, 0.1, 1] }}
    >
      <PageHeader
        title="Devices"
        onNavigateHome={onNavigateHome}
        right={
          <div className="flex items-center gap-4 font-mono text-[10px] uppercase tracking-widest text-white/40">
            {speakers.length > 0 && (
              <span className="text-cyan-300/80">
                {online} of {speakers.length} online
              </span>
            )}
            <Clock />
          </div>
        }
      />

      <div className="flex-1 overflow-y-auto px-5 py-4">
        <Hero
          supported={supported}
          speakers={speakers}
          testingId={testingId}
          anyLive={anyLive}
          onSetup={openSetup}
        />

        {standalone && <ServerAccountBanner account={account} lastError={lastError} />}

        <section className="mt-4">
          <div className="mb-3 flex flex-wrap items-center gap-3">
            <h2 className="font-mono text-[11px] uppercase tracking-[0.22em] text-white/70">Connected speakers</h2>
            <span className="rounded-full border border-cyan-400/30 bg-cyan-400/10 px-2 py-0.5 font-mono text-[9px] uppercase tracking-widest text-cyan-200">
              {speakers.length} {speakers.length === 1 ? 'device' : 'devices'}
            </span>
            {speakers.length > 0 && (
              <button
                type="button"
                aria-pressed={muteComputer}
                onClick={() => {
                  sfx('select', 0.3);
                  setMuteComputer(!muteComputer);
                }}
                className={`ml-auto flex items-center gap-2 rounded-lg border px-3 py-1.5 font-mono text-[9px] uppercase tracking-widest transition ${
                  muteComputer
                    ? 'border-amber-400/50 bg-amber-400/10 text-amber-300'
                    : 'border-white/10 text-white/50 hover:border-white/25 hover:text-white/80'
                }`}
              >
                <ComputerSoundIcon muted={muteComputer} className="h-3.5 w-3.5" />
                {muteComputer ? 'Computer muted' : 'Mute computer'}
              </button>
            )}
          </div>
          {muteComputer && speakers.length > 0 && (
            <p className="mb-3 text-center text-xs text-white/40">
              {playingOnSpeaker
                ? 'Jarvis only plays on your speakers.'
                : 'No speaker is playing this computer right now, so Jarvis still plays here.'}
            </p>
          )}

          {speakers.length === 0 ? (
            <EmptyState />
          ) : (
            <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.45fr)_minmax(280px,0.8fr)]">
              <div className="grid gap-4 md:grid-cols-2">
                {speakers.map((speaker, index) => (
                  <SpeakerCard
                    key={speaker.id}
                    speaker={speaker}
                    art={SPEAKER_ART[index % SPEAKER_ART.length]}
                    others={speakers.filter((s) => s.id !== speaker.id)}
                    selected={selected?.id === speaker.id}
                    live={speakerLive(speaker, testingId)}
                    onSelect={() => setSelectedId(speaker.id)}
                    onTested={() => markTesting(speaker.id)}
                  />
                ))}
              </div>
              {selected && (
                <SpeakerDetails
                  speaker={selected}
                  art={SPEAKER_ART[Math.max(0, speakers.findIndex((s) => s.id === selected.id)) % SPEAKER_ART.length]}
                  others={speakers.filter((s) => s.id !== selected.id)}
                  live={speakerLive(selected, testingId)}
                />
              )}
            </div>
          )}
        </section>
      </div>

      <AnimatePresence>{setupOpen && <SpeakerSetup onClose={() => setSetupOpen(false)} />}</AnimatePresence>
    </motion.div>
  );
}

function Clock() {
  const [label, setLabel] = useState('');
  useEffect(() => {
    const tick = () => setLabel(new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
    tick();
    const id = window.setInterval(tick, 15_000);
    return () => window.clearInterval(id);
  }, []);
  return <span>{label}</span>;
}

function Hero({
  supported,
  speakers,
  testingId,
  anyLive,
  onSetup,
}: {
  supported: boolean;
  speakers: JarvisSpeaker[];
  testingId: string | null;
  anyLive: boolean;
  onSetup: () => void;
}) {
  const leftLive = speakers[0] ? speakerLive(speakers[0], testingId) : false;
  const rightLive = speakers[1] ? speakerLive(speakers[1], testingId) : speakers.length === 1 && leftLive;
  const listening = speakers.some((s) => s.listening);
  const responding = speakers.some((s) => s.hearsComputer || s.listening);

  return (
    <section className="relative rounded-2xl border border-cyan-400/20">
      <div
        className="pointer-events-none absolute inset-0 overflow-hidden rounded-2xl"
        style={{
          background:
            'radial-gradient(ellipse 55% 80% at 58% 55%, rgba(0,180,255,0.16), transparent 68%), linear-gradient(180deg, rgba(4,14,32,0.95), rgba(2,6,16,0.98))',
        }}
      />
      <div className="relative grid items-center gap-6 px-6 py-6 lg:grid-cols-[minmax(240px,320px)_minmax(0,1fr)_180px]">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-[0.28em] text-cyan-300/70">Audio devices</p>
          <h2 className="mt-2 text-3xl font-semibold leading-none tracking-wide sm:text-4xl">
            <span className="text-white">JARVIS </span>
            <span className="text-cyan-300">SMART SPEAKERS</span>
          </h2>
          <p className="mt-3 max-w-sm text-sm leading-relaxed text-white/55">
            AI-powered voice assistants with crystal clear audio, far-field microphones, and immersive RGB lighting.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Feature icon="mic" label="Voice Assistant" />
            <Feature icon="wave" label="Noise Reduction" />
            <Feature icon="rgb" label="Surround RGB Lighting" />
            <Feature icon="display" label="Camera & Display Support" />
          </div>
          <div className="mt-5 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!supported}
              onClick={onSetup}
              className="rounded-lg bg-cyan-400 px-4 py-2.5 text-sm font-semibold text-[#041018] transition hover:brightness-110 disabled:opacity-40"
            >
              + Add speaker
            </button>
            <button
              type="button"
              disabled={!supported}
              onClick={onSetup}
              className="rounded-lg border border-cyan-300/40 bg-cyan-400/5 px-4 py-2.5 text-sm text-cyan-100 transition hover:border-cyan-300/70 disabled:opacity-40"
            >
              Pair new device
            </button>
            <BuyMenu />
          </div>
          {!supported && (
            <p className="mt-3 text-xs text-white/40">Speakers are set up from the Jarvis desktop app.</p>
          )}
        </div>

        <div className="flex items-center justify-center gap-2 sm:gap-6">
          <SpeakerVisual src={SPEAKER_ART[0]} live={leftLive} className="h-52 w-52 sm:h-64 sm:w-64" />
          <SpeakerVisual src={SPEAKER_ART[1]} live={rightLive} className="h-44 w-44 sm:h-56 sm:w-56" />
        </div>

        <div className="hidden text-right lg:block">
          <p className="font-mono text-[10px] uppercase leading-relaxed tracking-[0.18em] text-white/45">
            Compact AI speaker
            <br />
            for every room
          </p>
          <Waveform live={anyLive} />
          <ul className="mt-4 space-y-1.5 font-mono text-[10px] uppercase tracking-[0.2em]">
            <StatusLine on={listening} label="Listening" />
            <StatusLine on={listening} label="Understanding" />
            <StatusLine on={responding} label="Responding" />
          </ul>
        </div>
      </div>
    </section>
  );
}

function BuyMenu() {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onPointer);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onPointer);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label="Where to buy a speaker"
        onClick={() => {
          sfx('select', 0.3);
          setOpen((value) => !value);
        }}
        className="flex h-10 w-10 items-center justify-center rounded-lg border border-white/15 text-lg tracking-widest text-white/70 transition hover:border-cyan-300/40 hover:text-white"
      >
        ···
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="Where to buy"
          className="absolute left-0 top-full z-30 mt-2 w-72 rounded-xl border border-cyan-400/30 bg-[#07111c]/95 p-4 text-left shadow-[0_16px_50px_rgba(0,0,0,0.45)] backdrop-blur-md"
        >
          <p className="text-sm font-semibold text-white">Where to buy</p>
          <p className="mt-1 text-xs leading-relaxed text-white/55">
            Jarvis Speakers are the ESP32-S3 AI Smart Speaker board. Amazon has them.
          </p>
          <a
            href={BUY_URL}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => sfx('click', 0.4)}
            className="mt-3 block w-full rounded-lg bg-cyan-400 py-2 text-center text-sm font-semibold text-[#041018] transition hover:brightness-110"
          >
            Buy on Amazon
          </a>
        </div>
      )}
    </div>
  );
}

function SpeakerVisual({ src, live, className }: { src: string; live: boolean; className?: string }) {
  return (
    <div className={`relative ${className ?? ''}`}>
      {[0, 1, 2].map((ring) => (
        <span
          key={ring}
          className={`pointer-events-none absolute rounded-full border border-cyan-300/35 ${live ? 'speaker-ring-live' : ''}`}
          style={{
            inset: `${6 + ring * 10}%`,
            animationDelay: `${ring * 0.18}s`,
            boxShadow: ring === 0 ? '0 0 28px rgba(0,212,255,0.18)' : undefined,
          }}
        />
      ))}
      <div
        className={`pointer-events-none absolute bottom-[12%] left-1/2 h-8 w-[70%] -translate-x-1/2 rounded-full bg-cyan-400/25 blur-xl ${live ? 'opacity-100' : 'opacity-50'}`}
      />
      <img src={src} alt="" className="relative z-10 h-full w-full object-contain drop-shadow-[0_18px_24px_rgba(0,160,220,0.35)]" />
    </div>
  );
}

function Waveform({ live }: { live: boolean }) {
  return (
    <div className="mt-4 flex h-8 items-center justify-end gap-1" aria-hidden>
      {[0, 1, 2, 3, 4, 5, 6].map((bar) => (
        <span
          key={bar}
          className={`w-1 rounded-full bg-cyan-300/80 ${live ? 'speaker-wave-bar' : ''}`}
          style={{
            height: live ? '100%' : `${30 + (bar % 3) * 18}%`,
            animationDelay: `${bar * 0.08}s`,
            opacity: live ? 1 : 0.45,
          }}
        />
      ))}
    </div>
  );
}

function StatusLine({ on, label }: { on: boolean; label: string }) {
  return (
    <li className={on ? 'text-cyan-200' : 'text-white/30'}>
      <span className={`mr-2 inline-block h-1.5 w-1.5 rounded-full ${on ? 'bg-cyan-300 shadow-[0_0_8px_#67e8f9]' : 'bg-white/20'}`} />
      {label}
    </li>
  );
}

function Feature({ icon, label }: { icon: 'mic' | 'wave' | 'rgb' | 'display'; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-1 text-[11px] text-white/70">
      <FeatureIcon name={icon} />
      {label}
    </span>
  );
}

function EmptyState() {
  return (
    <div className="rounded-2xl border border-white/10 bg-white/[0.02] px-6 py-12 text-center">
      <h3 className="mb-2 text-lg font-semibold">No speakers connected yet</h3>
      <p className="mx-auto max-w-md text-sm leading-relaxed text-white/50">
        Plug a Jarvis Speaker into this computer and choose <span className="text-cyan-300">Add speaker</span>. Jarvis
        installs everything it needs and connects it to your Wi-Fi. After that it just needs power.
      </p>
    </div>
  );
}

function ServerAccountBanner({ account, lastError }: { account: JarvisServerAccount; lastError: string | null }) {
  const [pending, setPending] = useState(false);
  const canLink = typeof window !== 'undefined' && Boolean(window.electron?.auth?.linkServer);

  if (account.linked) {
    return (
      <div className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 text-xs text-white/55">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
        <span>
          Speakers answer as <span className="text-white/80">{account.email}</span>, even when this app is closed.
        </span>
        {lastError && <span className="text-amber-300/80">{lastError}</span>}
        <button
          onClick={() => void speakersApi().unlinkServer()}
          className="ml-auto font-mono text-[9px] uppercase tracking-widest text-white/35 hover:text-red-300"
        >
          Disconnect
        </button>
      </div>
    );
  }

  return (
    <div className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-amber-400/30 bg-amber-400/[0.06] px-4 py-3 text-xs text-amber-100/80">
      <span>
        {account.error ?? 'Speakers set to “Its own Jarvis” need the server connected to your account.'}{' '}
        {canLink
          ? 'Sign in once in your browser and they work even when this app is closed.'
          : 'Open the Jarvis desktop app to connect it.'}
      </span>
      {canLink && (
        <button
          disabled={pending}
          onClick={async () => {
            sfx('click', 0.4);
            setPending(true);
            await window.electron?.auth?.linkServer?.();
            setTimeout(() => setPending(false), 4000);
          }}
          className="ml-auto rounded-lg border border-amber-300/50 px-3 py-1.5 font-mono text-[10px] uppercase tracking-widest text-amber-200 transition hover:bg-amber-300/10 disabled:opacity-50"
        >
          {pending ? 'Finish in your browser…' : 'Connect server'}
        </button>
      )}
    </div>
  );
}

function SpeakerCard({
  speaker,
  art,
  others,
  selected,
  live,
  onSelect,
  onTested,
}: {
  speaker: JarvisSpeaker;
  art: string;
  others: JarvisSpeaker[];
  selected: boolean;
  live: boolean;
  onSelect: () => void;
  onTested: () => void;
}) {
  const api = speakersApi();
  const [volume, setVolume] = useState(speaker.volume);
  const [editing, setEditing] = useState(false);
  const [draftName, setDraftName] = useState(speaker.name);
  const [confirmForget, setConfirmForget] = useState(false);
  const [testState, setTestState] = useState<'idle' | 'sent' | 'failed'>('idle');
  const signal = signalLabel(speaker.rssi);
  const followName =
    speaker.follow === 'computer' ? 'This computer' : others.find((s) => s.id === speaker.follow)?.name ?? 'This computer';

  const test = async () => {
    const res = await api?.test(speaker.id);
    setTestState(res?.ok ? 'sent' : 'failed');
    if (res?.ok) onTested();
    setTimeout(() => setTestState('idle'), 2000);
  };

  const saveName = () => {
    setEditing(false);
    if (draftName.trim() && draftName.trim() !== speaker.name) void api?.update(speaker.id, { name: draftName.trim() });
    else setDraftName(speaker.name);
  };

  return (
    <article
      onClick={onSelect}
      className="cursor-pointer rounded-2xl border p-4 transition"
      style={{
        borderColor: selected ? 'rgba(34,211,238,0.7)' : speaker.online ? 'rgba(34,211,238,0.22)' : 'rgba(255,255,255,0.08)',
        background: 'linear-gradient(180deg, rgba(6,16,32,0.92), rgba(4,8,18,0.92))',
        boxShadow: selected ? '0 0 28px rgba(0,212,255,0.12)' : undefined,
      }}
    >
      <div className="mb-3 flex items-start gap-3">
        <SpeakerVisual src={art} live={live} className="h-16 w-16 shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            {editing ? (
              <input
                autoFocus
                value={draftName}
                maxLength={40}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => setDraftName(e.target.value)}
                onBlur={saveName}
                onKeyDown={(e) => e.key === 'Enter' && saveName()}
                className="w-full rounded border border-cyan-400/40 bg-black/50 px-2 py-0.5 text-sm text-white outline-none"
              />
            ) : (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setEditing(true);
                }}
                className="truncate text-left text-sm font-semibold hover:text-cyan-200"
                title="Rename"
              >
                {speaker.name}
              </button>
            )}
            <span onClick={(e) => e.stopPropagation()}>
              <Toggle
                on={speaker.enabled}
                label="Speaker on"
                onChange={(enabled) => {
                  sfx('select', 0.3);
                  void api?.update(speaker.id, { enabled });
                }}
              />
            </span>
          </div>
          <p className="mt-1 truncate text-xs text-white/45">
            {speaker.mode === 'jarvis' ? 'Its own Jarvis' : `Plays ${followName}`}
          </p>
          <div className="mt-1 flex items-center gap-1.5 font-mono text-[9px] uppercase tracking-widest">
            <span className={`h-1.5 w-1.5 rounded-full ${speaker.online ? 'bg-emerald-400' : 'bg-white/25'}`} />
            <span className={speaker.listening ? 'text-white' : speaker.online ? 'text-emerald-300/80' : 'text-white/35'}>
              {speaker.listening
                ? 'Talking'
                : speaker.hearsComputer
                  ? 'Playing'
                  : speaker.online
                    ? 'Online'
                    : 'Offline'}
            </span>
            {signal && (
              <>
                <SignalBars rssi={speaker.rssi} />
                <span className="text-white/35">{signal}</span>
              </>
            )}
          </div>
        </div>
      </div>

      {!speaker.online && (
        <p className="mb-3 text-xs leading-relaxed text-white/40">
          Looking for it on your network. Make sure it has power and is within range of your Wi-Fi.
        </p>
      )}

      <div className="mb-3 flex items-center gap-3" onClick={(e) => e.stopPropagation()}>
        <span className="font-mono text-[9px] uppercase tracking-widest text-white/35">Volume</span>
        <input
          type="range"
          min={0}
          max={100}
          value={volume}
          disabled={!speaker.online}
          onChange={(e) => setVolume(Number(e.target.value))}
          onPointerUp={() => void api?.update(speaker.id, { volume })}
          onKeyUp={() => void api?.update(speaker.id, { volume })}
          className="flex-1 accent-cyan-400 disabled:opacity-40"
        />
        <span className="w-8 text-right font-mono text-[10px] text-white/50">{volume}</span>
      </div>

      <div onClick={(e) => e.stopPropagation()}>
        <RolePicker speaker={speaker} others={others} />
      </div>

      <div className="flex items-center justify-between" onClick={(e) => e.stopPropagation()}>
        <div className="flex gap-2">
          <button
            onClick={() => void test()}
            disabled={!speaker.online}
            className="rounded-lg border border-cyan-400/30 px-3 py-1.5 font-mono text-[9px] uppercase tracking-widest text-cyan-200 transition hover:bg-cyan-400/10 disabled:opacity-35"
          >
            {testState === 'sent' ? 'Playing…' : testState === 'failed' ? 'Offline' : 'Test'}
          </button>
          {!speaker.online && (
            <button
              onClick={() => void api?.reconnect(speaker.id)}
              className="rounded-lg border border-white/10 px-3 py-1.5 font-mono text-[9px] uppercase tracking-widest text-white/60 hover:text-cyan-300"
            >
              Retry
            </button>
          )}
        </div>
        {confirmForget ? (
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-white/50">Forget?</span>
            <button
              onClick={() => void api?.remove(speaker.id)}
              className="font-mono text-[9px] uppercase tracking-widest text-red-300 hover:text-red-200"
            >
              Yes
            </button>
            <button
              onClick={() => setConfirmForget(false)}
              className="font-mono text-[9px] uppercase tracking-widest text-white/40 hover:text-white/70"
            >
              Keep
            </button>
          </div>
        ) : (
          <button
            onClick={() => setConfirmForget(true)}
            className="rounded-lg border border-red-400/30 px-3 py-1.5 font-mono text-[9px] uppercase tracking-widest text-red-300 transition hover:bg-red-400/10"
          >
            Forget
          </button>
        )}
      </div>

      <div className="mt-3 grid grid-cols-3 gap-2 border-t border-white/10 pt-3 font-mono text-[9px] uppercase tracking-widest text-white/35">
        <Stat label="Firmware" value={speaker.firmware ? `v${speaker.firmware}` : '—'} />
        <Stat label="IP address" value={speaker.ip || speaker.host || '—'} />
        <Stat label="Signal" value={signal ?? (speaker.online ? '—' : 'Offline')} />
      </div>
    </article>
  );
}

function SpeakerDetails({
  speaker,
  art,
  others,
  live,
}: {
  speaker: JarvisSpeaker;
  art: string;
  others: JarvisSpeaker[];
  live: boolean;
}) {
  const signal = signalLabel(speaker.rssi);
  const followName =
    speaker.follow === 'computer' ? 'This computer' : others.find((s) => s.id === speaker.follow)?.name ?? 'This computer';

  return (
    <aside className="rounded-2xl border border-cyan-400/20 bg-[#06101c]/80 p-4">
      <div className="mb-3 flex items-center justify-between">
        <h3 className="font-mono text-[10px] uppercase tracking-[0.22em] text-white/50">Speaker details</h3>
        <span className={`font-mono text-[9px] uppercase tracking-widest ${speaker.online ? 'text-emerald-300' : 'text-white/35'}`}>
          <span className={`mr-1.5 inline-block h-1.5 w-1.5 rounded-full ${speaker.online ? 'bg-emerald-400' : 'bg-white/25'}`} />
          {speaker.online ? 'Online' : 'Offline'}
        </span>
      </div>
      <div className="flex items-center gap-3">
        <SpeakerVisual src={art} live={live} className="h-24 w-24 shrink-0" />
        <div className="min-w-0">
          <p className="truncate text-base font-semibold">{speaker.name}</p>
          <p className="mt-0.5 text-xs text-white/45">
            {speaker.mode === 'jarvis' ? 'Answers on its own' : `Plays ${followName}`}
          </p>
        </div>
      </div>

      <dl className="mt-4 space-y-2 text-sm">
        <Detail label="IP address" value={speaker.ip || speaker.host || '—'} />
        <Detail label="Firmware" value={speaker.firmware ? `v${speaker.firmware}` : '—'} />
        <Detail
          label="Signal"
          value={
            speaker.rssi == null ? (
              signal ?? '—'
            ) : (
              <span className="inline-flex items-center gap-2">
                <SignalBars rssi={speaker.rssi} />
                {signal} ({speaker.rssi} dBm)
              </span>
            )
          }
        />
      </dl>

      <p className="mb-2 mt-5 font-mono text-[9px] uppercase tracking-[0.2em] text-white/35">Capabilities</p>
      <div className="grid grid-cols-2 gap-2">
        <Capability icon="mic" title="Dual microphones" detail="Far-field wake word" />
        <Capability icon="wave" title="AI speech" detail="Talks as Jarvis" />
        <Capability icon="rgb" title="Surround RGB" detail="Ring lights the room" />
        <Capability icon="wifi" title="2.4 GHz Wi-Fi" detail={signal ? `${signal} signal` : 'On your network'} />
      </div>
    </aside>
  );
}

function Detail({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-white/5 pb-2">
      <dt className="text-xs text-white/40">{label}</dt>
      <dd className="text-right font-mono text-xs text-cyan-100">{value}</dd>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <div>{label}</div>
      <div className="mt-0.5 truncate normal-case tracking-normal text-cyan-100/80">{value}</div>
    </div>
  );
}

function Capability({ icon, title, detail }: { icon: 'mic' | 'wave' | 'rgb' | 'wifi'; title: string; detail: string }) {
  return (
    <div className="rounded-xl border border-cyan-400/15 bg-cyan-400/[0.04] px-2.5 py-2">
      <FeatureIcon name={icon} />
      <p className="mt-1 text-xs font-medium text-white/85">{title}</p>
      <p className="text-[10px] leading-snug text-white/40">{detail}</p>
    </div>
  );
}

function RolePicker({ speaker, others }: { speaker: JarvisSpeaker; others: JarvisSpeaker[] }) {
  const api = speakersApi();
  const needsUpdate =
    speaker.online && !speaker.micAvailable && Boolean(speaker.firmware) && !firmwareAtLeast(speaker.firmware ?? '0', '1.1.0');
  const canAnswer = speaker.micAvailable || !speaker.online;
  const setRole = (mode: 'jarvis' | 'speaker') => {
    if (mode === speaker.mode) return;
    sfx('select', 0.3);
    void api.update(speaker.id, { mode });
  };
  const roleClass = (active: boolean) =>
    `flex-1 rounded-md px-2 py-1.5 font-mono text-[9px] uppercase tracking-widest transition disabled:opacity-35 ${
      active ? 'bg-cyan-400/15 text-cyan-200' : 'text-white/45 hover:text-white/75'
    }`;

  return (
    <div className="mb-3">
      <div className="mb-2 flex gap-1 rounded-lg border border-white/10 p-1">
        <button
          className={roleClass(speaker.mode === 'jarvis')}
          disabled={!canAnswer}
          title={canAnswer ? undefined : 'Update this speaker to use its microphones'}
          onClick={() => setRole('jarvis')}
        >
          Its own Jarvis
        </button>
        <button className={roleClass(speaker.mode === 'speaker')} onClick={() => setRole('speaker')}>
          Extra speaker
        </button>
      </div>

      {speaker.mode === 'jarvis' ? (
        <p className="text-[11px] leading-relaxed text-white/40">
          Say &ldquo;Jarvis&rdquo; near it and it answers by itself, as long as the Jarvis server is running.
        </p>
      ) : (
        <label className="flex items-center gap-2 text-[11px] text-white/40">
          <span className="shrink-0 font-mono text-[9px] uppercase tracking-widest">Plays</span>
          <select
            value={speaker.follow}
            onChange={(e) => {
              sfx('select', 0.3);
              void api.update(speaker.id, { follow: e.target.value });
            }}
            className="min-w-0 flex-1 rounded border border-white/10 bg-black/60 px-2 py-1 text-xs text-white/80 outline-none focus:border-cyan-400/40"
          >
            <option value="computer">This computer</option>
            {others.map((other) => (
              <option key={other.id} value={other.id}>
                {other.name}
              </option>
            ))}
          </select>
        </label>
      )}

      {needsUpdate && (
        <p className="mt-2 text-[11px] leading-relaxed text-white/40">
          To talk to Jarvis through this speaker, plug it into this computer and choose{' '}
          <span className="text-cyan-300">Add speaker</span> to update it.
        </p>
      )}
    </div>
  );
}

function Toggle({ on, label, onChange }: { on: boolean; label: string; onChange: (on: boolean) => void }) {
  return (
    <button
      role="switch"
      aria-checked={on}
      aria-label={label}
      title={label}
      onClick={() => onChange(!on)}
      className={`relative h-5 w-9 shrink-0 rounded-full transition ${on ? 'bg-cyan-400/80' : 'bg-white/15'}`}
    >
      <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${on ? 'left-[18px]' : 'left-0.5'}`} />
    </button>
  );
}

function SignalBars({ rssi }: { rssi: number | null }) {
  const level = rssi == null ? 0 : rssi >= -55 ? 4 : rssi >= -65 ? 3 : rssi >= -75 ? 2 : 1;
  return (
    <span className="inline-flex items-end gap-0.5" aria-hidden>
      {[1, 2, 3, 4].map((bar) => (
        <span
          key={bar}
          className={`w-0.5 rounded-sm ${bar <= level ? 'bg-emerald-400' : 'bg-white/15'}`}
          style={{ height: 3 + bar * 2 }}
        />
      ))}
    </span>
  );
}

function ComputerSoundIcon({ muted, className = '' }: { muted: boolean; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <rect x="2.5" y="4" width="13" height="9.5" rx="1.5" />
      <path d="M6 17.5h6M9 13.5v4" />
      {muted ? <path d="M18 8l4 4M22 8l-4 4" /> : <path d="M18.5 7.5a4 4 0 0 1 0 5M20.5 5.5a7 7 0 0 1 0 9" />}
    </svg>
  );
}

function FeatureIcon({ name }: { name: 'mic' | 'wave' | 'rgb' | 'display' | 'wifi' }) {
  const common = { viewBox: '0 0 24 24', width: 14, height: 14, fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, className: 'text-cyan-300' };
  if (name === 'mic') {
    return (
      <svg {...common}>
        <rect x="9" y="3" width="6" height="11" rx="3" />
        <path d="M6 11a6 6 0 0 0 12 0M12 17v4" strokeLinecap="round" />
      </svg>
    );
  }
  if (name === 'wave') {
    return (
      <svg {...common}>
        <path d="M3 12h2l2-5 3 10 3-7 2 2h6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (name === 'rgb') {
    return (
      <svg {...common}>
        <circle cx="12" cy="12" r="3" />
        <path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4" strokeLinecap="round" />
      </svg>
    );
  }
  if (name === 'wifi') {
    return (
      <svg {...common}>
        <path d="M5 10a10 10 0 0 1 14 0M8 13a6 6 0 0 1 8 0" strokeLinecap="round" />
        <circle cx="12" cy="17" r="1" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <rect x="3" y="5" width="18" height="12" rx="2" />
      <path d="M8 21h8" strokeLinecap="round" />
    </svg>
  );
}
