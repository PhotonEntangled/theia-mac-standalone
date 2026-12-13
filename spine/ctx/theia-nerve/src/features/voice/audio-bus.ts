/**
 * Shared WebAudio AnalyserNode bus connecting both microphone capture (useVoiceInput / LiveVoice)
 * and neural TTS playback (useTTS / TalkView) to the horizontal FrequencyWaveBar canvas.
 */

export type WaveAudioMode = 'idle' | 'recording' | 'transcribing' | 'speaking';

type Listener = () => void;

let sharedCtx: AudioContext | null = null;
let activeAnalyser: AnalyserNode | null = null;
let micAnalyser: AnalyserNode | null = null;
let micSource: MediaStreamAudioSourceNode | null = null;
let micMonitor: GainNode | null = null;
let monitoredStream: MediaStream | null = null;
let ttsActive = false;
const listeners = new Set<Listener>();
const attachedAudioElements = new WeakSet<HTMLAudioElement>();

export function getOrCreateAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!sharedCtx || sharedCtx.state === 'closed') {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    sharedCtx = new AudioCtx();
  }
  if (sharedCtx.state !== 'running') {
    void sharedCtx.resume().catch(() => {});
  }
  return sharedCtx;
}

export function unlockAudioContext(): void {
  getOrCreateAudioContext();
}

function emitChange(): void {
  for (const fn of listeners) {
    try { fn(); } catch { /* ignore */ }
  }
}

export function subscribeAudioBus(fn: Listener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function getActiveAnalyser(): AnalyserNode | null {
  return activeAnalyser;
}

export function getMicAnalyser(): AnalyserNode | null {
  return micAnalyser;
}

export function isTtsSpeaking(): boolean {
  return ttsActive;
}

export function attachMicStream(stream: MediaStream): AnalyserNode | null {
  try {
    const ctx = getOrCreateAudioContext();
    if (!ctx) return null;
    detachMicStream();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.78;
    const src = ctx.createMediaStreamSource(stream);
    const silent = ctx.createGain();
    silent.gain.value = 0;
    // Keep the graph pulled by the audio destination without monitoring the mic aloud.
    src.connect(analyser);
    analyser.connect(silent);
    silent.connect(ctx.destination);
    monitoredStream = stream;
    micMonitor = silent;
    micSource = src;
    micAnalyser = analyser;
    if (!ttsActive) {
      activeAnalyser = analyser;
    }
    emitChange();
    return analyser;
  } catch {
    return null;
  }
}

export function detachMicStream(stream?: MediaStream): void {
  if (stream && stream !== monitoredStream) return;
  micSource?.disconnect();
  micAnalyser?.disconnect();
  micMonitor?.disconnect();
  micSource = null;
  micMonitor = null;
  monitoredStream = null;
  if (activeAnalyser === micAnalyser && !ttsActive) {
    activeAnalyser = null;
  }
  micAnalyser = null;
  emitChange();
}

export function attachTtsAudioElement(audio: HTMLAudioElement): () => void {
  ttsActive = true;
  let localAnalyser: AnalyserNode | null = null;
  try {
    const ctx = getOrCreateAudioContext();
    if (ctx && !attachedAudioElements.has(audio)) {
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 128;
      analyser.smoothingTimeConstant = 0.8;
      const src = ctx.createMediaElementSource(audio);
      src.connect(analyser);
      analyser.connect(ctx.destination);
      attachedAudioElements.add(audio);
      localAnalyser = analyser;
      activeAnalyser = analyser;
    }
  } catch {
    // Fallback: audio still plays cleanly even if MediaElementSource fails
  }
  emitChange();

  return () => {
    ttsActive = false;
    if (localAnalyser && activeAnalyser === localAnalyser) {
      // Seamlessly hand visualizer back to live mic analyser if still open
      activeAnalyser = micAnalyser;
    }
    emitChange();
  };
}

/** Live calls unlock this context on the Start Call gesture. Unlike a new
 * HTMLAudioElement, buffers can then play without another gesture on iOS. */
export async function playCallAudio(
  audio: ArrayBuffer, signal: AbortSignal, onPlayback: () => void,
): Promise<void> {
  const ctx = getOrCreateAudioContext();
  if (!ctx) throw new Error('Web Audio unavailable');
  const buffer = await ctx.decodeAudioData(audio);
  if (signal.aborted) return;
  if (ctx.state !== 'running') {
    throw new Error('Call audio is suspended. Tap the wave to enable audio.');
  }
  const source = ctx.createBufferSource();
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 128;
  source.buffer = buffer;
  source.connect(analyser);
  analyser.connect(ctx.destination);
  ttsActive = true;
  activeAnalyser = analyser;
  emitChange();
  return new Promise<void>((resolve, reject) => {
    const finish = () => {
      signal.removeEventListener('abort', stop);
      source.onended = null;
      source.disconnect();
      analyser.disconnect();
      if (activeAnalyser === analyser) {
        ttsActive = false;
        activeAnalyser = micAnalyser;
        emitChange();
      }
      resolve();
    };
    const stop = () => { source.stop(); finish(); };
    source.onended = finish;
    signal.addEventListener('abort', stop, { once: true });
    try {
      source.start();
      onPlayback();
    } catch (error) {
      reject(error);
      finish();
    }
  });
}
