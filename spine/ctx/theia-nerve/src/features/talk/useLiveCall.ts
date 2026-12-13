import { useCallback, useEffect, useRef, useState } from 'react';
import { attachMicStream, detachMicStream, unlockAudioContext } from '@/features/voice/audio-bus';
import { CALL_POLL_MS, LiveCallVad } from './live-call-vad';

const RECORDER_TYPES = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus'];

function createRecorder(stream: MediaStream) {
  for (const mimeType of RECORDER_TYPES) {
    try {
      if (MediaRecorder.isTypeSupported?.(mimeType)) return new MediaRecorder(stream, { mimeType });
    } catch { /* use the next format or the browser default */ }
  }
  return new MediaRecorder(stream);
}

function createRmsReader(analyser: AnalyserNode) {
  const floats = new Float32Array(analyser.fftSize);
  const bytes = new Uint8Array(analyser.fftSize);
  return () => {
    let squares = 0;
    if (typeof analyser.getFloatTimeDomainData === 'function') {
      analyser.getFloatTimeDomainData(floats);
      for (const sample of floats) squares += sample * sample;
    } else {
      analyser.getByteTimeDomainData(bytes);
      for (const sample of bytes) squares += ((sample - 128) / 128) ** 2;
    }
    return Math.sqrt(squares / floats.length);
  };
}

type Capture = {
  recorder: MediaRecorder;
  mode: 'barge' | 'voice' | 'send' | 'discard';
};

type LiveCallOptions = {
  active: boolean;
  isGenerating: boolean;
  isSpeaking: boolean;
  onUtterance: (transcript: string) => void;
  onInterrupt: () => void;
};

export function useLiveCall(options: LiveCallOptions) {
  const { active, isGenerating, isSpeaking } = options;
  const [paused, setPaused] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [micReady, setMicReady] = useState(false);
  const [micError, setMicError] = useState<string | null>(null);
  const [liveTranscript, setLiveTranscript] = useState('');
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const pausedRef = useRef(false);
  const sessionRef = useRef<AbortController | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const captureRef = useRef<Capture | null>(null);
  const transcribingRef = useRef(false);
  const vad = useRef(new LiveCallVad());

  const finish = useCallback((send: boolean) => {
    const capture = captureRef.current;
    if (!capture || capture.recorder.state !== 'recording') return;
    capture.mode = send ? 'send' : 'discard';
    setCapturing(false);
    if (send) {
      transcribingRef.current = true;
      setTranscribing(true);
    }
    capture.recorder.stop();
  }, []);

  const begin = useCallback((barge: boolean) => {
    const stream = streamRef.current;
    const signal = sessionRef.current?.signal;
    if (!stream || !signal || captureRef.current || signal.aborted) return;
    try {
      const recorder = createRecorder(stream);
      const capture: Capture = { recorder, mode: barge ? 'barge' : 'voice' };
      const chunks: Blob[] = [];
      recorder.ondataavailable = ({ data }) => { if (data.size) chunks.push(data); };
      recorder.onerror = () => {
        if (captureRef.current !== capture || signal.aborted) return;
        captureRef.current = null;
        vad.current.reset();
        transcribingRef.current = false;
        setCapturing(false);
        setTranscribing(false);
        setMicError('Microphone recording failed.');
      };
      recorder.onstop = async () => {
        if (captureRef.current !== capture || signal.aborted) return;
        captureRef.current = null;
        setCapturing(false);
        if (capture.mode !== 'send') return;
        try {
          // WebKit can leave the container incomplete when started with a timeslice.
          // `stop` is fired after the final dataavailable, so keep every emitted chunk.
          const type = (chunks[0]?.type || recorder.mimeType || 'audio/webm').split(';')[0];
          const ext = /mp4|m4a|aac/.test(type) ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
          const audio = new Blob(chunks, { type });
          if (!audio.size) throw new Error('No audio captured');
          const form = new FormData();
          form.append('file', audio, `live-utterance.${ext}`);
          const response = await fetch('/api/transcribe', { method: 'POST', body: form, signal });
          if (!response.ok) throw new Error(`STT HTTP ${response.status}`);
          const data = (await response.json()) as { text?: string };
          if (signal.aborted || !optionsRef.current.active) return;
          const text = data.text?.trim() ?? '';
          setLiveTranscript(text);
          if (text) optionsRef.current.onUtterance(text);
        } catch (error) {
          if (!signal.aborted) setMicError(error instanceof Error ? error.message : 'Transcription failed');
        } finally {
          if (!signal.aborted) {
            transcribingRef.current = false;
            setTranscribing(false);
          }
        }
      };
      recorder.start();
      captureRef.current = capture;
      setMicError(null);
      if (!barge) setCapturing(true);
    } catch {
      setMicError('Could not start microphone recording.');
    }
  }, []);

  const teardown = useCallback(() => {
    sessionRef.current?.abort();
    sessionRef.current = null;
    const capture = captureRef.current;
    captureRef.current = null;
    if (capture?.recorder.state === 'recording') capture.recorder.stop();
    if (streamRef.current) {
      const stream = streamRef.current;
      streamRef.current = null;
      detachMicStream(stream);
      stream.getTracks().forEach((track) => track.stop());
    }
    transcribingRef.current = false;
    vad.current.reset();
  }, []);

  const initMic = useCallback(async () => {
    if (sessionRef.current || !optionsRef.current.active) return;
    const session = new AbortController();
    sessionRef.current = session;
    unlockAudioContext();
    setMicError(null);
    setMicReady(false);
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        throw new Error('Microphone recording is not available in this browser context.');
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
      if (session.signal.aborted) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      const analyser = attachMicStream(stream);
      if (!analyser) throw new Error('Could not start Web Audio microphone monitoring.');
      const readRms = createRmsReader(analyser);
      const timer = window.setInterval(() => {
        const { active, isGenerating, isSpeaking, onInterrupt } = optionsRef.current;
        if (!active || pausedRef.current || transcribingRef.current) return;
        if (isGenerating && !isSpeaking) return;
        const capture = captureRef.current;
        if (capture && capture.recorder.state !== 'recording') return;
        // React may not yet have painted Listening after the interruption.
        const mode = isSpeaking && capture?.mode !== 'voice' ? 'speaking' : 'listening';
        const action = vad.current.sample(readRms(), performance.now(), mode);
        if (action === 'start') begin(false);
        else if (action === 'barge-start') begin(true);
        else if (action === 'barge-cancel' || action === 'discard') finish(false);
        else if (action === 'send') finish(true);
        else if (action === 'interrupt' && isSpeaking) {
          if (capture) {
            capture.mode = 'voice';
            setCapturing(true);
          } else {
            begin(false);
          }
          onInterrupt();
        }
      }, CALL_POLL_MS);
      session.signal.addEventListener('abort', () => window.clearInterval(timer), { once: true });
      stream.getAudioTracks().forEach((track) => track.addEventListener('ended', () => {
        if (session.signal.aborted) return;
        teardown();
        setCapturing(false);
        setTranscribing(false);
        setMicReady(false);
        setMicError('Microphone disconnected. Tap the wave to retry.');
      }));
      setMicReady(true);
    } catch (error) {
      if (session.signal.aborted) return;
      teardown();
      setMicError(error instanceof Error ? error.message : 'Could not start microphone.');
    }
  }, [begin, finish, teardown]);

  useEffect(() => {
    if (!active) return;
    void initMic();
    return teardown;
  }, [active, initMic, teardown]);

  useEffect(() => {
    if (isGenerating && !isSpeaking && captureRef.current) {
      vad.current.reset();
      finish(false);
    }
  }, [isGenerating, isSpeaking, finish]);

  const mute = useCallback((value: boolean) => {
    pausedRef.current = value;
    setPaused(value);
    streamRef.current?.getAudioTracks().forEach((track) => { track.enabled = !value; });
    vad.current.reset();
    if (value) finish(false);
  }, [finish]);

  const interrupt = () => {
    if (!optionsRef.current.isSpeaking) return;
    unlockAudioContext();
    mute(false);
    finish(false);
    setLiveTranscript('');
    optionsRef.current.onInterrupt();
  };

  const handleWaveTap = () => {
    unlockAudioContext();
    if (isSpeaking) interrupt();
    else if (isGenerating || transcribing) return;
    else if (paused) mute(false);
    else if (capturing) { vad.current.reset(); finish(true); }
    else if (!micReady) void initMic();
  };

  return {
    paused, capturing, transcribing, micReady, micError, liveTranscript,
    handleWaveTap, interrupt, toggleMute: () => mute(!pausedRef.current),
  };
}
