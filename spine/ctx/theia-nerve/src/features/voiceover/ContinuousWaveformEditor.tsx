import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Loader2,
  Mic,
  Pause,
  Play,
  RotateCcw,
  Scissors,
  Send,
  Square,
  Undo2,
  X,
} from 'lucide-react';
import {
  computeWaveformPeaks,
  createAudioContext,
  cutAudioBufferRange,
  decodeBlobToAudioBuffer,
  encodeAudioBufferToWav,
  replaceAudioBufferRange,
} from './audioUtils';
import { LiveAudioMeter } from './LiveAudioMeter';
import {
  formatSecondsShort,
  formatTimer,
  pickRecorderMimeType,
  resolveEffectiveMimeType,
  shouldUseTimeslice,
  type VoiceoverItem,
} from './types';

interface ContinuousWaveformEditorProps {
  item: VoiceoverItem;
  onSubmitted: (updated: VoiceoverItem) => Promise<void>;
  onError: (msg: string | null) => void;
}

type DragTarget = 'start' | 'end' | 'range' | null;

export function ContinuousWaveformEditor({
  item,
  onSubmitted,
  onError,
}: ContinuousWaveformEditorProps) {
  // Primary recording state
  const [recording, setRecording] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [activeStream, setActiveStream] = useState<MediaStream | null>(null);
  const [decoding, setDecoding] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // AudioBuffer + Undo/Reset stack
  const [originalBuffer, setOriginalBuffer] = useState<AudioBuffer | null>(null);
  const [audioBuffer, setAudioBuffer] = useState<AudioBuffer | null>(null);
  const [undoStack, setUndoStack] = useState<AudioBuffer[]>([]);

  // Playback state
  const [isPlaying, setIsPlaying] = useState(false);
  const [playheadSec, setPlayheadSec] = useState(0);

  // Selection range (seconds)
  const [selStart, setSelStart] = useState<number | null>(null);
  const [selEnd, setSelEnd] = useState<number | null>(null);

  // Punch-in redo state
  const [punchMode, setPunchMode] = useState<'idle' | 'recording' | 'preview'>('idle');
  const [punchElapsed, setPunchElapsed] = useState(0);
  const [punchBuffer, setPunchBuffer] = useState<AudioBuffer | null>(null);
  const [punchPlaying, setPunchPlaying] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const startedAtRef = useRef<number>(0);

  // Playback AudioContext refs
  const playCtxRef = useRef<AudioContext | null>(null);
  const playSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const playRafRef = useRef<number>(0);
  const dragRef = useRef<{ target: DragTarget; anchorSec: number }>({
    target: null,
    anchorSec: 0,
  });

  const duration = audioBuffer?.duration ?? 0;

  const hasValidSelection = useMemo(() => {
    return (
      selStart !== null &&
      selEnd !== null &&
      selEnd - selStart >= 0.08 &&
      duration > 0
    );
  }, [duration, selEnd, selStart]);

  const stopPlayback = useCallback(() => {
    if (playRafRef.current) {
      window.cancelAnimationFrame(playRafRef.current);
      playRafRef.current = 0;
    }
    if (playSourceRef.current) {
      try {
        playSourceRef.current.onended = null;
        playSourceRef.current.stop();
      } catch {
        // ignore
      }
      playSourceRef.current = null;
    }
    if (playCtxRef.current) {
      void playCtxRef.current.close().catch(() => {});
      playCtxRef.current = null;
    }
    setIsPlaying(false);
    setPunchPlaying(false);
  }, []);

  const stopMediaTracks = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    mediaRecorderRef.current = null;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setActiveStream(null);
    setRecording(false);
  }, []);

  // Reset editor when switching items
  useEffect(() => {
    stopPlayback();
    stopMediaTracks();
    setOriginalBuffer(null);
    setAudioBuffer(null);
    setUndoStack([]);
    setSelStart(null);
    setSelEnd(null);
    setPlayheadSec(0);
    setPunchMode('idle');
    setPunchBuffer(null);
    setElapsedSec(0);
  }, [item.id, stopMediaTracks, stopPlayback]);

  useEffect(() => {
    return () => {
      stopPlayback();
      stopMediaTracks();
    };
  }, [stopMediaTracks, stopPlayback]);

  // Precompute waveform peaks whenever audioBuffer changes
  const peaks = useMemo(() => {
    if (!audioBuffer) return null;
    return computeWaveformPeaks(audioBuffer, 260);
  }, [audioBuffer]);

  // Draw interactive waveform canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !audioBuffer || !peaks) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(200, Math.floor(rect.width));
    const h = Math.max(96, Math.floor(rect.height));
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }

    const g = canvas.getContext('2d');
    if (!g) return;

    g.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Obsidian background
    g.fillStyle = '#0b0c10';
    g.fillRect(0, 0, w, h);

    // Subtle horizontal grid / centerline
    g.strokeStyle = 'rgba(203, 213, 225, 0.12)';
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(0, h / 2);
    g.lineTo(w, h / 2);
    g.stroke();

    // Selection shading
    const hasSel = selStart !== null && selEnd !== null && selEnd > selStart && duration > 0;
    const selX1 = hasSel ? (selStart / duration) * w : -1;
    const selX2 = hasSel ? (selEnd / duration) * w : -1;

    if (hasSel) {
      g.fillStyle = 'rgba(220, 38, 38, 0.24)';
      g.fillRect(selX1, 0, Math.max(2, selX2 - selX1), h);
    }

    // Waveform bars
    const count = peaks.length;
    const step = w / count;
    const barW = Math.max(1.5, step * 0.65);
    const maxBarH = h - 22;

    for (let i = 0; i < count; i++) {
      const x = i * step;
      const barH = Math.max(3, peaks[i] * maxBarH);
      const y = (h - barH) / 2;
      const inSelection = hasSel && x >= selX1 && x <= selX2;
      g.fillStyle = inSelection ? '#ef4444' : '#cbd5e1';
      g.fillRect(x, y, barW, barH);
    }

    // Selection handles (Start & End markers)
    if (hasSel) {
      const drawHandle = (x: number, label: string) => {
        const clampedX = Math.max(2, Math.min(w - 2, x));
        g.strokeStyle = '#dc2626';
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(clampedX, 0);
        g.lineTo(clampedX, h);
        g.stroke();

        // Top grip pill
        g.fillStyle = '#dc2626';
        g.beginPath();
        g.roundRect(clampedX - 9, 3, 18, 15, 4);
        g.fill();

        g.fillStyle = '#ffffff';
        g.font = 'bold 9px ui-monospace, SFMono-Regular, Menlo, monospace';
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(label, clampedX, 11);
      };

      drawHandle(selX1, 'S');
      drawHandle(selX2, 'E');
    }

    // Playhead line
    if (duration > 0) {
      const px = Math.max(0, Math.min(w, (playheadSec / duration) * w));
      g.strokeStyle = '#f8fafc';
      g.lineWidth = 1.5;
      g.beginPath();
      g.moveTo(px, 0);
      g.lineTo(px, h);
      g.stroke();
    }
  }, [audioBuffer, duration, peaks, playheadSec, selEnd, selStart]);

  const timeFromPointerEvent = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>): number => {
      const canvas = canvasRef.current;
      if (!canvas || duration <= 0) return 0;
      const rect = canvas.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
      return ratio * duration;
    },
    [duration],
  );

  const handleCanvasPointerDown = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (!audioBuffer || duration <= 0 || punchMode !== 'idle') return;
      const canvas = canvasRef.current;
      if (!canvas) return;

      canvas.setPointerCapture(e.pointerId);
      const rect = canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const t = timeFromPointerEvent(e);

      // Check if grabbing Start or End handle (generous 18px touch hit radius)
      if (selStart !== null && selEnd !== null) {
        const xStart = (selStart / duration) * rect.width;
        const xEnd = (selEnd / duration) * rect.width;
        if (Math.abs(px - xStart) <= 18) {
          dragRef.current = { target: 'start', anchorSec: selEnd };
          return;
        }
        if (Math.abs(px - xEnd) <= 18) {
          dragRef.current = { target: 'end', anchorSec: selStart };
          return;
        }
      }

      // Otherwise start a new range selection (and move playhead on simple tap)
      setPlayheadSec(t);
      dragRef.current = { target: 'range', anchorSec: t };
      setSelStart(t);
      setSelEnd(t);
    },
    [audioBuffer, duration, punchMode, selEnd, selStart, timeFromPointerEvent],
  );

  const handleCanvasPointerMove = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      const drag = dragRef.current;
      if (!drag.target || duration <= 0) return;
      const t = timeFromPointerEvent(e);

      if (drag.target === 'start') {
        const nextStart = Math.min(t, drag.anchorSec - 0.05);
        setSelStart(Math.max(0, nextStart));
      } else if (drag.target === 'end') {
        const nextEnd = Math.max(t, drag.anchorSec + 0.05);
        setSelEnd(Math.min(duration, nextEnd));
      } else if (drag.target === 'range') {
        setSelStart(Math.min(drag.anchorSec, t));
        setSelEnd(Math.max(drag.anchorSec, t));
      }
    },
    [duration, timeFromPointerEvent],
  );

  const handleCanvasPointerUp = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      const drag = dragRef.current;
      if (!drag.target) return;
      if (canvasRef.current?.hasPointerCapture(e.pointerId)) {
        canvasRef.current.releasePointerCapture(e.pointerId);
      }
      // If user just tapped without dragging, clear tiny accidental selection and keep playhead
      if (drag.target === 'range' && selStart !== null && selEnd !== null && selEnd - selStart < 0.08) {
        setSelStart(null);
        setSelEnd(null);
      }
      dragRef.current = { target: null, anchorSec: 0 };
    },
    [selEnd, selStart],
  );

  const playBufferSegment = useCallback(
    (buf: AudioBuffer, startSec: number, endSec: number, isPunchPreview = false) => {
      stopPlayback();
      try {
        const ctx = createAudioContext();
        playCtxRef.current = ctx;
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(ctx.destination);
        playSourceRef.current = src;

        const safeStart = Math.max(0, Math.min(buf.duration, startSec));
        const safeEnd = Math.max(safeStart, Math.min(buf.duration, endSec));
        const playDur = Math.max(0.01, safeEnd - safeStart);

        const startedAt = ctx.currentTime;
        if (isPunchPreview) {
          setPunchPlaying(true);
        } else {
          setIsPlaying(true);
          setPlayheadSec(safeStart);
        }

        src.onended = () => {
          if (playRafRef.current) {
            window.cancelAnimationFrame(playRafRef.current);
            playRafRef.current = 0;
          }
          setIsPlaying(false);
          setPunchPlaying(false);
          if (!isPunchPreview) setPlayheadSec(safeEnd);
          if (playCtxRef.current === ctx) {
            void ctx.close().catch(() => {});
            playCtxRef.current = null;
          }
        };

        src.start(0, safeStart, playDur);

        if (!isPunchPreview) {
          const tick = () => {
            if (!playCtxRef.current) return;
            const current = safeStart + (playCtxRef.current.currentTime - startedAt);
            if (current <= safeEnd) {
              setPlayheadSec(current);
              playRafRef.current = window.requestAnimationFrame(tick);
            }
          };
          playRafRef.current = window.requestAnimationFrame(tick);
        }
      } catch (err) {
        onError(err instanceof Error ? err.message : 'Unable to play audio');
        stopPlayback();
      }
    },
    [onError, stopPlayback],
  );

  const handleStartContinuousRecord = useCallback(async () => {
    onError(null);
    stopPlayback();
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      onError('Microphone access is not available in this browser.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      streamRef.current = stream;
      setActiveStream(stream);

      const mimeType = pickRecorderMimeType();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;
      chunksRef.current = [];
      const useTimeslice = shouldUseTimeslice(recorder.mimeType || mimeType);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      recorder.onstop = () => {
        const chunks = chunksRef.current.slice();
        chunksRef.current = [];
        const resolvedMime = resolveEffectiveMimeType(chunks, recorder.mimeType, mimeType);
        const blob = new Blob(chunks, { type: resolvedMime });
        if (streamRef.current) {
          streamRef.current.getTracks().forEach((t) => t.stop());
          streamRef.current = null;
        }
        setActiveStream(null);
        if (timerRef.current !== null) {
          window.clearInterval(timerRef.current);
          timerRef.current = null;
        }
        setRecording(false);

        if (blob.size > 0) {
          setDecoding(true);
          void decodeBlobToAudioBuffer(blob)
            .then((decoded) => {
              setOriginalBuffer(decoded);
              setAudioBuffer(decoded);
              setUndoStack([]);
              setSelStart(null);
              setSelEnd(null);
              setPlayheadSec(0);
              setPunchMode('idle');
              setPunchBuffer(null);
            })
            .catch((err) => {
              onError(
                err instanceof Error ? `Failed to decode audio: ${err.message}` : 'Decode error',
              );
            })
            .finally(() => setDecoding(false));
        }
      };

      startedAtRef.current = Date.now();
      setElapsedSec(0);
      setRecording(true);
      if (useTimeslice) {
        recorder.start(250);
      } else {
        recorder.start();
      }

      timerRef.current = window.setInterval(() => {
        setElapsedSec((Date.now() - startedAtRef.current) / 1000);
      }, 150);
    } catch (err) {
      onError(
        err instanceof Error ? `Microphone error: ${err.message}` : 'Unable to access microphone.',
      );
      stopMediaTracks();
    }
  }, [onError, stopMediaTracks, stopPlayback]);

  const handleStopContinuousRecord = useCallback(() => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
      setElapsedSec((Date.now() - startedAtRef.current) / 1000);
      mediaRecorderRef.current.stop();
    } else {
      stopMediaTracks();
    }
  }, [stopMediaTracks]);

  const handleCutSelection = useCallback(() => {
    if (!audioBuffer || !hasValidSelection || selStart === null || selEnd === null) return;
    stopPlayback();
    onError(null);
    try {
      const next = cutAudioBufferRange(audioBuffer, selStart, selEnd, 0.015);
      setUndoStack((prev) => [...prev, audioBuffer]);
      setAudioBuffer(next);
      setPlayheadSec(Math.min(selStart, next.duration));
      setSelStart(null);
      setSelEnd(null);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to cut selection');
    }
  }, [audioBuffer, hasValidSelection, onError, selEnd, selStart, stopPlayback]);

  const handleStartPunchIn = useCallback(async () => {
    if (!audioBuffer || !hasValidSelection) return;
    onError(null);
    stopPlayback();

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      onError('Microphone access is not available in this browser.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      streamRef.current = stream;
      setActiveStream(stream);

      const mimeType = pickRecorderMimeType();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;
      chunksRef.current = [];
      const useTimeslice = shouldUseTimeslice(recorder.mimeType || mimeType);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      recorder.onstop = () => {
        const chunks = chunksRef.current.slice();
        chunksRef.current = [];
        const resolvedMime = resolveEffectiveMimeType(chunks, recorder.mimeType, mimeType);
        const blob = new Blob(chunks, { type: resolvedMime });
        if (streamRef.current) {
          streamRef.current.getTracks().forEach((t) => t.stop());
          streamRef.current = null;
        }
        setActiveStream(null);
        if (timerRef.current !== null) {
          window.clearInterval(timerRef.current);
          timerRef.current = null;
        }

        if (blob.size > 0) {
          setDecoding(true);
          void decodeBlobToAudioBuffer(blob)
            .then((decoded) => {
              setPunchBuffer(decoded);
              setPunchMode('preview');
            })
            .catch((err) => {
              onError(
                err instanceof Error ? `Failed to decode punch-in: ${err.message}` : 'Decode error',
              );
              setPunchMode('idle');
            })
            .finally(() => setDecoding(false));
        } else {
          setPunchMode('idle');
        }
      };

      startedAtRef.current = Date.now();
      setPunchElapsed(0);
      setPunchBuffer(null);
      setPunchMode('recording');
      if (useTimeslice) {
        recorder.start(250);
      } else {
        recorder.start();
      }

      timerRef.current = window.setInterval(() => {
        setPunchElapsed((Date.now() - startedAtRef.current) / 1000);
      }, 150);
    } catch (err) {
      onError(
        err instanceof Error ? `Microphone error: ${err.message}` : 'Unable to access microphone.',
      );
      stopMediaTracks();
      setPunchMode('idle');
    }
  }, [audioBuffer, hasValidSelection, onError, stopMediaTracks, stopPlayback]);

  const handleStopPunchIn = useCallback(() => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
      mediaRecorderRef.current.stop();
    } else {
      stopMediaTracks();
      setPunchMode('idle');
    }
  }, [stopMediaTracks]);

  const handleApplyPunchSplice = useCallback(() => {
    if (!audioBuffer || !punchBuffer || selStart === null || selEnd === null) return;
    stopPlayback();
    onError(null);
    try {
      const next = replaceAudioBufferRange(audioBuffer, selStart, selEnd, punchBuffer, 0.015);
      setUndoStack((prev) => [...prev, audioBuffer]);
      setAudioBuffer(next);
      // Highlight the newly spliced range so the user can immediately preview it
      const newEnd = Math.min(next.duration, selStart + punchBuffer.duration);
      setSelStart(selStart);
      setSelEnd(newEnd);
      setPlayheadSec(selStart);
      setPunchBuffer(null);
      setPunchMode('idle');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to splice replacement take');
    }
  }, [audioBuffer, onError, punchBuffer, selEnd, selStart, stopPlayback]);

  const handleUndo = useCallback(() => {
    if (undoStack.length === 0) return;
    stopPlayback();
    const prev = undoStack[undoStack.length - 1];
    setUndoStack((stack) => stack.slice(0, -1));
    setAudioBuffer(prev);
    setSelStart(null);
    setSelEnd(null);
    setPlayheadSec(0);
  }, [stopPlayback, undoStack]);

  const handleResetTake = useCallback(() => {
    if (!originalBuffer) return;
    stopPlayback();
    setAudioBuffer(originalBuffer);
    setUndoStack([]);
    setSelStart(null);
    setSelEnd(null);
    setPlayheadSec(0);
    setPunchBuffer(null);
    setPunchMode('idle');
  }, [originalBuffer, stopPlayback]);

  const handleSubmitAndNext = useCallback(async () => {
    if (!audioBuffer || submitting || recording || punchMode !== 'idle') return;
    setSubmitting(true);
    onError(null);
    stopPlayback();

    try {
      const wavBlob = encodeAudioBufferToWav(audioBuffer);
      const form = new FormData();
      form.append('audio', wavBlob, `${item.id}.wav`);
      form.append('mimeType', 'audio/wav');
      form.append('durationSeconds', audioBuffer.duration.toFixed(1));

      const res = await fetch(
        `/api/aletheia/voiceovers/${encodeURIComponent(item.id)}/recording`,
        {
          method: 'POST',
          body: form,
        },
      );
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `Upload failed (${res.status})`);
      }
      const data = (await res.json()) as { item?: VoiceoverItem };
      if (data.item) {
        await onSubmitted(data.item);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to upload voiceover');
    } finally {
      setSubmitting(false);
    }
  }, [audioBuffer, item.id, onError, onSubmitted, punchMode, recording, stopPlayback, submitting]);

  const handleMarkStart = useCallback(() => {
    if (!audioBuffer) return;
    const t = Math.max(0, Math.min(duration, playheadSec));
    setSelStart(t);
    if (selEnd === null || selEnd <= t) {
      setSelEnd(Math.min(duration, t + Math.min(2.5, Math.max(0.5, duration - t))));
    }
  }, [audioBuffer, duration, playheadSec, selEnd]);

  const handleMarkEnd = useCallback(() => {
    if (!audioBuffer) return;
    const t = Math.max(0, Math.min(duration, playheadSec));
    setSelEnd(t);
    if (selStart === null || selStart >= t) {
      setSelStart(Math.max(0, t - Math.min(2.5, t)));
    }
  }, [audioBuffer, duration, playheadSec, selStart]);

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      {/* Teleprompter Continuous Script */}
      <div className="flex-1 overflow-y-auto px-4 py-3">
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-3 pb-4">
          <div className="rounded-xl border border-[#cbd5e1]/15 bg-[#11131a] p-5 text-[1.22rem] leading-[1.68] font-medium whitespace-pre-line text-[#f8fafc] sm:text-[1.35rem]">
            {item.script}
          </div>
        </div>
      </div>

      {/* Sticky Bottom Continuous Recorder & Waveform Editor Deck */}
      <footer className="shrink-0 border-t border-[#cbd5e1]/15 bg-[#0f1117] px-4 pt-3 pb-[max(env(safe-area-inset-bottom),0.9rem)]">
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-2.5">
          {/* Live Recording Meter */}
          {recording && (
            <div className="space-y-1.5">
              <LiveAudioMeter stream={activeStream} active={recording} height={44} />
            </div>
          )}

          {/* Decoding spinner */}
          {decoding && (
            <div className="flex items-center justify-center gap-2 rounded-lg border border-[#cbd5e1]/15 bg-[#0b0c10] py-4 text-[0.8rem] text-[#cbd5e1]">
              <Loader2 className="h-4 w-4 animate-spin text-[#dc2626]" />
              <span>Decoding waveform…</span>
            </div>
          )}

          {/* Interactive Waveform Editor */}
          {!recording && !decoding && audioBuffer && (
            <div className="space-y-2 rounded-xl border border-[#cbd5e1]/15 bg-[#101218] p-2.5">
              {/* Top waveform info & Undo/Reset */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-[0.72rem]">
                <span className="font-mono text-[#cbd5e1]/75">
                  {hasValidSelection && selStart !== null && selEnd !== null
                    ? `Selected ${formatSecondsShort(selStart)} – ${formatSecondsShort(selEnd)} (${formatSecondsShort(selEnd - selStart)})`
                    : `Drag on waveform or use Mark Start / End · ${formatSecondsShort(duration)} total`}
                </span>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleUndo}
                    disabled={undoStack.length === 0 || punchMode !== 'idle'}
                    data-testid="vo-waveform-undo-btn"
                    className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#cbd5e1]/20 bg-[#0b0c10] px-2 py-1 font-mono text-[0.68rem] text-[#cbd5e1] hover:border-[#cbd5e1]/40 hover:text-white disabled:opacity-35"
                  >
                    <Undo2 className="h-3 w-3" />
                    <span>Undo{undoStack.length > 0 ? ` (${undoStack.length})` : ''}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleResetTake}
                    disabled={undoStack.length === 0 || punchMode !== 'idle'}
                    data-testid="vo-waveform-reset-btn"
                    className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#cbd5e1]/20 bg-[#0b0c10] px-2 py-1 font-mono text-[0.68rem] text-[#cbd5e1] hover:border-[#dc2626]/50 hover:text-[#fca5a5] disabled:opacity-35"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>Reset</span>
                  </button>
                </div>
              </div>

              {/* Waveform Canvas */}
              <canvas
                ref={canvasRef}
                onPointerDown={handleCanvasPointerDown}
                onPointerMove={handleCanvasPointerMove}
                onPointerUp={handleCanvasPointerUp}
                onPointerCancel={handleCanvasPointerUp}
                data-testid="vo-waveform-canvas"
                className="h-24 w-full touch-none rounded-lg border border-[#cbd5e1]/15 bg-[#0b0c10] cursor-crosshair"
              />

              {/* Transport + Range Marker Controls */}
              {punchMode === 'idle' && (
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        if (isPlaying) {
                          stopPlayback();
                        } else {
                          playBufferSegment(
                            audioBuffer,
                            playheadSec >= duration - 0.05 ? 0 : playheadSec,
                            duration,
                          );
                        }
                      }}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#cbd5e1]/20 bg-[#0b0c10] px-2.5 py-1.5 text-[0.74rem] font-medium text-[#f8fafc] hover:border-[#cbd5e1]/40"
                    >
                      {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                      <span>{isPlaying ? 'Pause' : 'Play'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleMarkStart}
                      className="cursor-pointer rounded-md border border-[#cbd5e1]/15 bg-[#0b0c10] px-2 py-1.5 font-mono text-[0.68rem] text-[#cbd5e1] hover:border-[#dc2626]/50 hover:text-white"
                    >
                      Mark Start
                    </button>
                    <button
                      type="button"
                      onClick={handleMarkEnd}
                      className="cursor-pointer rounded-md border border-[#cbd5e1]/15 bg-[#0b0c10] px-2 py-1.5 font-mono text-[0.68rem] text-[#cbd5e1] hover:border-[#dc2626]/50 hover:text-white"
                    >
                      Mark End
                    </button>

                    {hasValidSelection && selStart !== null && selEnd !== null && (
                      <>
                        <button
                          type="button"
                          onClick={() => playBufferSegment(audioBuffer, selStart, selEnd)}
                          data-testid="vo-play-selection-btn"
                          className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#dc2626]/50 bg-[#dc2626]/15 px-2.5 py-1.5 text-[0.74rem] font-medium text-[#fca5a5] hover:bg-[#dc2626] hover:text-white"
                        >
                          <Play className="h-3.5 w-3.5" />
                          <span>Play Selection</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSelStart(null);
                            setSelEnd(null);
                          }}
                          className="cursor-pointer rounded-md border border-[#cbd5e1]/15 px-2 py-1.5 text-[0.72rem] text-[#cbd5e1]/65 hover:text-white"
                        >
                          Clear
                        </button>
                      </>
                    )}
                  </div>

                  {/* Selection Editing Actions: Cut & Punch-In Redo */}
                  {hasValidSelection && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={handleCutSelection}
                        data-testid="vo-cut-range-btn"
                        className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#cbd5e1]/25 bg-[#1b1f2b] px-2.5 py-1.5 text-[0.74rem] font-medium text-[#f8fafc] hover:border-[#dc2626] hover:bg-[#dc2626]/20"
                      >
                        <Scissors className="h-3.5 w-3.5 text-[#fca5a5]" />
                        <span>Cut Range</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleStartPunchIn()}
                        data-testid="vo-punch-in-btn"
                        className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-[#dc2626] px-2.5 py-1.5 text-[0.74rem] font-semibold text-white hover:bg-[#b91c1c]"
                      >
                        <Mic className="h-3.5 w-3.5" />
                        <span>Punch-In Redo</span>
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Punch-In Recording Bar */}
              {punchMode === 'recording' && (
                <div className="space-y-2 rounded-lg border border-[#dc2626]/50 bg-[#181016] p-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-mono text-[0.74rem] font-semibold text-[#fca5a5]">
                      <span className="h-2 w-2 animate-pulse rounded-full bg-[#dc2626]" />
                      Punch-In Replacement · {formatSecondsShort(punchElapsed)}
                    </span>
                    <button
                      type="button"
                      onClick={handleStopPunchIn}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[#cbd5e1]/30 bg-[#1e222d] px-3.5 py-1 text-[0.76rem] font-semibold text-white hover:bg-[#2a2f3d]"
                    >
                      <Square className="h-3 w-3 fill-[#dc2626] text-[#dc2626]" />
                      <span>Stop Punch-In</span>
                    </button>
                  </div>
                  <LiveAudioMeter stream={activeStream} active height={32} />
                </div>
              )}

              {/* Punch-In Preview & Apply Bar */}
              {punchMode === 'preview' && punchBuffer && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#10b981]/40 bg-[#0e1917] p-2.5">
                  <span className="font-mono text-[0.74rem] text-[#6ee7b7]">
                    New take ready ({formatSecondsShort(punchBuffer.duration)}) — preview before splicing:
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        if (punchPlaying) {
                          stopPlayback();
                        } else {
                          playBufferSegment(punchBuffer, 0, punchBuffer.duration, true);
                        }
                      }}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#cbd5e1]/25 bg-[#0b0c10] px-2.5 py-1 text-[0.74rem] text-white"
                    >
                      {punchPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                      <span>{punchPlaying ? 'Stop' : 'Preview'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleStartPunchIn()}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#cbd5e1]/20 px-2.5 py-1 text-[0.74rem] text-[#cbd5e1] hover:text-white"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span>Re-record</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleApplyPunchSplice}
                      data-testid="vo-apply-punch-btn"
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-[#10b981] px-3 py-1 text-[0.74rem] font-semibold text-[#052e16] hover:bg-[#34d399]"
                    >
                      <Check className="h-3.5 w-3.5" />
                      <span>Apply Splice</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        stopPlayback();
                        setPunchBuffer(null);
                        setPunchMode('idle');
                      }}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#cbd5e1]/15 px-2 py-1 text-[0.74rem] text-[#cbd5e1]/70 hover:text-white"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Main Transport Footer Row */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-mono text-[0.84rem] tabular-nums">
              <span
                className={`h-2.5 w-2.5 rounded-full ${
                  recording
                    ? 'animate-pulse bg-[#dc2626] shadow-[0_0_10px_rgba(220,38,38,0.9)]'
                    : audioBuffer
                      ? 'bg-[#10b981]'
                      : 'bg-[#cbd5e1]/30'
                }`}
              />
              <span className="text-[#f8fafc]">
                {formatTimer(recording ? elapsedSec : audioBuffer ? duration : 0)}
              </span>
              <span className="text-[0.72rem] text-[#cbd5e1]/50">
                / ~{formatTimer(item.estimatedSeconds)}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {!recording && !audioBuffer && (
                <button
                  type="button"
                  onClick={() => void handleStartContinuousRecord()}
                  disabled={decoding}
                  data-testid="vo-record-btn"
                  className="inline-flex cursor-pointer items-center gap-2 rounded-full bg-[#dc2626] px-5 py-2.5 text-[0.86rem] font-semibold text-white shadow-[0_0_18px_rgba(220,38,38,0.45)] hover:bg-[#b91c1c] disabled:opacity-40"
                >
                  <Mic className="h-4 w-4" />
                  <span>Record</span>
                </button>
              )}

              {recording && (
                <button
                  type="button"
                  onClick={handleStopContinuousRecord}
                  data-testid="vo-stop-btn"
                  className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-[#cbd5e1]/30 bg-[#1e222d] px-5 py-2.5 text-[0.86rem] font-semibold text-white hover:bg-[#2a2f3d]"
                >
                  <Square className="h-4 w-4 fill-[#dc2626] text-[#dc2626]" />
                  <span>Stop</span>
                </button>
              )}

              {!recording && audioBuffer && (
                <>
                  <button
                    type="button"
                    onClick={() => void handleStartContinuousRecord()}
                    disabled={submitting || punchMode !== 'idle'}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#cbd5e1]/20 bg-[#141720] px-3.5 py-2 text-[0.8rem] font-medium text-[#cbd5e1] hover:border-[#cbd5e1]/40 hover:text-white disabled:opacity-40"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>New Take</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleSubmitAndNext()}
                    disabled={submitting || punchMode !== 'idle'}
                    data-testid="vo-submit-next-btn"
                    className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-[#dc2626] px-4 py-2 text-[0.84rem] font-semibold text-white shadow-[0_0_16px_rgba(220,38,38,0.35)] hover:bg-[#b91c1c] disabled:opacity-40"
                  >
                    {submitting ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Send className="h-4 w-4" />
                    )}
                    <span>{submitting ? 'Exporting WAV…' : 'Submit & Next'}</span>
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
