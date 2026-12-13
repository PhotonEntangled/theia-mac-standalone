import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Mic,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  SkipForward,
  Square,
  Trash2,
} from 'lucide-react';
import { LiveAudioMeter } from './LiveAudioMeter';
import {
  formatSecondsShort,
  formatTimer,
  mimeToExt,
  pickRecorderMimeType,
  resolveEffectiveMimeType,
  shouldUseTimeslice,
  type VoiceoverItem,
} from './types';

interface LocalSceneTake {
  blob: Blob;
  url: string;
  mimeType: string;
  durationSeconds: number;
  uploadStatus: 'uploading' | 'saved' | 'error';
  uploadError?: string;
}

interface SceneCuesStudioProps {
  item: VoiceoverItem;
  onItemUpdated: (updated: VoiceoverItem) => void;
  onStitchSubmitted: (updated: VoiceoverItem) => Promise<void>;
  onError: (msg: string | null) => void;
}

export function SceneCuesStudio({
  item,
  onItemUpdated,
  onStitchSubmitted,
  onError,
}: SceneCuesStudioProps) {
  const [localTakes, setLocalTakes] = useState<Record<number, LocalSceneTake>>({});
  const [recordingSceneIdx, setRecordingSceneIdx] = useState<number | null>(null);
  const [recordingElapsed, setRecordingElapsed] = useState(0);
  const [activeStream, setActiveStream] = useState<MediaStream | null>(null);
  const [deletingIdx, setDeletingIdx] = useState<number | null>(null);
  const [playingIdx, setPlayingIdx] = useState<number | null>(null);
  const [stitching, setStitching] = useState(false);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const startedAtRef = useRef<number>(0);
  const stoppingRef = useRef<boolean>(false);
  const useTimesliceRef = useRef<boolean>(true);
  const recordingSceneIdxRef = useRef<number | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const cardRefs = useRef<Record<number, HTMLElement | null>>({});
  const localTakesRef = useRef<Record<number, LocalSceneTake>>({});
  const mountedRef = useRef<boolean>(true);

  localTakesRef.current = localTakes;
  recordingSceneIdxRef.current = recordingSceneIdx;

  // Abort any in-flight recording cleanly (unmount, item switch, or error)
  const abortActiveRecording = useCallback(() => {
    stoppingRef.current = false;
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    const recorder = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      recorder.onerror = null;
      if (recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          // ignore
        }
      }
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    chunksRef.current = [];
    setActiveStream(null);
    setRecordingSceneIdx(null);
    setRecordingElapsed(0);
  }, []);

  const stopPlayback = useCallback(() => {
    if (audioElRef.current) {
      audioElRef.current.pause();
      audioElRef.current.currentTime = 0;
      audioElRef.current = null;
    }
    setPlayingIdx(null);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    // Reset local takes when switching items
    abortActiveRecording();
    stopPlayback();
    setLocalTakes((prev) => {
      Object.values(prev).forEach((t) => URL.revokeObjectURL(t.url));
      return {};
    });
  }, [item.id, abortActiveRecording, stopPlayback]);

  useEffect(() => {
    return () => {
      abortActiveRecording();
      stopPlayback();
      Object.values(localTakesRef.current).forEach((t) => URL.revokeObjectURL(t.url));
    };
  }, [abortActiveRecording, stopPlayback]);

  const recordedSceneCount = useMemo(() => {
    return item.scenes.reduce((acc, scene, idx) => {
      const hasTake = Boolean(localTakes[idx] || scene.recording);
      return acc + (hasTake ? 1 : 0);
    }, 0);
  }, [item.scenes, localTakes]);

  const uploadingCount = useMemo(() => {
    return Object.values(localTakes).filter((t) => t.uploadStatus === 'uploading').length;
  }, [localTakes]);

  const unsavedErrorCount = useMemo(() => {
    return Object.values(localTakes).filter((t) => t.uploadStatus === 'error').length;
  }, [localTakes]);

  const totalRecordedDuration = useMemo(() => {
    return item.scenes.reduce((acc, scene, idx) => {
      const dur = localTakes[idx]?.durationSeconds ?? scene.recording?.durationSeconds ?? 0;
      return acc + dur;
    }, 0);
  }, [item.scenes, localTakes]);

  const nextEmptySceneIdx = useMemo(() => {
    return item.scenes.findIndex((scene, idx) => !localTakes[idx] && !scene.recording);
  }, [item.scenes, localTakes]);

  const uploadSceneTake = useCallback(
    async (sceneIndex: number, blob: Blob, mimeType: string, durationSeconds: number) => {
      setLocalTakes((prev) => {
        const existing = prev[sceneIndex];
        if (!existing) return prev;
        return {
          ...prev,
          [sceneIndex]: {
            ...existing,
            uploadStatus: 'uploading',
            uploadError: undefined,
          },
        };
      });
      onError(null);

      try {
        const form = new FormData();
        const ext = mimeToExt(mimeType);
        form.append('audio', blob, `scene-${sceneIndex + 1}.${ext}`);
        form.append('mimeType', mimeType);
        if (durationSeconds > 0) {
          form.append('durationSeconds', durationSeconds.toFixed(1));
        }

        const res = await fetch(
          `/api/aletheia/voiceovers/${encodeURIComponent(item.id)}/scenes/${sceneIndex}/recording`,
          {
            method: 'POST',
            body: form,
          },
        );
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error || `Scene ${sceneIndex + 1} upload failed (${res.status})`);
        }
        const data = (await res.json()) as { item?: VoiceoverItem };
        if (!mountedRef.current) return;

        setLocalTakes((prev) => {
          const existing = prev[sceneIndex];
          if (!existing || existing.blob !== blob) return prev;
          return {
            ...prev,
            [sceneIndex]: {
              ...existing,
              uploadStatus: 'saved',
              uploadError: undefined,
            },
          };
        });
        if (data.item) {
          onItemUpdated(data.item);
        }
      } catch (err) {
        if (!mountedRef.current) return;
        const msg =
          err instanceof Error ? err.message : `Failed to save scene ${sceneIndex + 1} recording`;
        // Keep the local take playable and offer an inline Retry Save button — never discard!
        setLocalTakes((prev) => {
          const existing = prev[sceneIndex];
          if (!existing || existing.blob !== blob) return prev;
          return {
            ...prev,
            [sceneIndex]: {
              ...existing,
              uploadStatus: 'error',
              uploadError: msg,
            },
          };
        });
        onError(msg);
      }
    },
    [item.id, onError, onItemUpdated],
  );

  const handleRetrySaveScene = useCallback(
    (sceneIndex: number) => {
      const local = localTakesRef.current[sceneIndex];
      if (!local || local.uploadStatus === 'uploading') return;
      void uploadSceneTake(sceneIndex, local.blob, local.mimeType, local.durationSeconds);
    },
    [uploadSceneTake],
  );

  const handleStartSceneRecord = useCallback(
    async (sceneIndex: number) => {
      if (recordingSceneIdxRef.current !== null || stoppingRef.current) return;
      onError(null);
      stopPlayback();

      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        onError('Microphone access is not available in this browser.');
        return;
      }
      if (typeof MediaRecorder === 'undefined') {
        onError('Audio recording (MediaRecorder) is not supported in this browser.');
        return;
      }

      // Scroll card gently into view
      const cardEl = cardRefs.current[sceneIndex];
      if (cardEl && typeof cardEl.scrollIntoView === 'function') {
        cardEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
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

        const requestedMime = pickRecorderMimeType();
        const recorder = requestedMime
          ? new MediaRecorder(stream, { mimeType: requestedMime })
          : new MediaRecorder(stream);
        mediaRecorderRef.current = recorder;
        chunksRef.current = [];
        stoppingRef.current = false;

        const useTimeslice = shouldUseTimeslice(recorder.mimeType || requestedMime);
        useTimesliceRef.current = useTimeslice;

        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) {
            chunksRef.current.push(ev.data);
          }
        };

        recorder.onerror = (ev) => {
          const recErr = (ev as Event & { error?: { message?: string } }).error;
          const errMsg = recErr?.message || 'Recorder encountered an unexpected error.';
          abortActiveRecording();
          onError(`Scene ${sceneIndex + 1} recording error: ${errMsg}`);
        };

        recorder.onstop = () => {
          const elapsed = Math.max(0.1, (Date.now() - startedAtRef.current) / 1000);
          const recordedChunks = chunksRef.current.slice();
          chunksRef.current = [];
          stoppingRef.current = false;
          mediaRecorderRef.current = null;

          if (streamRef.current) {
            streamRef.current.getTracks().forEach((t) => t.stop());
            streamRef.current = null;
          }
          setActiveStream(null);
          if (timerRef.current !== null) {
            window.clearInterval(timerRef.current);
            timerRef.current = null;
          }
          setRecordingSceneIdx(null);
          setRecordingElapsed(0);

          if (!mountedRef.current) return;

          const resolvedMime = resolveEffectiveMimeType(
            recordedChunks,
            recorder.mimeType,
            requestedMime,
          );
          const blob = new Blob(recordedChunks, { type: resolvedMime });

          if (blob.size === 0) {
            onError(
              `No audio was captured for Scene #${sceneIndex + 1}. Check microphone permissions and input level, then try again.`,
            );
            return;
          }

          const url = URL.createObjectURL(blob);
          const roundedDuration = Math.round(elapsed * 10) / 10;
          setLocalTakes((prev) => {
            if (prev[sceneIndex]?.url) URL.revokeObjectURL(prev[sceneIndex].url);
            return {
              ...prev,
              [sceneIndex]: {
                blob,
                url,
                mimeType: resolvedMime,
                durationSeconds: roundedDuration,
                uploadStatus: 'uploading',
              },
            };
          });
          void uploadSceneTake(sceneIndex, blob, resolvedMime, elapsed);
        };

        startedAtRef.current = Date.now();
        setRecordingElapsed(0);
        setRecordingSceneIdx(sceneIndex);
        if (useTimeslice) {
          recorder.start(250);
        } else {
          // Safari / iOS WebKit audio/mp4 flushes cleanly without a timeslice
          recorder.start();
        }

        timerRef.current = window.setInterval(() => {
          setRecordingElapsed((Date.now() - startedAtRef.current) / 1000);
        }, 150);
      } catch (err) {
        onError(
          err instanceof Error
            ? `Microphone error: ${err.message}`
            : 'Unable to access microphone.',
        );
        abortActiveRecording();
      }
    },
    [abortActiveRecording, onError, stopPlayback, uploadSceneTake],
  );

  const handleStopSceneRecord = useCallback(() => {
    if (stoppingRef.current) return;
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state === 'recording') {
      stoppingRef.current = true;
      if (useTimesliceRef.current && typeof recorder.requestData === 'function') {
        try {
          recorder.requestData();
        } catch {
          // ignore if browser disallows requestData right before stop
        }
      }
      try {
        recorder.stop();
      } catch (err) {
        stoppingRef.current = false;
        abortActiveRecording();
        onError(
          err instanceof Error ? `Failed to stop recorder: ${err.message}` : 'Failed to stop recorder.',
        );
      }
    } else if (recorder && recorder.state === 'paused') {
      stoppingRef.current = true;
      try {
        recorder.stop();
      } catch {
        abortActiveRecording();
      }
    } else {
      abortActiveRecording();
    }
  }, [abortActiveRecording, onError]);

  const handleTogglePlayScene = useCallback(
    (sceneIndex: number) => {
      if (playingIdx === sceneIndex) {
        stopPlayback();
        return;
      }
      stopPlayback();

      const local = localTakes[sceneIndex];
      const serverRec = item.scenes[sceneIndex]?.recording;
      const src =
        local?.url ||
        (serverRec
          ? `/api/aletheia/voiceovers/${encodeURIComponent(item.id)}/scenes/${sceneIndex}/audio?t=${encodeURIComponent(serverRec.recordedAt)}`
          : null);
      if (!src) return;

      const audio = new Audio(src);
      audioElRef.current = audio;
      setPlayingIdx(sceneIndex);
      audio.onended = () => {
        setPlayingIdx(null);
        audioElRef.current = null;
      };
      audio.onerror = () => {
        setPlayingIdx(null);
        audioElRef.current = null;
        onError(`Could not play scene ${sceneIndex + 1} audio.`);
      };
      void audio.play().catch((err) => {
        setPlayingIdx(null);
        audioElRef.current = null;
        onError(err instanceof Error ? err.message : 'Playback failed');
      });
    },
    [item.id, item.scenes, localTakes, onError, playingIdx, stopPlayback],
  );

  const handleDeleteScene = useCallback(
    async (sceneIndex: number) => {
      onError(null);
      if (playingIdx === sceneIndex) stopPlayback();
      setDeletingIdx(sceneIndex);
      try {
        // Always clear local blob
        setLocalTakes((prev) => {
          if (!prev[sceneIndex]) return prev;
          URL.revokeObjectURL(prev[sceneIndex].url);
          const next = { ...prev };
          delete next[sceneIndex];
          return next;
        });

        if (item.scenes[sceneIndex]?.recording) {
          const res = await fetch(
            `/api/aletheia/voiceovers/${encodeURIComponent(item.id)}/scenes/${sceneIndex}/recording`,
            { method: 'DELETE' },
          );
          if (!res.ok) {
            const body = (await res.json().catch(() => ({}))) as { error?: string };
            throw new Error(body.error || `Delete failed (${res.status})`);
          }
          const data = (await res.json()) as { item?: VoiceoverItem };
          if (data.item) {
            onItemUpdated(data.item);
          }
        }
      } catch (err) {
        onError(
          err instanceof Error ? err.message : `Failed to delete scene ${sceneIndex + 1}`,
        );
      } finally {
        setDeletingIdx(null);
      }
    },
    [item.id, item.scenes, onError, onItemUpdated, playingIdx, stopPlayback],
  );

  const handleStitchAndSubmit = useCallback(async () => {
    if (stitching || recordingSceneIdx !== null || uploadingCount > 0) return;
    if (recordedSceneCount === 0) return;
    if (unsavedErrorCount > 0) {
      onError('One or more scene takes failed to save. Click Retry Save before stitching.');
      return;
    }

    setStitching(true);
    onError(null);
    stopPlayback();

    try {
      const res = await fetch(
        `/api/aletheia/voiceovers/${encodeURIComponent(item.id)}/stitch`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ gapSeconds: 0.2 }),
        },
      );
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `Stitch failed (${res.status})`);
      }
      const data = (await res.json()) as { item?: VoiceoverItem };
      if (data.item) {
        await onStitchSubmitted(data.item);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to stitch scene recordings');
    } finally {
      setStitching(false);
    }
  }, [
    item.id,
    onError,
    onStitchSubmitted,
    recordedSceneCount,
    recordingSceneIdx,
    stitching,
    stopPlayback,
    unsavedErrorCount,
    uploadingCount,
  ]);

  const isBusy = recordingSceneIdx !== null || stitching;
  const allRecorded = recordedSceneCount === item.scenes.length && item.scenes.length > 0;

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      {/* Scene Cards Scroll Area */}
      <div className="flex-1 overflow-y-auto px-4 py-3">
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-3 pb-4">
          {/* Quick One-Tap Progress Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#cbd5e1]/15 bg-[#101218] px-3.5 py-2.5">
            <div className="flex items-center gap-2.5">
              <span className="font-mono text-[0.74rem] font-semibold text-[#f8fafc]">
                {recordedSceneCount} / {item.scenes.length} Scenes
              </span>
              <div className="h-1.5 w-24 overflow-hidden rounded-full bg-[#cbd5e1]/15">
                <div
                  className={`h-full transition-all ${allRecorded ? 'bg-[#10b981]' : 'bg-[#dc2626]'}`}
                  style={{
                    width: `${item.scenes.length > 0 ? Math.round((recordedSceneCount / item.scenes.length) * 100) : 0}%`,
                  }}
                />
              </div>
              {totalRecordedDuration > 0 && (
                <span className="font-mono text-[0.7rem] text-[#cbd5e1]/60">
                  {formatSecondsShort(totalRecordedDuration)}
                </span>
              )}
            </div>

            {nextEmptySceneIdx >= 0 ? (
              <button
                type="button"
                onClick={() => void handleStartSceneRecord(nextEmptySceneIdx)}
                disabled={isBusy}
                data-testid="vo-record-next-empty-btn"
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#dc2626] px-3 py-1.5 text-[0.76rem] font-semibold text-white shadow-[0_0_12px_rgba(220,38,38,0.35)] hover:bg-[#b91c1c] disabled:opacity-40"
              >
                <SkipForward className="h-3.5 w-3.5" />
                <span>Record Next Empty (#{nextEmptySceneIdx + 1})</span>
              </button>
            ) : (
              <span className="inline-flex items-center gap-1 font-mono text-[0.72rem] text-[#6ee7b7]">
                <CheckCircle2 className="h-3.5 w-3.5" />
                All scenes captured
              </span>
            )}
          </div>

          {/* Individual Scene Cards */}
          {item.scenes.map((scene, idx) => {
            const isRec = recordingSceneIdx === idx;
            const local = localTakes[idx];
            const serverRec = scene.recording;
            const isUploading = local?.uploadStatus === 'uploading';
            const hasSaveError = local?.uploadStatus === 'error';
            const isDeleting = deletingIdx === idx;
            const isPlaying = playingIdx === idx;
            const hasTake = Boolean(local || serverRec);
            const dur = local?.durationSeconds ?? serverRec?.durationSeconds;

            return (
              <section
                key={scene.id}
                ref={(el) => {
                  cardRefs.current[idx] = el;
                }}
                data-testid={`vo-scene-card-${idx}`}
                className={`rounded-xl border p-4 shadow-sm transition-colors ${
                  isRec
                    ? 'border-[#dc2626] bg-[#161015] shadow-[0_0_20px_rgba(220,38,38,0.2)]'
                    : hasSaveError
                      ? 'border-[#f59e0b]/55 bg-[#181410]'
                      : hasTake
                        ? 'border-[#10b981]/30 bg-[#11151a]'
                        : 'border-[#cbd5e1]/15 bg-[#11131a]'
                }`}
              >
                {/* Card Header: Title, Window & Status Pill */}
                <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 border-b border-[#cbd5e1]/10 pb-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[0.74rem] font-semibold uppercase tracking-[0.08em] text-[#fca5a5]">
                      {scene.title}
                    </span>
                    {scene.window && (
                      <span className="rounded bg-[#0b0c10] px-2 py-0.5 font-mono text-[0.66rem] text-[#cbd5e1]/70">
                        {scene.window}
                      </span>
                    )}
                  </div>

                  {/* Status Pill */}
                  {isRec ? (
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-[#dc2626]/60 bg-[#dc2626]/20 px-2.5 py-0.5 font-mono text-[0.66rem] font-semibold text-[#fca5a5]">
                      <span className="h-2 w-2 animate-pulse rounded-full bg-[#dc2626]" />
                      Recording · {formatSecondsShort(recordingElapsed)}
                    </span>
                  ) : isUploading ? (
                    <span className="inline-flex items-center gap-1 rounded-full border border-[#cbd5e1]/30 bg-[#cbd5e1]/10 px-2.5 py-0.5 font-mono text-[0.66rem] text-[#e2e8f0]">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      Saving{dur ? ` · ${formatSecondsShort(dur)}` : '…'}
                    </span>
                  ) : hasSaveError ? (
                    <span className="inline-flex items-center gap-1 rounded-full border border-[#f59e0b]/50 bg-[#f59e0b]/15 px-2.5 py-0.5 font-mono text-[0.66rem] font-semibold text-[#fcd34d]">
                      <AlertTriangle className="h-3 w-3" />
                      Unsaved{dur ? ` · ${formatSecondsShort(dur)}` : ''}
                    </span>
                  ) : hasTake ? (
                    <span className="inline-flex items-center gap-1 rounded-full border border-[#10b981]/40 bg-[#10b981]/15 px-2.5 py-0.5 font-mono text-[0.66rem] font-semibold text-[#6ee7b7]">
                      <CheckCircle2 className="h-3 w-3" />
                      Recorded{dur ? ` · ${formatSecondsShort(dur)}` : ''}
                    </span>
                  ) : (
                    <span className="inline-flex items-center rounded-full border border-[#cbd5e1]/20 bg-[#0b0c10] px-2.5 py-0.5 font-mono text-[0.66rem] text-[#cbd5e1]/55">
                      Empty
                    </span>
                  )}
                </div>

                {/* Spoken Lines */}
                <div className="space-y-2 text-[1.18rem] leading-[1.58] font-medium text-[#f8fafc] sm:text-[1.3rem]">
                  {scene.lines.map((line, lineIdx) => (
                    <p key={lineIdx}>{line}</p>
                  ))}
                </div>

                {scene.visualCue && (
                  <p className="mt-2 font-mono text-[0.65rem] text-[#cbd5e1]/45">
                    Visual: {scene.visualCue}
                  </p>
                )}

                {/* Inline Save Error Banner with Retry Save (never silently drop a take) */}
                {hasSaveError && (
                  <div
                    data-testid={`vo-scene-error-${idx}`}
                    className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#f59e0b]/45 bg-[#f59e0b]/10 px-3 py-2 text-[0.74rem] text-[#fde68a]"
                  >
                    <span className="min-w-0 flex-1">
                      Take kept locally — save failed: {local.uploadError || 'Network error'}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleRetrySaveScene(idx)}
                      data-testid={`vo-scene-retry-${idx}`}
                      className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-[#f59e0b]/60 bg-[#f59e0b]/20 px-2.5 py-1 text-[0.72rem] font-semibold text-[#fef3c7] hover:bg-[#f59e0b]/35"
                    >
                      <RefreshCw className="h-3 w-3" />
                      <span>Retry Save</span>
                    </button>
                  </div>
                )}

                {/* Live Audio Meter when recording this scene */}
                {isRec && (
                  <div className="mt-3">
                    <LiveAudioMeter stream={activeStream} active={isRec} height={36} />
                  </div>
                )}

                {/* Per-Scene Controls */}
                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[#cbd5e1]/10 pt-2.5">
                  {isRec ? (
                    <button
                      type="button"
                      onClick={handleStopSceneRecord}
                      data-testid={`vo-scene-stop-${idx}`}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[#cbd5e1]/30 bg-[#1e222d] px-4 py-1.5 text-[0.78rem] font-semibold text-white hover:bg-[#2a2f3d]"
                    >
                      <Square className="h-3.5 w-3.5 fill-[#dc2626] text-[#dc2626]" />
                      <span>Stop ({formatTimer(recordingElapsed)})</span>
                    </button>
                  ) : !hasTake ? (
                    <button
                      type="button"
                      onClick={() => void handleStartSceneRecord(idx)}
                      disabled={isBusy}
                      data-testid={`vo-scene-record-${idx}`}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-[#dc2626] px-4 py-1.5 text-[0.78rem] font-semibold text-white shadow-[0_0_12px_rgba(220,38,38,0.35)] hover:bg-[#b91c1c] disabled:opacity-40"
                    >
                      <Mic className="h-3.5 w-3.5" />
                      <span>Record</span>
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => handleTogglePlayScene(idx)}
                        disabled={isBusy}
                        data-testid={`vo-scene-play-${idx}`}
                        className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[0.76rem] font-medium transition-colors disabled:opacity-40 ${
                          isPlaying
                            ? 'border-[#dc2626]/60 bg-[#dc2626]/20 text-[#fca5a5]'
                            : 'border-[#cbd5e1]/20 bg-[#0b0c10] text-[#e2e8f0] hover:border-[#cbd5e1]/40 hover:text-white'
                        }`}
                      >
                        {isPlaying ? (
                          <Pause className="h-3.5 w-3.5" />
                        ) : (
                          <Play className="h-3.5 w-3.5" />
                        )}
                        <span>{isPlaying ? 'Stop' : 'Play'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleStartSceneRecord(idx)}
                        disabled={isBusy || isUploading}
                        data-testid={`vo-scene-redo-${idx}`}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#cbd5e1]/20 bg-[#141720] px-3 py-1.5 text-[0.76rem] font-medium text-[#cbd5e1] hover:border-[#dc2626]/50 hover:text-white disabled:opacity-40"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>Redo</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleDeleteScene(idx)}
                        disabled={isBusy || isDeleting || isUploading}
                        data-testid={`vo-scene-delete-${idx}`}
                        aria-label={`Delete scene ${idx + 1} recording`}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[#cbd5e1]/15 bg-transparent px-2.5 py-1.5 text-[0.76rem] text-[#cbd5e1]/60 hover:border-[#dc2626]/50 hover:text-[#fca5a5] disabled:opacity-40"
                      >
                        {isDeleting ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="h-3.5 w-3.5" />
                        )}
                        <span>Delete</span>
                      </button>
                    </>
                  )}
                </div>
              </section>
            );
          })}
        </div>
      </div>

      {/* Sticky Bottom Stitch & Submit Bar */}
      <footer className="shrink-0 border-t border-[#cbd5e1]/15 bg-[#0f1117] px-4 pt-3 pb-[max(env(safe-area-inset-bottom),0.9rem)]">
        <div className="mx-auto flex w-full max-w-2xl flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-col font-mono text-[0.76rem]">
            <span className="text-[#f8fafc]">
              {recordedSceneCount}/{item.scenes.length} scenes ready
              {totalRecordedDuration > 0 ? ` · ${formatSecondsShort(totalRecordedDuration)}` : ''}
            </span>
            <span className="text-[0.66rem] text-[#cbd5e1]/50">
              {uploadingCount > 0
                ? `Saving ${uploadingCount} scene clip${uploadingCount > 1 ? 's' : ''}…`
                : unsavedErrorCount > 0
                  ? `${unsavedErrorCount} clip${unsavedErrorCount > 1 ? 's' : ''} need Retry Save`
                  : 'Saves per-scene clips + stitches master WAV via ffmpeg'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {recordingSceneIdx !== null ? (
              <button
                type="button"
                onClick={handleStopSceneRecord}
                className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-[#cbd5e1]/30 bg-[#1e222d] px-4 py-2 text-[0.82rem] font-semibold text-white hover:bg-[#2a2f3d]"
              >
                <Square className="h-3.5 w-3.5 fill-[#dc2626] text-[#dc2626]" />
                <span>Stop Scene #{recordingSceneIdx + 1}</span>
              </button>
            ) : (
              <>
                {nextEmptySceneIdx >= 0 && (
                  <button
                    type="button"
                    onClick={() => void handleStartSceneRecord(nextEmptySceneIdx)}
                    disabled={isBusy}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#dc2626]/50 bg-[#dc2626]/15 px-3.5 py-2 text-[0.8rem] font-semibold text-[#fca5a5] hover:bg-[#dc2626] hover:text-white disabled:opacity-40"
                  >
                    <Mic className="h-3.5 w-3.5" />
                    <span>Next Empty (#{nextEmptySceneIdx + 1})</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => void handleStitchAndSubmit()}
                  disabled={isBusy || uploadingCount > 0 || unsavedErrorCount > 0 || recordedSceneCount === 0}
                  data-testid="vo-stitch-submit-btn"
                  className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-[#dc2626] px-4 py-2 text-[0.84rem] font-semibold text-white shadow-[0_0_16px_rgba(220,38,38,0.35)] hover:bg-[#b91c1c] disabled:opacity-40"
                >
                  {stitching ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Send className="h-4 w-4" />
                  )}
                  <span>
                    {stitching
                      ? 'Stitching…'
                      : allRecorded
                        ? 'Stitch & Submit'
                        : `Stitch ${recordedSceneCount}/${item.scenes.length} & Submit`}
                  </span>
                </button>
              </>
            )}
          </div>
        </div>
      </footer>
    </div>
  );
}
