'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { sfx } from '../../../lib/sfx';
import { startCoding } from '../../../lib/coder-tools';

export interface LiveStudioHudState {
  videoFile: string;
  compositionId: string;
  playing: boolean;
  currentTimeSec: number;
  formattedTime: string;
  totalDurationSec: number;
  frame: number;
  totalFrames: number;
  fps: number;
  sceneId: string;
  sceneTitle: string;
  componentName: string;
  sourceFile: string;
  beatId: string;
  beatText: string;
  openNotesCount: number;
}

interface StudioSceneMeta {
  id: string;
  title: string;
  startSec: number;
  endSec: number;
  startFrame: number;
  endFrame: number;
  durationInFrames: number;
  componentName: string;
  sourceFile: string;
  startLine?: number;
  endLine?: number;
}

interface StudioBeatMeta {
  id: string;
  sceneId: string;
  text: string;
  startSec: number;
  endSec: number;
  startFrame: number;
  endFrame: number;
}

interface StudioManifest {
  videoFile: string;
  compositionId: 'SozoProposalFilm' | 'KurzgesagtShort';
  fps: number;
  width: number;
  height: number;
  totalDurationSec: number;
  totalFrames: number;
  scenes: StudioSceneMeta[];
  beats: StudioBeatMeta[];
}

interface StudioDirectorNote {
  id: string;
  videoFile: string;
  createdAt: number;
  author: 'user' | 'voice' | 'theia-vision';
  status: 'open' | 'addressed';
  timestampSec: number;
  formattedTime: string;
  frame: number;
  fps: number;
  sceneId: string;
  sceneTitle: string;
  componentName: string;
  sourceFile: string;
  beatId: string;
  beatText: string;
  note: string;
  remotionFix?: string;
  thumbnailDataUrl?: string;
}

interface StudioVideoEntry {
  file: string;
  sizeBytes: number;
  mtimeMs: number;
}

interface RenderStageState {
  status: 'pending' | 'running' | 'done' | 'skipped' | 'warn' | 'error';
  detail?: string;
}

interface RenderJobState {
  status: 'idle' | 'rendering' | 'done' | 'error';
  project?: string;
  file: string;
  compositionId: string;
  currentStage?: string;
  stages?: Record<string, RenderStageState>;
  startedAt: number;
  finishedAt?: number;
  logLines: string[];
  error?: string;
  outputMtimeMs?: number;
}

export interface StudioCommandDetail {
  action:
    | 'play'
    | 'pause'
    | 'stop'
    | 'toggle'
    | 'rewind'
    | 'fast_forward'
    | 'seek'
    | 'step_frames'
    | 'jump_scene'
    | 'set_speed'
    | 'add_note'
    | 'auto_note';
  seconds?: number;
  frames?: number;
  scene?: string;
  sceneId?: string;
  speed?: number;
  note?: string;
  respond?: (res: Record<string, unknown>) => void;
}

declare global {
  interface Window {
    __aletheiaStudioState?: LiveStudioHudState | null;
  }
}

function formatTime(sec: number): string {
  const clamped = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(clamped / 60);
  const rem = clamped - mins * 60;
  const wholeSecs = Math.floor(rem);
  const centis = Math.floor((rem - wholeSecs) * 100);
  return `${String(mins).padStart(2, '0')}:${String(wholeSecs).padStart(2, '0')}.${String(centis).padStart(2, '0')}`;
}

function downsampleTo16kInt16(chunks: Float32Array[], inputRate: number): Int16Array {
  let totalLen = 0;
  for (const c of chunks) totalLen += c.length;
  const merged = new Float32Array(totalLen);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }
  const targetRate = 16000;
  if (inputRate === targetRate) {
    const out = new Int16Array(merged.length);
    for (let i = 0; i < merged.length; i++) {
      const s = Math.max(-1, Math.min(1, merged[i]));
      out[i] = s < 0 ? s * 32768 : s * 32767;
    }
    return out;
  }
  const ratio = inputRate / targetRate;
  const outLen = Math.max(1, Math.round(merged.length / ratio));
  const out = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.min(merged.length - 1, Math.floor(pos));
    const s = Math.max(-1, Math.min(1, merged[idx]));
    out[i] = s < 0 ? s * 32768 : s * 32767;
  }
  return out;
}

export function KurzgesagtStudioWidget() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const micStopRef = useRef<(() => void) | null>(null);

  const [studioRoot, setStudioRoot] = useState('C:\\Projects\\Aletheia Nexus\\kurzgesagt-studio');
  const [videos, setVideos] = useState<StudioVideoEntry[]>([]);
  const [selectedFile, setSelectedFile] = useState<string>('SozoProposalFilm.mp4');
  const [videoVersion, setVideoVersion] = useState<number>(Date.now());
  const [manifest, setManifest] = useState<StudioManifest | null>(null);
  const [notes, setNotes] = useState<StudioDirectorNote[]>([]);
  const [playing, setPlaying] = useState(false);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1);

  const [noteInput, setNoteInput] = useState('');
  const [noteAuthor, setNoteAuthor] = useState<'user' | 'voice'>('user');
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [savingNote, setSavingNote] = useState(false);
  const [dispatching, setDispatching] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [renderJob, setRenderJob] = useState<RenderJobState | null>(null);

  const loadVideos = useCallback(async (fileOverride?: string) => {
    try {
      const target = fileOverride ?? selectedFile;
      const qs = target ? `?file=${encodeURIComponent(target)}` : '';
      const res = await fetch(`/api/aletheia/studio/videos${qs}`, { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as {
        ok?: boolean;
        studioRoot?: string;
        selectedFile?: string | null;
        videos?: StudioVideoEntry[];
        manifest?: StudioManifest | null;
        notes?: StudioDirectorNote[];
      };
      if (data.studioRoot) setStudioRoot(data.studioRoot);
      if (Array.isArray(data.videos)) setVideos(data.videos);
      if (data.selectedFile) setSelectedFile(data.selectedFile);
      if (data.manifest !== undefined) setManifest(data.manifest);
      if (Array.isArray(data.notes)) setNotes(data.notes);
      setVideoVersion(Date.now());
    } catch {
      setStatusMsg('Could not load Studio videos.');
    }
  }, [selectedFile]);

  useEffect(() => {
    void loadVideos('SozoProposalFilm.mp4');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fps = manifest?.fps ?? 60;
  const effectiveDuration = durationSec > 0 ? durationSec : manifest?.totalDurationSec ?? 1;
  const totalFrames = manifest?.totalFrames ?? Math.max(1, Math.round(effectiveDuration * fps));
  const currentFrame = Math.min(totalFrames, Math.max(0, Math.round(currentTimeSec * fps)));

  const activeScene = useMemo<StudioSceneMeta | null>(() => {
    if (!manifest?.scenes.length) return null;
    return (
      manifest.scenes.find((s) => currentTimeSec >= s.startSec && currentTimeSec <= s.endSec) ??
      manifest.scenes[manifest.scenes.length - 1]
    );
  }, [currentTimeSec, manifest]);

  const activeBeat = useMemo<StudioBeatMeta | null>(() => {
    if (!manifest?.beats.length) return null;
    return (
      manifest.beats.find((b) => currentTimeSec >= b.startSec && currentTimeSec <= b.endSec) ??
      (activeScene ? manifest.beats.find((b) => b.sceneId === activeScene.id) ?? null : null)
    );
  }, [activeScene, currentTimeSec, manifest]);

  const openNotes = useMemo(() => notes.filter((n) => n.status === 'open'), [notes]);

  const liveState = useMemo<LiveStudioHudState>(
    () => ({
      videoFile: selectedFile,
      compositionId: manifest?.compositionId ?? 'SozoProposalFilm',
      playing,
      currentTimeSec: Number(currentTimeSec.toFixed(3)),
      formattedTime: formatTime(currentTimeSec),
      totalDurationSec: Number(effectiveDuration.toFixed(3)),
      frame: currentFrame,
      totalFrames,
      fps,
      sceneId: activeScene?.id ?? '',
      sceneTitle: activeScene?.title ?? '',
      componentName: activeScene?.componentName ?? '',
      sourceFile: activeScene?.sourceFile ?? '',
      beatId: activeBeat?.id ?? '',
      beatText: activeBeat?.text ?? '',
      openNotesCount: openNotes.length,
    }),
    [
      activeBeat,
      activeScene,
      currentFrame,
      currentTimeSec,
      effectiveDuration,
      fps,
      manifest?.compositionId,
      openNotes.length,
      playing,
      selectedFile,
      totalFrames,
    ],
  );

  useEffect(() => {
    window.__aletheiaStudioState = liveState;
    return () => {
      window.__aletheiaStudioState = null;
    };
  }, [liveState]);

  const captureFrameDataUrl = useCallback((maxWidth = 960, quality = 0.84): string | undefined => {
    const vid = videoRef.current;
    if (!vid || vid.videoWidth <= 0 || vid.videoHeight <= 0) return undefined;
    try {
      const scale = Math.min(1, maxWidth / vid.videoWidth);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(vid.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(vid.videoHeight * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) return undefined;
      ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', quality);
    } catch {
      return undefined;
    }
  }, []);

  const pauseVideo = useCallback(() => {
    const vid = videoRef.current;
    if (vid && !vid.paused) {
      vid.pause();
    }
  }, []);

  const seekTo = useCallback((sec: number, autoPause = false) => {
    const vid = videoRef.current;
    if (!vid) return 0;
    const maxT = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : effectiveDuration;
    const clamped = Math.max(0, Math.min(maxT, sec));
    vid.currentTime = clamped;
    setCurrentTimeSec(clamped);
    if (autoPause && !vid.paused) vid.pause();
    return clamped;
  }, [effectiveDuration]);

  const handleAddNote = useCallback(
    async (explicitText?: string, authorOverride?: 'user' | 'voice'): Promise<StudioDirectorNote | null> => {
      const text = (explicitText ?? noteInput).trim();
      if (!text || savingNote) return null;
      pauseVideo();
      setSavingNote(true);
      setStatusMsg(null);
      sfx('select_confirm', 0.4);
      const ts = videoRef.current?.currentTime ?? currentTimeSec;
      const thumb = captureFrameDataUrl(480, 0.72);
      try {
        const res = await fetch('/api/aletheia/studio/notes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            file: selectedFile,
            timestampSec: ts,
            note: text,
            author: authorOverride ?? noteAuthor,
            thumbnailDataUrl: thumb,
          }),
        });
        const data = (await res.json()) as { ok?: boolean; note?: StudioDirectorNote; notes?: StudioDirectorNote[]; error?: string };
        if (!res.ok || !data.ok) {
          setStatusMsg(data.error || 'Could not save note.');
          return null;
        }
        if (Array.isArray(data.notes)) setNotes(data.notes);
        if (!explicitText) {
          setNoteInput('');
          setNoteAuthor('user');
        }
        setStatusMsg(`Saved note at ${formatTime(ts)} (Frame ${Math.round(ts * fps)}).`);
        return data.note ?? null;
      } catch {
        setStatusMsg('Failed to save note.');
        return null;
      } finally {
        setSavingNote(false);
      }
    },
    [captureFrameDataUrl, currentTimeSec, fps, noteAuthor, noteInput, pauseVideo, savingNote, selectedFile],
  );

  const handleAnalyzeFrame = useCallback(
    async (hintOverride?: string): Promise<{ observation: string; remotionFix: string; savedNote?: StudioDirectorNote } | null> => {
      if (analyzing) return null;
      pauseVideo();
      setAnalyzing(true);
      setStatusMsg('Inspecting paused frame with THEIA Vision...');
      sfx('click_sfx', 0.4);
      const ts = videoRef.current?.currentTime ?? currentTimeSec;
      const imageDataUrl = captureFrameDataUrl(960, 0.86);
      const hint = (hintOverride ?? noteInput).trim();
      try {
        const res = await fetch('/api/aletheia/studio/analyze-frame', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            file: selectedFile,
            timestampSec: ts,
            imageDataUrl,
            userHint: hint || undefined,
            autoSave: true,
          }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          observation?: string;
          remotionFix?: string;
          savedNote?: StudioDirectorNote;
          notes?: StudioDirectorNote[];
          error?: string;
        };
        if (!res.ok || !data.ok || !data.observation) {
          setStatusMsg(data.error || 'Frame analysis failed.');
          return null;
        }
        if (Array.isArray(data.notes)) setNotes(data.notes);
        if (!hintOverride && hint) setNoteInput('');
        setStatusMsg(`AI logged note at ${formatTime(ts)} (Frame ${Math.round(ts * fps)}).`);
        return {
          observation: data.observation,
          remotionFix: data.remotionFix || '',
          savedNote: data.savedNote,
        };
      } catch {
        setStatusMsg('Frame analyzer unreachable.');
        return null;
      } finally {
        setAnalyzing(false);
      }
    },
    [analyzing, captureFrameDataUrl, currentTimeSec, fps, noteInput, pauseVideo, selectedFile],
  );

  const toggleVoiceNote = useCallback(async () => {
    if (recording && micStopRef.current) {
      micStopRef.current();
      micStopRef.current = null;
      return;
    }
    pauseVideo();
    setStatusMsg(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setStatusMsg('Microphone unavailable in this browser view.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const audioCtx = new AudioCtx();
      const source = audioCtx.createMediaStreamSource(stream);
      const processor = audioCtx.createScriptProcessor(4096, 1, 1);
      const chunks: Float32Array[] = [];

      processor.onaudioprocess = (ev) => {
        const ch = ev.inputBuffer.getChannelData(0);
        chunks.push(new Float32Array(ch));
      };
      source.connect(processor);
      processor.connect(audioCtx.destination);
      setRecording(true);
      sfx('click_sfx', 0.4);

      micStopRef.current = () => {
        setRecording(false);
        try { processor.disconnect(); } catch { /* ignore */ }
        try { source.disconnect(); } catch { /* ignore */ }
        stream.getTracks().forEach((t) => t.stop());
        const rate = audioCtx.sampleRate;
        void audioCtx.close().catch(() => {});

        const pcm = downsampleTo16kInt16(chunks, rate);
        setTranscribing(true);
        setStatusMsg('Transcribing voice note...');
        void fetch('/api/aletheia/studio/transcribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: new Blob([pcm.buffer as ArrayBuffer], { type: 'application/octet-stream' }),
        })
          .then(async (r) => {
            const d = (await r.json().catch(() => null)) as { ok?: boolean; text?: string; error?: string } | null;
            if (r.ok && d?.ok && d.text?.trim()) {
              setNoteInput((prev) => (prev.trim() ? `${prev.trim()} ${d.text!.trim()}` : d.text!.trim()));
              setNoteAuthor('voice');
              setStatusMsg('Voice note transcribed. Press Enter or click + Note / AI Note Frame.');
              inputRef.current?.focus();
            } else {
              setStatusMsg(d?.error || 'Could not transcribe audio.');
            }
          })
          .catch(() => {
            setStatusMsg('Voice transcription service unreachable.');
          })
          .finally(() => {
            setTranscribing(false);
          });
      };
    } catch {
      setRecording(false);
      setStatusMsg('Microphone permission denied.');
    }
  }, [pauseVideo, recording]);

  const toggleNoteStatus = useCallback(async (note: StudioDirectorNote) => {
    const nextStatus = note.status === 'open' ? 'addressed' : 'open';
    try {
      const res = await fetch('/api/aletheia/studio/notes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file: selectedFile, id: note.id, status: nextStatus }),
      });
      const data = (await res.json()) as { ok?: boolean; notes?: StudioDirectorNote[] };
      if (res.ok && data.ok && Array.isArray(data.notes)) setNotes(data.notes);
    } catch {
      /* ignore */
    }
  }, [selectedFile]);

  const deleteNote = useCallback(async (id: string) => {
    try {
      const res = await fetch(`/api/aletheia/studio/notes?file=${encodeURIComponent(selectedFile)}&id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const data = (await res.json()) as { ok?: boolean; notes?: StudioDirectorNote[] };
      if (res.ok && data.ok && Array.isArray(data.notes)) setNotes(data.notes);
    } catch {
      /* ignore */
    }
  }, [selectedFile]);

  const buildRevisionSpec = useCallback((): string => {
    const lines = [
      `Kurzgesagt Studio Director Revision Spec`,
      `Target Video: ${selectedFile} (${manifest?.compositionId ?? 'SozoProposalFilm'}, ${fps}fps)`,
      `Project Folder: ${studioRoot}`,
      '',
      `Open Director Notes (${openNotes.length}):`,
    ];
    for (let i = 0; i < openNotes.length; i++) {
      const n = openNotes[i];
      const sc = manifest?.scenes.find((s) => s.id === n.sceneId);
      const lineRef = sc?.startLine ? `:${sc.startLine}-${sc.endLine ?? sc.startLine}` : '';
      lines.push(
        `${i + 1}. [${n.formattedTime} | Frame ${n.frame}] Scene ${n.sceneId} (${n.componentName} in ${n.sourceFile}${lineRef})`,
        `   Beat: "${n.beatText || 'N/A'}"`,
        `   Note (${n.author}): ${n.note}`,
      );
      if (n.remotionFix) lines.push(`   Suggested Fix: ${n.remotionFix}`);
    }
    lines.push(
      '',
      'Verification requirement: run `npm run typecheck` in kurzgesagt-studio after applying edits.',
    );
    return lines.join('\n');
  }, [fps, manifest, openNotes, selectedFile, studioRoot]);

  const handleSendToCodingAgent = useCallback(async () => {
    if (openNotes.length === 0 || dispatching) return;
    setDispatching(true);
    sfx('select_confirm', 0.5);
    const task = buildRevisionSpec();
    try {
      const result = await startCoding({
        action: 'start',
        folder: studioRoot,
        task,
      });
      if ('error' in result && result.error) {
        setStatusMsg(String(result.error));
      } else {
        setStatusMsg(`Dispatched ${openNotes.length} open note(s) to Coding Agent.`);
      }
    } catch {
      setStatusMsg('Could not reach Coding Agent.');
    } finally {
      setDispatching(false);
    }
  }, [buildRevisionSpec, dispatching, openNotes.length, studioRoot]);

  const handleCopySpec = useCallback(() => {
    if (openNotes.length === 0) return;
    const spec = buildRevisionSpec();
    void navigator.clipboard?.writeText(spec).then(() => {
      setStatusMsg(`Copied ${openNotes.length} open note(s) as engineering spec.`);
    }).catch(() => {
      setStatusMsg('Clipboard copy failed.');
    });
  }, [buildRevisionSpec, openNotes.length]);

  const startRender = useCallback(async (skipQa = false) => {
    if (renderJob?.status === 'rendering') return;
    sfx('select_confirm', 0.5);
    setStatusMsg(skipQa ? `Starting Fast Render for ${selectedFile}...` : `Starting Verified Build for ${selectedFile}...`);
    try {
      const res = await fetch('/api/aletheia/studio/render', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file: selectedFile, skipQa }),
      });
      const data = (await res.json()) as { job?: RenderJobState; error?: string };
      if (data.job) setRenderJob(data.job);
      if (!res.ok) setStatusMsg(data.error || 'Could not start pipeline.');
    } catch {
      setStatusMsg('Pipeline endpoint unreachable.');
    }
  }, [renderJob?.status, selectedFile]);

  useEffect(() => {
    void fetch('/api/aletheia/studio/render', { cache: 'no-store' })
      .then((r) => r.json() as Promise<{ job?: RenderJobState }>)
      .then((data) => {
        if (data.job && data.job.status !== 'idle') setRenderJob(data.job);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (renderJob?.status !== 'rendering') return;
    const timer = window.setInterval(() => {
      void fetch('/api/aletheia/studio/render', { cache: 'no-store' })
        .then((r) => r.json() as Promise<{ job?: RenderJobState }>)
        .then((data) => {
          if (!data.job) return;
          setRenderJob(data.job);
          if (data.job.status === 'done') {
            const savedPos = videoRef.current?.currentTime ?? 0;
            setVideoVersion(data.job.outputMtimeMs || Date.now());
            setStatusMsg('Render complete. Reloaded video and synced Downloads.');
            window.setTimeout(() => {
              if (videoRef.current) videoRef.current.currentTime = savedPos;
            }, 350);
          } else if (data.job.status === 'error') {
            setStatusMsg(data.job.error || 'Render failed.');
          }
        })
        .catch(() => {});
    }, 2500);
    return () => window.clearInterval(timer);
  }, [renderJob?.status]);

  // Listen for voice/text transport and note commands from THEIA (`studio_player_command`)
  useEffect(() => {
    const handler = (ev: Event) => {
      const detail = (ev as CustomEvent<StudioCommandDetail>).detail;
      if (!detail?.action) return;
      const vid = videoRef.current;
      const done = (payload: Record<string, unknown>) => {
        detail.respond?.({ ok: true, ...payload });
      };

      const act = detail.action;
      if (act === 'play') {
        void vid?.play().catch(() => {});
        done({ action: 'play', timestampSec: vid?.currentTime ?? currentTimeSec });
        return;
      }
      if (act === 'pause') {
        pauseVideo();
        const t = vid?.currentTime ?? currentTimeSec;
        done({ action: 'pause', timestampSec: t, formattedTime: formatTime(t), frame: Math.round(t * fps) });
        return;
      }
      if (act === 'stop') {
        pauseVideo();
        const t = seekTo(0, true);
        done({ action: 'stop', timestampSec: t, formattedTime: formatTime(t), frame: 0 });
        return;
      }
      if (act === 'toggle') {
        if (vid?.paused) void vid.play().catch(() => {});
        else pauseVideo();
        done({ action: 'toggle', playing: Boolean(vid && !vid.paused) });
        return;
      }
      if (act === 'rewind') {
        const delta = Math.abs(Number(detail.seconds) || 5);
        const t = seekTo((vid?.currentTime ?? currentTimeSec) - delta);
        done({ action: 'rewind', seconds: delta, timestampSec: t, formattedTime: formatTime(t), frame: Math.round(t * fps) });
        return;
      }
      if (act === 'fast_forward') {
        const delta = Math.abs(Number(detail.seconds) || 5);
        const t = seekTo((vid?.currentTime ?? currentTimeSec) + delta);
        done({ action: 'fast_forward', seconds: delta, timestampSec: t, formattedTime: formatTime(t), frame: Math.round(t * fps) });
        return;
      }
      if (act === 'seek') {
        const target = Number(detail.seconds) || 0;
        const t = seekTo(target);
        done({ action: 'seek', timestampSec: t, formattedTime: formatTime(t), frame: Math.round(t * fps) });
        return;
      }
      if (act === 'step_frames') {
        const df = Number(detail.frames) || 1;
        pauseVideo();
        const t = seekTo((vid?.currentTime ?? currentTimeSec) + df / fps, true);
        done({ action: 'step_frames', frames: df, timestampSec: t, formattedTime: formatTime(t), frame: Math.round(t * fps) });
        return;
      }
      if (act === 'set_speed') {
        const sp = Math.max(0.25, Math.min(4, Number(detail.speed) || 1));
        if (vid) vid.playbackRate = sp;
        setPlaybackRate(sp);
        done({ action: 'set_speed', speed: sp });
        return;
      }
      if (act === 'jump_scene') {
        const q = String(detail.scene || detail.sceneId || '').trim().toLowerCase();
        const scenes = manifest?.scenes ?? [];
        let found = scenes.find((s) => s.id.toLowerCase() === q || s.title.toLowerCase().includes(q));
        if (!found) {
          const numMatch = q.match(/(\d+)/);
          if (numMatch) {
            const idx = Number.parseInt(numMatch[1], 10) - 1;
            if (idx >= 0 && idx < scenes.length) found = scenes[idx];
          }
        }
        if (!found) {
          detail.respond?.({ ok: false, error: `Scene "${q}" not found.` });
          return;
        }
        const t = seekTo(found.startSec);
        done({
          action: 'jump_scene',
          sceneId: found.id,
          sceneTitle: found.title,
          timestampSec: t,
          formattedTime: formatTime(t),
          frame: Math.round(t * fps),
        });
        return;
      }
      if (act === 'add_note') {
        const noteText = String(detail.note || '').trim();
        if (!noteText) {
          detail.respond?.({ ok: false, error: 'Note text is empty.' });
          return;
        }
        void handleAddNote(noteText, 'voice').then((saved) => {
          detail.respond?.({ ok: Boolean(saved), savedNote: saved });
        });
        return;
      }
      if (act === 'auto_note') {
        void handleAnalyzeFrame(detail.note).then((res) => {
          detail.respond?.(res ? { ok: true, ...res } : { ok: false, error: 'Frame analysis failed.' });
        });
      }
    };

    window.addEventListener('jarvis:studio-cmd', handler);
    return () => window.removeEventListener('jarvis:studio-cmd', handler);
  }, [currentTimeSec, fps, handleAddNote, handleAnalyzeFrame, manifest?.scenes, pauseVideo, seekTo]);

  const videoSrc = selectedFile
    ? `/api/aletheia/studio/video?file=${encodeURIComponent(selectedFile)}&v=${videoVersion}`
    : '';

  const sceneNoteCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const n of openNotes) {
      map.set(n.sceneId, (map.get(n.sceneId) ?? 0) + 1);
    }
    return map;
  }, [openNotes]);

  return (
    <div
      className="flex h-full min-h-0 flex-col gap-2 text-[11.5px] text-[var(--jv-ink)]"
      onPointerDown={(e) => e.stopPropagation()}
    >
      {/* Top Bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <select
            value={selectedFile}
            onChange={(e) => {
              const next = e.target.value;
              setSelectedFile(next);
              void loadVideos(next);
            }}
            className="max-w-[210px] truncate rounded border border-white/15 bg-black/45 px-2 py-1 text-[11px] text-[var(--jv-ink)] outline-none"
          >
            {videos.map((v) => (
              <option key={v.file} value={v.file} className="bg-neutral-900">
                {v.file}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="jv-btn sm"
            onClick={() => void loadVideos(selectedFile)}
            title="Reload video and notes"
          >
            Sync
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <span className="font-mono text-[10px] text-white/50">
            {manifest?.compositionId ?? 'SozoProposalFilm'} · {fps}fps
          </span>
          <button
            type="button"
            className="jv-btn sm"
            disabled={renderJob?.status === 'rendering'}
            onClick={() => void startRender(false)}
            title="Run Preflight -> Hash-Gated Audio -> Still QA -> Atomic Render -> Verify -> Sync"
          >
            {renderJob?.status === 'rendering' ? 'Running…' : 'Verified Build'}
          </button>
          <button
            type="button"
            className="jv-btn sm"
            disabled={renderJob?.status === 'rendering'}
            onClick={() => void startRender(true)}
            title="Skip Still QA and run fast verified render"
          >
            Fast Render
          </button>
        </div>
      </div>

      {/* 6-Stage Pipeline Stepper */}
      {renderJob?.stages && (
        <div className="flex shrink-0 flex-wrap items-center gap-1 rounded border border-white/10 bg-black/35 px-2 py-1">
          {[
            ['preflight', 'Preflight'],
            ['audio', 'Audio'],
            ['still_qa', 'Still QA'],
            ['render', 'Render'],
            ['verify', 'Verify'],
            ['sync', 'Sync'],
          ].map(([key, label]) => {
            const st = renderJob.stages?.[key]?.status ?? 'pending';
            const color =
              st === 'done'
                ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                : st === 'running'
                  ? 'border-cyan-400/60 bg-cyan-500/20 text-cyan-200 animate-pulse'
                  : st === 'warn'
                    ? 'border-amber-400/50 bg-amber-500/15 text-amber-200'
                    : st === 'error'
                      ? 'border-red-500/60 bg-red-500/20 text-red-200'
                      : st === 'skipped'
                        ? 'border-white/10 bg-white/[0.03] text-white/45'
                        : 'border-white/10 bg-transparent text-white/35';
            return (
              <span
                key={key}
                title={renderJob.stages?.[key]?.detail || st}
                className={`rounded border px-1.5 py-0.5 font-mono text-[9px] uppercase ${color}`}
              >
                {label}: {st}
              </span>
            );
          })}
        </div>
      )}

      {/* Video Stage */}
      <div className="relative shrink-0 overflow-hidden rounded-md border border-white/15 bg-black">
        {videoSrc ? (
          <video
            ref={videoRef}
            src={videoSrc}
            preload="auto"
            playsInline
            crossOrigin="anonymous"
            className="max-h-[235px] w-full cursor-pointer object-contain"
            onClick={() => {
              const vid = videoRef.current;
              if (!vid) return;
              if (vid.paused) void vid.play().catch(() => {});
              else vid.pause();
            }}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onLoadedMetadata={(e) => {
              const d = e.currentTarget.duration;
              if (Number.isFinite(d) && d > 0) setDurationSec(d);
            }}
            onTimeUpdate={(e) => {
              setCurrentTimeSec(e.currentTarget.currentTime);
            }}
          />
        ) : (
          <div className="flex h-[180px] items-center justify-center text-white/40">
            No MP4 found in kurzgesagt-studio/out
          </div>
        )}

        {/* Frame & Scene HUD Overlay */}
        <div className="pointer-events-none absolute left-2 top-2 rounded bg-black/75 px-2 py-0.5 font-mono text-[10px] tracking-wider text-white/90">
          {playing ? 'PLAY' : 'PAUSED'} · {formatTime(currentTimeSec)} · F{currentFrame}/{totalFrames}
        </div>
        {activeScene && (
          <div className="pointer-events-none absolute right-2 top-2 rounded bg-black/75 px-2 py-0.5 font-mono text-[10px] text-cyan-300">
            {activeScene.componentName} ({activeScene.id})
          </div>
        )}
      </div>

      {/* Scrubber & Transport */}
      <div className="flex shrink-0 flex-col gap-1">
        <input
          type="range"
          min={0}
          max={effectiveDuration}
          step={1 / fps}
          value={Math.min(effectiveDuration, currentTimeSec)}
          onChange={(e) => seekTo(Number(e.target.value))}
          className="h-1.5 w-full cursor-pointer accent-cyan-400"
        />

        <div className="flex flex-wrap items-center justify-between gap-1">
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              className="jv-btn sm"
              onClick={() => {
                const vid = videoRef.current;
                if (!vid) return;
                if (vid.paused) void vid.play().catch(() => {});
                else vid.pause();
              }}
            >
              {playing ? 'Pause' : 'Play'}
            </button>
            <button type="button" className="jv-btn sm" onClick={() => seekTo(0, true)}>
              Stop
            </button>
            <button type="button" className="jv-btn sm" onClick={() => seekTo(currentTimeSec - 5)}>
              -5s
            </button>
            <button type="button" className="jv-btn sm" onClick={() => seekTo(currentTimeSec - 1 / fps, true)}>
              -1f
            </button>
            <button type="button" className="jv-btn sm" onClick={() => seekTo(currentTimeSec + 1 / fps, true)}>
              +1f
            </button>
            <button type="button" className="jv-btn sm" onClick={() => seekTo(currentTimeSec + 5)}>
              +5s
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <select
              value={playbackRate}
              onChange={(e) => {
                const r = Number(e.target.value) || 1;
                setPlaybackRate(r);
                if (videoRef.current) videoRef.current.playbackRate = r;
              }}
              className="rounded border border-white/15 bg-black/45 px-1.5 py-0.5 font-mono text-[10px] text-[var(--jv-ink)] outline-none"
            >
              {[0.5, 1, 1.25, 1.5, 2].map((r) => (
                <option key={r} value={r} className="bg-neutral-900">
                  {r}x
                </option>
              ))}
            </select>
            <span className="font-mono text-[10px] text-white/55">
              {formatTime(currentTimeSec)} / {formatTime(effectiveDuration)}
            </span>
          </div>
        </div>
      </div>

      {/* Scene Ribbon */}
      {manifest?.scenes && manifest.scenes.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center gap-1">
          {manifest.scenes.map((sc, idx) => {
            const active = activeScene?.id === sc.id;
            const count = sceneNoteCounts.get(sc.id) ?? 0;
            return (
              <button
                key={sc.id}
                type="button"
                onClick={() => seekTo(sc.startSec)}
                title={`${sc.title} (${formatTime(sc.startSec)})`}
                className="rounded border px-1.5 py-0.5 font-mono text-[10px] transition"
                style={{
                  borderColor: active ? 'rgba(34,211,238,0.7)' : 'rgba(255,255,255,0.12)',
                  background: active ? 'rgba(34,211,238,0.16)' : 'rgba(255,255,255,0.04)',
                  color: active ? '#67e8f9' : 'var(--jv-mist)',
                }}
              >
                S{idx + 1}
                {count > 0 ? ` (${count})` : ''}
              </button>
            );
          })}
          {activeBeat && (
            <span className="ml-1 min-w-0 flex-1 truncate text-[10.5px] text-white/60" title={activeBeat.text}>
              Beat: &ldquo;{activeBeat.text}&rdquo;
            </span>
          )}
        </div>
      )}

      {/* Note Composer (Text + Voice Note + AI Frame Vision) */}
      <div className="flex shrink-0 flex-col gap-1">
        <div className="flex items-center gap-1">
          <input
            ref={inputRef}
            type="text"
            value={noteInput}
            onFocus={() => pauseVideo()}
            onChange={(e) => setNoteInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && noteInput.trim()) {
                e.preventDefault();
                void handleAddNote();
              }
            }}
            placeholder="Pause & note a change (or type an optional hint for AI)..."
            className="min-w-0 flex-1 rounded border border-white/15 bg-black/45 px-2 py-1 text-[11px] text-[var(--jv-ink)] outline-none focus:border-cyan-400/60"
          />
          <button
            type="button"
            className="jv-btn sm"
            disabled={transcribing}
            onClick={() => void toggleVoiceNote()}
            style={recording ? { borderColor: 'rgba(239,68,68,0.8)', color: '#fca5a5' } : undefined}
          >
            {recording ? 'Stop Mic' : transcribing ? 'Hearing…' : 'Voice Note'}
          </button>
          <button
            type="button"
            className="jv-btn sm"
            disabled={savingNote || !noteInput.trim()}
            onClick={() => void handleAddNote()}
          >
            + Note
          </button>
          <button
            type="button"
            className="jv-btn sm"
            disabled={analyzing}
            onClick={() => void handleAnalyzeFrame()}
          >
            {analyzing ? 'Inspecting…' : 'AI Note Frame'}
          </button>
        </div>

        {(statusMsg || (renderJob?.status === 'rendering' && renderJob.logLines.length > 0)) && (
          <div className="truncate font-mono text-[10px] text-cyan-300/85">
            {renderJob?.status === 'rendering'
              ? renderJob.logLines[renderJob.logLines.length - 1]
              : statusMsg}
          </div>
        )}
      </div>

      {/* Director Notes List */}
      <div className="min-h-0 flex-1 overflow-y-auto rounded border border-white/10 bg-black/25 p-1.5">
        {notes.length === 0 ? (
          <div className="flex h-full items-center justify-center text-center text-[11px] text-white/40">
            Pause anywhere and add a text note, Voice Note, or click AI Note Frame.
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {notes.map((n) => (
              <div
                key={n.id}
                className="flex gap-2 rounded border border-white/10 bg-black/40 p-1.5"
                style={{ opacity: n.status === 'addressed' ? 0.55 : 1 }}
              >
                {n.thumbnailDataUrl && (
                  <img
                    src={n.thumbnailDataUrl}
                    alt={`Frame ${n.frame}`}
                    onClick={() => seekTo(n.timestampSec, true)}
                    className="h-11 w-20 shrink-0 cursor-pointer rounded border border-white/15 object-cover"
                  />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <button
                      type="button"
                      onClick={() => seekTo(n.timestampSec, true)}
                      className="font-mono text-[10px] text-cyan-300 hover:underline"
                    >
                      {n.formattedTime} · F{n.frame} · {n.componentName}
                    </button>
                    <div className="flex items-center gap-1">
                      <span className="rounded bg-white/10 px-1 py-0.5 font-mono text-[9px] uppercase text-white/70">
                        {n.author === 'theia-vision' ? 'THEIA' : n.author}
                      </span>
                      <button
                        type="button"
                        onClick={() => void toggleNoteStatus(n)}
                        className="rounded border border-white/15 px-1.5 py-0.5 font-mono text-[9px] text-white/75 hover:bg-white/10"
                      >
                        {n.status === 'open' ? 'Mark Done' : 'Reopen'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void deleteNote(n.id)}
                        className="px-1 text-[11px] text-white/45 hover:text-red-400"
                        title="Delete note"
                      >
                        ×
                      </button>
                    </div>
                  </div>
                  <p className="mt-0.5 text-[11px] leading-snug text-white/90">{n.note}</p>
                  {n.remotionFix && (
                    <p className="mt-0.5 font-mono text-[10px] leading-snug text-emerald-300/85">
                      Fix: {n.remotionFix}
                    </p>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Footer Handoff */}
      <div className="flex shrink-0 items-center justify-between gap-1.5">
        <span className="font-mono text-[10px] text-white/55">
          {openNotes.length} open · {notes.length - openNotes.length} done
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            className="jv-btn sm"
            disabled={openNotes.length === 0}
            onClick={handleCopySpec}
          >
            Copy Spec
          </button>
          <button
            type="button"
            className="jv-btn sm"
            disabled={openNotes.length === 0 || dispatching}
            onClick={() => void handleSendToCodingAgent()}
          >
            {dispatching ? 'Dispatching…' : 'Send Notes -> Coding Agent'}
          </button>
        </div>
      </div>
    </div>
  );
}
