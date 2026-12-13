'use client';

import { useEffect } from 'react';
import { sendComputerAudio, useMuteComputer, useSpeakers } from '../lib/speakers';

/**
 * Streams this computer's Jarvis to the speakers that play it.
 *
 * The voice session plays the agent's WebRTC track through a hidden <audio>
 * element it appends to <body>. This taps that element's MediaStream (local
 * playback is untouched unless "Mute computer" is on), downsamples to 16 kHz 16-bit mono in an
 * AudioWorklet, and posts the chunks to the server, which forwards them to
 * every speaker following the computer. Silence is not sent, so a speaker's amp
 * and LEDs rest between replies. Nothing runs while no speaker is online.
 */

const WORKLET = `
class JarvisSpeakerTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.pos = 0;
    this.acc = 0;
    this.count = 0;
    this.out = new Int16Array(320);
    this.n = 0;
    this.peak = 0;
    this.hold = 0;
  }
  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const left = input[0];
    const right = input[1];
    for (let i = 0; i < left.length; i++) {
      this.acc += right ? (left[i] + right[i]) * 0.5 : left[i];
      this.count++;
      this.pos += 1;
      if (this.pos < this.ratio) continue;
      this.pos -= this.ratio;
      const v = Math.max(-1, Math.min(1, this.acc / this.count));
      this.acc = 0;
      this.count = 0;
      const a = v < 0 ? -v : v;
      if (a > this.peak) this.peak = a;
      this.out[this.n++] = v * 32767;
      if (this.n === this.out.length) {
        // Keep sending ~400 ms past the last audible chunk so pauses
        // inside a sentence do not drain the speaker's buffer.
        if (this.peak > 0.003) this.hold = 20;
        if (this.hold > 0) {
          this.hold--;
          this.port.postMessage(this.out.buffer, [this.out.buffer]);
          this.out = new Int16Array(320);
        }
        this.n = 0;
        this.peak = 0;
      }
    }
    return true;
  }
}
registerProcessor('jarvis-speaker-tap', JarvisSpeakerTap);
`;

function voiceStream(node: Node): MediaStream | null {
  if (!(node instanceof HTMLAudioElement)) return null;
  const stream = node.srcObject;
  return stream instanceof MediaStream && stream.getAudioTracks().length > 0 ? stream : null;
}

export function SpeakerBridge() {
  const speakers = useSpeakers();
  // Any online speaker can be pulled into this computer's conversation by
  // hearing the same "Jarvis", so the tap runs whenever one is online and the
  // server decides who plays it.
  const active = speakers.some((s) => s.enabled && s.online);
  const muteComputer = useMuteComputer() && speakers.some((s) => s.hearsComputer);

  // Silencing the element only affects this computer: the tap reads the
  // element's MediaStream, so speakers keep receiving the voice. LiveKit sets
  // `muted = false` again when playback starts or the track is re-attached,
  // so the volume is zeroed too and both are re-applied on every change.
  useEffect(() => {
    if (!muteComputer) return;
    const silenced = new Map<HTMLAudioElement, { volume: number; enforce: () => void }>();
    const silence = (node: Node) => {
      if (!voiceStream(node)) return;
      const el = node as HTMLAudioElement;
      if (silenced.has(el)) return;
      const enforce = () => {
        if (!el.muted) el.muted = true;
        if (el.volume !== 0) el.volume = 0;
      };
      silenced.set(el, { volume: el.volume || 1, enforce });
      el.addEventListener('volumechange', enforce);
      el.addEventListener('play', enforce);
      enforce();
    };
    const sweep = () => document.querySelectorAll('audio').forEach(silence);
    sweep();
    const observer = new MutationObserver(sweep);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      silenced.forEach(({ volume, enforce }, el) => {
        el.removeEventListener('volumechange', enforce);
        el.removeEventListener('play', enforce);
        el.volume = volume;
        el.muted = false;
      });
    };
  }, [muteComputer]);

  useEffect(() => {
    if (!active) return;

    let disposed = false;
    const ctx = new AudioContext();
    const sources = new Map<HTMLAudioElement, MediaStreamAudioSourceNode>();
    let tap: AudioWorkletNode | null = null;
    let observer: MutationObserver | null = null;
    const moduleUrl = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));

    const attach = (node: Node) => {
      const stream = voiceStream(node);
      if (!stream || !tap || sources.has(node as HTMLAudioElement)) return;
      const source = ctx.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
      source.connect(tap);
      sources.set(node as HTMLAudioElement, source);
    };
    const detach = (node: Node) => {
      const source = sources.get(node as HTMLAudioElement);
      if (!source) return;
      source.disconnect();
      sources.delete(node as HTMLAudioElement);
    };

    void (async () => {
      try {
        await ctx.audioWorklet.addModule(moduleUrl);
      } catch (err) {
        console.warn('[Speakers] Audio tap unavailable:', err);
        return;
      }
      if (disposed) return;
      tap = new AudioWorkletNode(ctx, 'jarvis-speaker-tap', { numberOfOutputs: 1 });
      tap.port.onmessage = (event: MessageEvent<ArrayBuffer>) => sendComputerAudio(event.data);
      // A node is only processed while something downstream pulls on it.
      const mute = ctx.createGain();
      mute.gain.value = 0;
      tap.connect(mute).connect(ctx.destination);
      if (ctx.state === 'suspended') void ctx.resume().catch(() => {});

      document.querySelectorAll('audio').forEach(attach);
      observer = new MutationObserver((mutations) => {
        for (const m of mutations) {
          m.addedNodes.forEach(attach);
          m.removedNodes.forEach(detach);
        }
      });
      observer.observe(document.body, { childList: true });
    })();

    return () => {
      disposed = true;
      observer?.disconnect();
      sources.forEach((s) => s.disconnect());
      sources.clear();
      tap?.disconnect();
      void ctx.close().catch(() => {});
      URL.revokeObjectURL(moduleUrl);
    };
  }, [active]);

  return null;
}
