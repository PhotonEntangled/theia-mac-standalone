'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { listMicrophones, openMicrophone, type MicChoice } from '../../lib/microphone';
import { sfx } from '../../lib/sfx';

/**
 * Settings → Jarvis → Microphone.
 *
 * Lists the microphones on this computer and shows a live level for the one
 * selected, so a person can see at a glance whether it hears them. Jarvis and
 * the wake word both listen on whatever is chosen here.
 */
export function MicrophonePicker({
  deviceId,
  label,
  onChange,
}: {
  deviceId?: string;
  label?: string;
  onChange: (choice: { micDeviceId: string; micLabel: string }) => void;
}) {
  const [mics, setMics] = useState<MicChoice[]>([]);
  const [opened, setOpened] = useState('');

  // The list, kept current as things are plugged in and pulled out.
  useEffect(() => {
    let alive = true;
    const refresh = () => void listMicrophones().then((list) => { if (alive) setMics(list); });
    refresh();
    navigator.mediaDevices?.addEventListener?.('devicechange', refresh);
    return () => {
      alive = false;
      navigator.mediaDevices?.removeEventListener?.('devicechange', refresh);
    };
  }, []);

  // Names only appear once access has been allowed, so the list is read again when the meter opens.
  const onOpened = useCallback((name: string) => {
    setOpened(name);
    void listMicrophones().then(setMics);
  }, []);

  const usingDefault = !deviceId && !label;
  const selected = (mic: MicChoice) => (label ? mic.label === label : mic.deviceId === deviceId);
  const pick = (micDeviceId: string, micLabel: string) => {
    sfx('select', 0.5);
    onChange({ micDeviceId, micLabel });
  };

  const option = (key: string, name: string, note: string | null, on: boolean, choose: () => void) => (
    <button
      key={key}
      type="button"
      role="radio"
      aria-checked={on}
      onClick={choose}
      className={`flex w-full items-center gap-3 rounded-md px-3 py-2.5 text-left transition-colors ${on ? 'bg-[rgba(var(--accent-rgb),0.16)]' : 'hover:bg-white/[0.04]'}`}
    >
      <span
        aria-hidden
        className={`h-3 w-3 shrink-0 rounded-full border ${on ? 'border-[rgb(var(--accent-rgb))] bg-[rgb(var(--accent-rgb))]' : 'border-[var(--jv-faint)]'}`}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13.5px] text-[var(--jv-ink,#e6f6ff)]">{name}</span>
        {note && <span className="block truncate text-[11.5px] text-[var(--jv-faint)]">{note}</span>}
      </span>
    </button>
  );

  return (
    <div className="jv-row-stack">
      <p className="jv-row-title">Listen on</p>
      <p className="jv-row-desc">The microphone Jarvis and the wake word use.</p>

      <div role="radiogroup" aria-label="Microphone" className="mt-3 space-y-0.5">
        {option('default', 'System default', usingDefault && opened ? opened : 'Whatever your computer is set to use', usingDefault, () => pick('', ''))}
        {mics.map((mic, i) =>
          option(mic.deviceId, mic.label || `Microphone ${i + 1}`, null, !usingDefault && selected(mic), () => pick(mic.deviceId, mic.label)),
        )}
        {label && !usingDefault && !mics.some(selected) &&
          option('saved', label, 'Not connected', true, () => {})}
      </div>

      <MicMeter key={`${deviceId ?? ''}|${label ?? ''}`} deviceId={deviceId} label={label} onOpened={onOpened} />
    </div>
  );
}

/** A live level bar for one microphone. Remounted (by key) whenever the choice changes. */
function MicMeter({ deviceId, label, onOpened }: { deviceId?: string; label?: string; onOpened: (name: string) => void }) {
  const [state, setState] = useState<'opening' | 'live' | 'missing' | 'blocked'>('opening');
  const [opened, setOpened] = useState('');
  const [heard, setHeard] = useState(false);
  const barRef = useRef<HTMLDivElement | null>(null);

  // The level meter for the selected microphone.
  useEffect(() => {
    let alive = true;
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let frame = 0;

    void (async () => {
      try {
        const mic = await openMicrophone({ deviceId, label }, { channelCount: 1 });
        if (!alive) {
          mic.stream.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = mic.stream;
        onOpened(mic.label);
        setOpened(mic.label);
        setState(mic.fallback ? 'missing' : 'live');

        ctx = new AudioContext();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        ctx.createMediaStreamSource(stream).connect(analyser);
        const samples = new Float32Array(analyser.fftSize);
        let shown = 0;
        const tick = () => {
          if (!alive) return;
          analyser.getFloatTimeDomainData(samples);
          let peak = 0;
          for (let i = 0; i < samples.length; i++) {
            const v = Math.abs(samples[i]);
            if (v > peak) peak = v;
          }
          // Rises at once, falls slowly, on a curve that makes quiet speech visible.
          const level = Math.min(1, Math.sqrt(peak) * 1.4);
          shown = level > shown ? level : shown * 0.92;
          if (barRef.current) barRef.current.style.transform = `scaleX(${shown.toFixed(3)})`;
          if (peak > 0.05) setHeard(true);
          frame = requestAnimationFrame(tick);
        };
        tick();
      } catch {
        if (alive) setState('blocked');
      }
    })();

    return () => {
      alive = false;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((t) => t.stop());
      void ctx?.close().catch(() => {});
    };
  }, [deviceId, label, onOpened]);

  const status =
    state === 'blocked' ? 'Jarvis is not allowed to use the microphone. Allow it in your system’s privacy settings.'
    : state === 'missing' ? `That microphone is not connected right now, so Jarvis is using ${opened || 'the system default'}.`
    : state === 'opening' ? 'Opening the microphone…'
    : heard ? 'Jarvis can hear this microphone.'
    : 'Say something. The bar should move when you speak.';

  return (
    <>
      <div className="mt-4 h-2 overflow-hidden rounded-full bg-white/[0.07]" aria-hidden>
        <div
          ref={barRef}
          className="h-full origin-left rounded-full bg-[rgb(var(--accent-rgb))]"
          style={{ transform: 'scaleX(0)' }}
        />
      </div>
      <p className={`mt-2 text-[12px] ${state === 'blocked' || state === 'missing' ? 'text-amber-300/90' : 'text-[var(--jv-faint)]'}`} aria-live="polite">
        {status}
      </p>
    </>
  );
}
