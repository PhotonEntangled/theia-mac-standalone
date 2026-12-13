'use client';

import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import type { JarvisWifiInfo, JarvisWifiNetwork } from '@/app/window-electron';
import { newPairingToken, speakersApi } from '@/app/lib/speakers';
import {
  FlashError,
  flashSpeaker,
  loadFirmwareManifest,
  probeSpeaker,
  provisionSpeaker,
  requestSpeakerPort,
  scanWithSpeaker,
  waitForSpeakerPort,
  webSerialAvailable,
  type SpeakerInfo,
} from '@/app/lib/speakerSerial';

const ACCENT = '#22d3ee';

type Step =
  | { kind: 'plug' }
  | { kind: 'detecting' }
  | { kind: 'network' }
  | { kind: 'password' }
  | { kind: 'installing'; progress: number }
  | { kind: 'joining' }
  | { kind: 'done'; name: string; id: string }
  | { kind: 'error'; title: string; detail: string; retry: 'plug' | 'password' };

interface Props {
  onClose: () => void;
}

const FLASH_MESSAGES: Record<FlashError['code'], { title: string; detail: string }> = {
  no_firmware: {
    title: 'Speaker software missing',
    detail: 'This copy of Jarvis does not include the speaker software. Update Jarvis and try again.',
  },
  corrupt_firmware: {
    title: 'Speaker software damaged',
    detail: 'The speaker software in this copy of Jarvis failed its check. Reinstall Jarvis and try again.',
  },
  wrong_chip: {
    title: 'Not a Jarvis Speaker',
    detail: 'The device on USB is a different kind of board. Plug in the ESP32-S3 AI Smart Speaker board.',
  },
  connect_failed: {
    title: 'Could not reach the speaker',
    detail:
      'Unplug the speaker, hold its BOOT button, plug it back in, then release the button and try again.',
  },
  write_failed: {
    title: 'Installation interrupted',
    detail: 'Keep the speaker plugged in and try again. Nothing is damaged; it simply starts over.',
  },
};

function bandNote(network: JarvisWifiNetwork | undefined): string | null {
  if (!network) return null;
  if (network.band === '5') return '5 GHz only — the speaker cannot join this one.';
  if (network.band === 'both') return '2.4 + 5 GHz';
  if (network.band === '2.4') return '2.4 GHz';
  return null;
}

export function SpeakerSetup({ onClose }: Props) {
  const [step, setStep] = useState<Step>({ kind: 'plug' });
  const [wifi, setWifi] = useState<JarvisWifiInfo | null>(null);
  const [speakerNetworks, setSpeakerNetworks] = useState<JarvisWifiNetwork[] | null>(null);
  const [ssid, setSsid] = useState('');
  const [typingSsid, setTypingSsid] = useState(false);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [name, setName] = useState('Jarvis Speaker');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const portRef = useRef<SerialPort | null>(null);
  const infoRef = useRef<SpeakerInfo | null>(null);
  const busy = step.kind === 'detecting' || step.kind === 'installing' || step.kind === 'joining';

  // The desktop's view of Wi-Fi takes several seconds on macOS; start now.
  useEffect(() => {
    let alive = true;
    void window.electron?.speakers
      ?.wifi()
      .then((info) => {
        if (alive) setWifi(info);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const rank = (n: JarvisWifiNetwork) => (n.ssid === wifi?.current ? 0 : n.band === '5' ? 2 : 1);
  const networks = [...(speakerNetworks ?? wifi?.networks ?? [])].sort(
    (a, b) => rank(a) - rank(b) || a.ssid.localeCompare(b.ssid),
  );

  const current = wifi?.current ? networks.find((n) => n.ssid === wifi.current) : undefined;
  const computerOn5GhzOnly = wifi?.currentBand === '5' && (!current || current.band === '5');
  const recommended = current && current.band !== '5' ? current.ssid : null;

  const findSpeaker = async () => {
    if (!webSerialAvailable()) {
      setStep({ kind: 'error', title: 'USB not available', detail: 'Speaker setup needs the Jarvis desktop app.', retry: 'plug' });
      return;
    }
    const port = await requestSpeakerPort();
    if (!port) {
      setStep({
        kind: 'error',
        title: 'No speaker found',
        detail:
          'Plug the speaker into this computer with a USB-C cable that carries data (some cables only charge), then try again.',
        retry: 'plug',
      });
      return;
    }
    portRef.current = port;
    setStep({ kind: 'detecting' });

    const [info, manifest] = await Promise.all([probeSpeaker(port), loadFirmwareManifest()]);
    infoRef.current = info;
    if (!info && !manifest) {
      setStep({ kind: 'error', ...FLASH_MESSAGES.no_firmware, retry: 'plug' });
      return;
    }
    if (info) {
      if (info.name) setName(info.name);
      // Already running Jarvis: let the speaker list what it can actually join.
      const heard = await scanWithSpeaker(port);
      if (heard.length) setSpeakerNetworks(heard);
    }
    setFieldError(null);
    setStep({ kind: 'network' });
  };

  // With names hidden and nothing heard by the speaker, typing is the only way.
  const mustType = !!wifi?.namesHidden && networks.length === 0;
  const typing = typingSsid || mustType;
  const selected = ssid || (typing ? '' : recommended ?? '');

  const chooseNetwork = () => {
    const chosen = networks.find((n) => n.ssid === selected);
    if (!selected.trim()) {
      setFieldError('Choose a network or type its name.');
      return;
    }
    if (chosen?.band === '5') {
      setFieldError('That network is 5 GHz only. Choose its 2.4 GHz network instead.');
      return;
    }
    setSsid(selected.trim());
    setFieldError(null);
    setStep({ kind: 'password' });
  };

  const install = async () => {
    const port = portRef.current;
    if (!port) return setStep({ kind: 'plug' });
    setFieldError(null);

    const manifest = await loadFirmwareManifest();
    let target: SerialPort | null = port;
    const upToDate = !!infoRef.current && !!manifest && infoRef.current.fw === manifest.version;
    if (!upToDate) {
      setStep({ kind: 'installing', progress: 0 });
      try {
        await flashSpeaker(port, (progress) => setStep({ kind: 'installing', progress }));
      } catch (err) {
        const code = err instanceof FlashError ? err.code : 'write_failed';
        setStep({ kind: 'error', ...FLASH_MESSAGES[code], retry: 'plug' });
        return;
      }
      target = await waitForSpeakerPort(port);
      if (!target || !(await probeSpeaker(target, 8000))) {
        setStep({
          kind: 'error',
          title: 'Speaker did not restart',
          detail: 'Unplug the speaker, plug it back in, and run setup again. The software is already installed.',
          retry: 'plug',
        });
        return;
      }
      portRef.current = target;
    }

    setStep({ kind: 'joining' });
    const token = newPairingToken();
    const result = await provisionSpeaker(target, { ssid: ssid.trim(), password, token, name: name.trim() || 'Jarvis Speaker' });

    if (!result.ok || !result.info) {
      if (result.error === 'wrong_password') {
        setFieldError('The speaker could not join with that password. Check it and try again.');
        setStep({ kind: 'password' });
      } else if (result.error === 'network_not_found') {
        const heard = await scanWithSpeaker(target);
        if (heard.length) setSpeakerNetworks(heard);
        setFieldError(`The speaker cannot see “${ssid}”. Pick one of the networks it can hear.`);
        setSsid('');
        setTypingSsid(false);
        setStep({ kind: 'network' });
      } else {
        setStep({
          kind: 'error',
          title: 'Could not connect',
          detail: 'The speaker did not get online in time. Make sure it is near your router and try again.',
          retry: 'password',
        });
      }
      return;
    }

    const info = result.info;
    const saved = await speakersApi()?.add({
      id: info.id,
      name: info.name || name,
      host: info.host,
      ip: info.ip,
      token,
    });
    if (!saved?.ok) {
      setStep({ kind: 'error', title: 'Could not save the speaker', detail: saved?.error ?? 'Try again.', retry: 'password' });
      return;
    }
    setStep({ kind: 'done', name: info.name || name, id: info.id });
  };

  return (
    <motion.div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 backdrop-blur-sm"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onClick={() => !busy && onClose()}
    >
      <motion.div
        className="w-[min(520px,92vw)] rounded-xl border border-cyan-400/20 bg-[#030810]/95 p-6 shadow-2xl"
        initial={{ y: 16, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-5 flex items-center justify-between">
          <span className="font-mono text-[10px] uppercase tracking-[0.2em]" style={{ color: ACCENT }}>
            Set up speaker
          </span>
          {!busy && (
            <button onClick={onClose} className="font-mono text-[9px] uppercase tracking-widest text-white/35 hover:text-white/70">
              Close
            </button>
          )}
        </div>

        {step.kind === 'plug' && (
          <Section title="Plug in your speaker" body="Connect the speaker to this computer with a USB-C cable. Use a cable that carries data — some only charge.">
            <Primary onClick={findSpeaker}>Find speaker</Primary>
          </Section>
        )}

        {step.kind === 'detecting' && <Working title="Found it" body="Checking your speaker…" />}

        {step.kind === 'network' && (
          <Section title="Choose a Wi-Fi network" body="The speaker connects to Jarvis over your home Wi-Fi. Pick the same network as this computer.">
            {computerOn5GhzOnly && !speakerNetworks && (
              <Note>
                This computer is on a 5 GHz network. The speaker needs 2.4 GHz — most routers offer both, often with a name
                ending in “2.4G”.
              </Note>
            )}
            {wifi?.namesHidden && !speakerNetworks && networks.length === 0 && (
              <Note>Your computer keeps network names private, so type the name of your Wi-Fi network.</Note>
            )}
            {!typing && (
              <div className="mb-3 max-h-56 overflow-y-auto rounded-lg border border-white/10">
                {!wifi && !speakerNetworks && <div className="p-3 text-xs text-white/40">Looking for networks…</div>}
                {networks.map((n) => (
                  <button
                    key={n.ssid}
                    onClick={() => setSsid(n.ssid)}
                    disabled={n.band === '5'}
                    className={`flex w-full items-center justify-between px-3 py-2.5 text-left text-sm transition ${
                      selected === n.ssid ? 'bg-cyan-400/10 text-cyan-200' : 'text-white/80 hover:bg-white/5'
                    } ${n.band === '5' ? 'opacity-40' : ''}`}
                  >
                    <span className="truncate">
                      {n.ssid}
                      {n.ssid === recommended && (
                        <span className="ml-2 font-mono text-[9px] uppercase tracking-widest text-cyan-300">Recommended</span>
                      )}
                    </span>
                    <span className="ml-3 shrink-0 font-mono text-[9px] uppercase tracking-widest text-white/35">
                      {bandNote(n)}
                      {n.secure ? '' : ' · open'}
                    </span>
                  </button>
                ))}
              </div>
            )}
            {typing && (
              <input
                autoFocus
                value={ssid}
                onChange={(e) => setSsid(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && chooseNetwork()}
                placeholder="Network name"
                className="mb-3 w-full rounded-lg border border-white/15 bg-black/40 px-3 py-2.5 text-sm text-white outline-none focus:border-cyan-400/50"
              />
            )}
            {!mustType && (
              <button
                onClick={() => {
                  setTypingSsid(!typingSsid);
                  setSsid('');
                }}
                className="mb-4 block font-mono text-[9px] uppercase tracking-widest text-white/40 hover:text-cyan-300"
              >
                {typingSsid ? 'Pick from the list' : 'Type a network name instead'}
              </button>
            )}
            {fieldError && <ErrorText>{fieldError}</ErrorText>}
            <Primary onClick={chooseNetwork}>Next</Primary>
          </Section>
        )}

        {step.kind === 'password' && (
          <Section title={`Join “${ssid}”`} body="Enter the Wi-Fi password and give the speaker a name you will recognise.">
            <label className="mb-1 block font-mono text-[9px] uppercase tracking-widest text-white/40">Wi-Fi password</label>
            <div className="mb-3 flex gap-2">
              <input
                autoFocus
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void install()}
                className="flex-1 rounded-lg border border-white/15 bg-black/40 px-3 py-2.5 text-sm text-white outline-none focus:border-cyan-400/50"
              />
              <button
                onClick={() => setShowPassword(!showPassword)}
                className="rounded-lg border border-white/10 px-3 font-mono text-[9px] uppercase tracking-widest text-white/50 hover:text-white"
              >
                {showPassword ? 'Hide' : 'Show'}
              </button>
            </div>
            <label className="mb-1 block font-mono text-[9px] uppercase tracking-widest text-white/40">Speaker name</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={40}
              placeholder="Living Room"
              className="mb-4 w-full rounded-lg border border-white/15 bg-black/40 px-3 py-2.5 text-sm text-white outline-none focus:border-cyan-400/50"
            />
            {fieldError && <ErrorText>{fieldError}</ErrorText>}
            <div className="flex items-center gap-3">
              <button
                onClick={() => {
                  setFieldError(null);
                  setStep({ kind: 'network' });
                }}
                className="font-mono text-[9px] uppercase tracking-widest text-white/40 hover:text-white/70"
              >
                Back
              </button>
              <Primary onClick={install}>Set up speaker</Primary>
            </div>
          </Section>
        )}

        {step.kind === 'installing' && (
          <div>
            <Working title="Installing Jarvis on your speaker" body="Keep it plugged in. This takes about a minute." />
            <div className="mt-4 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full bg-gradient-to-r from-cyan-500 to-cyan-300 transition-[width] duration-300"
                style={{ width: `${Math.round(step.progress * 100)}%` }}
              />
            </div>
            <div className="mt-2 text-right font-mono text-[10px] text-white/40">{Math.round(step.progress * 100)}%</div>
          </div>
        )}

        {step.kind === 'joining' && <Working title={`Connecting to “${ssid}”`} body="The speaker is joining your Wi-Fi…" />}

        {step.kind === 'done' && (
          <Section title={`${step.name} is ready`} body="">
            <ol className="mb-5 space-y-2 text-sm text-white/70">
              <li>1. Unplug the speaker from this computer.</li>
              <li>2. Plug it into any USB-C power adapter where you want it.</li>
              <li>3. Its light ring glows soft cyan when it is connected. Jarvis then speaks through it automatically.</li>
            </ol>
            <p className="mb-5 text-xs text-white/40">
              You can test it, change its volume or turn it off from the Devices page at any time.
            </p>
            <Primary onClick={onClose}>Done</Primary>
          </Section>
        )}

        {step.kind === 'error' && (
          <Section title={step.title} body={step.detail}>
            <Primary onClick={() => setStep({ kind: step.retry })}>Try again</Primary>
          </Section>
        )}
      </motion.div>
    </motion.div>
  );
}

function Section({ title, body, children }: { title: string; body: string; children?: React.ReactNode }) {
  return (
    <div>
      <h2 className="mb-2 text-lg font-semibold text-white">{title}</h2>
      {body && <p className="mb-4 text-sm leading-relaxed text-white/55">{body}</p>}
      {children}
    </div>
  );
}

function Working({ title, body }: { title: string; body: string }) {
  return (
    <div className="flex items-start gap-4">
      <div className="mt-1 h-5 w-5 shrink-0 animate-spin rounded-full border-2 border-cyan-400/20 border-t-cyan-300" />
      <div>
        <h2 className="mb-1 text-lg font-semibold text-white">{title}</h2>
        <p className="text-sm text-white/55">{body}</p>
      </div>
    </div>
  );
}

function Primary({ onClick, children }: { onClick: () => void | Promise<void>; children: React.ReactNode }) {
  return (
    <button
      onClick={() => void onClick()}
      className="rounded-lg bg-gradient-to-r from-cyan-600 to-cyan-400 px-5 py-2.5 text-sm font-semibold text-black transition hover:brightness-110"
    >
      {children}
    </button>
  );
}

function Note({ children }: { children: React.ReactNode }) {
  return <p className="mb-3 rounded-lg border border-amber-400/25 bg-amber-400/10 px-3 py-2 text-xs text-amber-100/90">{children}</p>;
}

function ErrorText({ children }: { children: React.ReactNode }) {
  return <p className="mb-3 text-xs text-red-300">{children}</p>;
}
