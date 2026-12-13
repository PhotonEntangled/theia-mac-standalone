/**
 * Horizontal <canvas> WebAudio frequency-wave visualizer in obsidian (#0b0c10),
 * brushed silver (#cbd5e1), and crimson red (#dc2626).
 * Driven by real AnalyserNode FFT data during debby-voice mic capture, live listening,
 * and Kokoro TTS playback; renders a smooth animated idle waveform when idle.
 */

import { useEffect, useRef, useState } from 'react';
import { getActiveAnalyser, isTtsSpeaking, subscribeAudioBus } from './audio-bus';

export interface FrequencyWaveBarProps {
  voiceState: 'idle' | 'listening' | 'recording' | 'transcribing';
  onToggleVoice?: () => void;
  className?: string;
  labelOverride?: string;
  titleOverride?: string;
}

export function FrequencyWaveBar({
  voiceState,
  onToggleVoice,
  className = '',
  labelOverride,
  titleOverride,
}: FrequencyWaveBarProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const frameRef = useRef<number | null>(null);
  const [speaking, setSpeaking] = useState(() => isTtsSpeaking());
  const [, setBusTick] = useState(0);

  useEffect(() => {
    return subscribeAudioBus(() => {
      setSpeaking(isTtsSpeaking());
      setBusTick((t) => t + 1);
    });
  }, []);

  const isActive =
    voiceState === 'listening' ||
    voiceState === 'recording' ||
    voiceState === 'transcribing' ||
    speaking;

  const modeLabel =
    labelOverride ??
    (voiceState === 'recording'
      ? 'REC'
      : voiceState === 'transcribing'
        ? 'STT'
        : speaking
          ? 'TTS'
          : voiceState === 'listening'
            ? 'LIVE'
            : 'CORE');

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let width = 0;
    let height = 0;
    let phase = 0;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = rect.width;
      height = rect.height;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    ro?.observe(canvas);

    const draw = () => {
      frameRef.current = null;
      if (width < 2 || height < 2) {
        if (!prefersReducedMotion) {
          frameRef.current = requestAnimationFrame(draw);
        }
        return;
      }

      ctx.clearRect(0, 0, width, height);
      const midY = height / 2;

      // Holographic brushed-silver center horizon hairline
      ctx.strokeStyle = isActive ? 'rgba(203, 213, 225, 0.24)' : 'rgba(203, 213, 225, 0.16)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, midY);
      ctx.lineTo(width, midY);
      ctx.stroke();

      const analyser = getActiveAnalyser();
      const barCount = Math.max(18, Math.min(52, Math.floor(width / 5.5)));
      const gap = 2;
      const barW = Math.max(2, (width - gap * (barCount - 1)) / barCount);

      if (analyser && (voiceState === 'recording' || voiceState === 'listening' || speaking)) {
        const bins = new Uint8Array(analyser.frequencyBinCount);
        analyser.getByteFrequencyData(bins);
        for (let i = 0; i < barCount; i++) {
          const mirrorIdx = Math.abs(i - (barCount - 1) / 2) / ((barCount - 1) / 2);
          const binIndex = Math.min(bins.length - 1, Math.floor(mirrorIdx * (bins.length * 0.65)));
          const norm = Math.max(0.08, bins[binIndex] / 255);
          const barH = Math.max(2, norm * (height - 4));
          const x = i * (barW + gap);
          const isHot =
            voiceState === 'recording'
              ? norm > 0.28
              : voiceState === 'listening'
                ? norm > 0.36
                : norm > 0.5;
          ctx.fillStyle = isHot
            ? (voiceState === 'recording' ? '#ef4444' : '#dc2626')
            : 'rgba(203, 213, 225, 0.82)';
          ctx.fillRect(x, midY - barH / 2, barW, barH);
        }
        frameRef.current = requestAnimationFrame(draw);
        return;
      }

      if (voiceState === 'transcribing' || voiceState === 'recording' || voiceState === 'listening' || speaking) {
        phase += voiceState === 'transcribing' ? 0.12 : voiceState === 'listening' ? 0.055 : 0.085;
        const ampScale = voiceState === 'listening' ? 0.52 : 1;
        for (let i = 0; i < barCount; i++) {
          const t = i / (barCount - 1);
          const env = Math.sin(t * Math.PI);
          const wave =
            Math.abs(Math.sin(phase + i * 0.42)) * 0.68 +
            Math.abs(Math.cos(phase * 0.72 - i * 0.23)) * 0.32;
          const barH = Math.max(2, wave * env * ampScale * (height - 5));
          const x = i * (barW + gap);
          const nearCenter = Math.abs(t - 0.5) < 0.16;
          ctx.fillStyle =
            voiceState === 'recording'
              ? (env > 0.52 ? '#ef4444' : '#dc2626')
              : nearCenter
                ? 'rgba(220, 38, 38, 0.88)'
                : 'rgba(203, 213, 225, 0.74)';
          ctx.fillRect(x, midY - barH / 2, barW, barH);
        }
        if (!prefersReducedMotion) {
          frameRef.current = requestAnimationFrame(draw);
        }
        return;
      }

      // Smooth idle holographic waveform (breathing silver harmonic + crimson core reticle)
      phase += 0.028;
      for (let i = 0; i < barCount; i++) {
        const t = i / (barCount - 1);
        const env = Math.sin(t * Math.PI);
        const breath =
          0.42 +
          0.36 * Math.sin(phase + i * 0.34) +
          0.22 * Math.cos(phase * 0.65 - i * 0.19);
        const h = Math.max(2, 2 + env * Math.max(0.15, breath) * (height * 0.42));
        const x = i * (barW + gap);
        const centerDist = Math.abs(t - 0.5);
        ctx.fillStyle =
          centerDist < 0.09
            ? 'rgba(220, 38, 38, 0.85)'
            : centerDist < 0.2
              ? 'rgba(203, 213, 225, 0.62)'
              : 'rgba(203, 213, 225, 0.36)';
        ctx.fillRect(x, midY - h / 2, barW, h);
      }

      if (!prefersReducedMotion) {
        frameRef.current = requestAnimationFrame(draw);
      }
    };

    draw();

    return () => {
      ro?.disconnect();
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
      }
    };
  }, [voiceState, speaking, isActive]);

  const defaultTitle =
    voiceState === 'recording'
      ? 'Stop recording & transcribe (Parakeet-TDT CUDA)'
      : speaking
        ? 'Tap to interrupt speaking'
        : 'Start voice capture (Parakeet-TDT CUDA)';

  return (
    <button
      type="button"
      onClick={onToggleVoice}
      data-testid="frequency-wave-bar"
      title={titleOverride ?? defaultTitle}
      aria-label={titleOverride ?? (voiceState === 'recording' ? 'Stop voice recording' : 'Start voice recording')}
      className={`group flex h-8 min-w-0 flex-1 max-w-[260px] overflow-hidden cursor-pointer items-center gap-2 rounded-lg border px-2.5 transition-all duration-150 ${
        voiceState === 'recording'
          ? 'border-[#dc2626] bg-[#160b0f] shadow-[0_0_16px_rgba(220,38,38,0.28)]'
          : voiceState === 'listening'
            ? 'border-[#dc2626]/60 bg-[#120b0e] shadow-[0_0_12px_rgba(220,38,38,0.18)]'
            : speaking
              ? 'border-[#cbd5e1]/35 bg-[#101218] shadow-[0_0_12px_rgba(203,213,225,0.12)]'
              : 'border-[#cbd5e1]/15 bg-[#0b0c10] hover:border-[#cbd5e1]/30'
      } ${className}`}
    >
      <span
        className={`shrink-0 font-mono text-[0.64rem] font-semibold tracking-[0.12em] ${
          voiceState === 'recording' || voiceState === 'listening'
            ? 'text-[#ef4444]'
            : speaking
              ? 'text-[#f1f5f9]'
              : 'text-[#cbd5e1]/75 group-hover:text-[#f8fafc]'
        }`}
      >
        {modeLabel}
      </span>
      <canvas
        ref={canvasRef}
        className="block h-5 w-0 min-w-0 flex-1"
        aria-hidden="true"
      />
    </button>
  );
}
