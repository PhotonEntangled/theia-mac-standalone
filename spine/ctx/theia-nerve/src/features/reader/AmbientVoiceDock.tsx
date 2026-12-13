/**
 * AmbientVoiceDock — 48px Obsidian/Silver/Crimson Horizontal Frequency-Wave Bottom Dock
 *
 * - Strictly horizontal <canvas> frequency-wave visualizer (zero spinning shapes!)
 * - Wired directly to THEIA's shared WebAudio bus (mic AnalyserNode + Kokoro TTS AnalyserNode)
 * - Floating clickable next_inquiry chips above the dock
 * - Quick source picker button + compact text input + mic trigger + tap-to-barge-in
 */

import { useEffect, useRef, useState } from 'react';
import { BookOpen, CornerDownLeft, Mic, MicOff, Sparkles, Square } from 'lucide-react';
import { getActiveAnalyser, isTtsSpeaking, subscribeAudioBus } from '@/features/voice/audio-bus';
import type { InquiryChip } from './types';

export interface AmbientVoiceDockProps {
  sourceTitle: string | null;
  voiceState: 'idle' | 'listening' | 'recording' | 'transcribing';
  isSending: boolean;
  liveCaption?: string | null;
  inquiries: InquiryChip[];
  onToggleVoice: () => void;
  onInterruptTts?: () => void;
  onSendText: (text: string) => void;
  onSelectInquiry: (chip: InquiryChip) => void;
  onOpenSourcePicker: () => void;
}

export function AmbientVoiceDock({
  sourceTitle,
  voiceState,
  isSending,
  liveCaption,
  inquiries,
  onToggleVoice,
  onInterruptTts,
  onSendText,
  onSelectInquiry,
  onOpenSourcePicker,
}: AmbientVoiceDockProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const frameRef = useRef<number | null>(null);
  const [draft, setDraft] = useState('');
  const [speaking, setSpeaking] = useState(() => isTtsSpeaking());
  const [, setBusTick] = useState(0);

  useEffect(() => {
    return subscribeAudioBus(() => {
      setSpeaking(isTtsSpeaking());
      setBusTick((t) => t + 1);
    });
  }, []);

  // Horizontal frequency-wave canvas (obsidian #0b0c10, brushed silver #cbd5e1, crimson #dc2626)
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
        if (!prefersReducedMotion) frameRef.current = requestAnimationFrame(draw);
        return;
      }

      ctx.clearRect(0, 0, width, height);
      const midY = height / 2;

      // Subtle brushed-silver horizon line
      ctx.strokeStyle =
        speaking || voiceState === 'recording'
          ? 'rgba(220, 38, 38, 0.32)'
          : 'rgba(203, 213, 225, 0.18)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, midY);
      ctx.lineTo(width, midY);
      ctx.stroke();

      const analyser = getActiveAnalyser();
      const barW = 2.5;
      const gap = 2;
      const barCount = Math.max(16, Math.min(84, Math.floor(width / (barW + gap))));
      const totalSpan = barCount * barW + (barCount - 1) * gap;
      const startX = (width - totalSpan) / 2;

      if (analyser && (voiceState === 'recording' || voiceState === 'listening' || speaking)) {
        const bins = new Uint8Array(analyser.frequencyBinCount);
        analyser.getByteFrequencyData(bins);
        for (let i = 0; i < barCount; i++) {
          const t = i / (barCount - 1);
          const edgeFade = Math.sin(t * Math.PI);
          const mirrorIdx = Math.abs(t - 0.5) * 2;
          const binIdx = Math.min(bins.length - 1, Math.floor(mirrorIdx * bins.length * 0.65));
          const norm = Math.max(0.06, (bins[binIdx] / 255) * (0.35 + 0.65 * edgeFade));
          const barH = Math.max(2, norm * (height - 4));
          const x = startX + i * (barW + gap);
          ctx.fillStyle = speaking
            ? `rgba(220, 38, 38, ${0.45 + 0.55 * edgeFade})`
            : voiceState === 'recording'
              ? norm > 0.3
                ? '#dc2626'
                : `rgba(203, 213, 225, ${0.4 + 0.5 * edgeFade})`
              : `rgba(203, 213, 225, ${0.35 + 0.55 * edgeFade})`;
          ctx.fillRect(x, midY - barH / 2, barW, barH);
        }
        frameRef.current = requestAnimationFrame(draw);
        return;
      }

      if (isSending || voiceState === 'transcribing' || voiceState === 'recording' || speaking) {
        phase += isSending ? 0.09 : 0.065;
        for (let i = 0; i < barCount; i++) {
          const t = i / (barCount - 1);
          const env = Math.sin(t * Math.PI);
          const wave =
            Math.abs(Math.sin(phase + i * 0.38)) * 0.65 +
            Math.abs(Math.cos(phase * 0.7 - i * 0.21)) * 0.35;
          const barH = Math.max(2, wave * env * (height - 6));
          const x = startX + i * (barW + gap);
          ctx.fillStyle =
            speaking || voiceState === 'recording'
              ? `rgba(220, 38, 38, ${0.35 + 0.6 * env})`
              : `rgba(203, 213, 225, ${0.28 + 0.52 * env})`;
          ctx.fillRect(x, midY - barH / 2, barW, barH);
        }
        if (!prefersReducedMotion) frameRef.current = requestAnimationFrame(draw);
        return;
      }

      // Idle: hairline silver harmonic wave with crimson center accent
      phase += 0.022;
      for (let i = 0; i < barCount; i++) {
        const t = i / (barCount - 1);
        const env = Math.sin(t * Math.PI);
        const breath = 0.35 + 0.35 * Math.sin(phase + i * 0.3);
        const barH = Math.max(1.5, 1.5 + env * breath * (height * 0.32));
        const x = startX + i * (barW + gap);
        ctx.fillStyle =
          Math.abs(t - 0.5) < 0.08
            ? 'rgba(220, 38, 38, 0.75)'
            : `rgba(203, 213, 225, ${0.15 + 0.35 * env})`;
        ctx.fillRect(x, midY - barH / 2, barW, barH);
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
  }, [voiceState, speaking, isSending]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed || isSending) return;
    setDraft('');
    onSendText(trimmed);
  };

  const handleWaveClick = () => {
    if (speaking && onInterruptTts) {
      onInterruptTts();
      return;
    }
    onToggleVoice();
  };

  return (
    <div className="relative shrink-0 z-30">
      {/* Floating Next-Inquiry Chips (10px above the 48px dock) */}
      {inquiries.length > 0 && (
        <div
          data-testid="reader-inquiry-chips"
          className="pointer-events-none absolute inset-x-0 bottom-[56px] flex justify-center px-3"
        >
          <div className="pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1.5">
            {inquiries.slice(0, 4).map((chip) => (
              <button
                key={chip.id}
                type="button"
                onClick={() => onSelectInquiry(chip)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[#cbd5e1]/20 bg-[#12141a]/92 px-3 py-1 text-[0.74rem] text-[#cbd5e1] shadow-lg backdrop-blur-md transition-all hover:border-[#dc2626]/70 hover:bg-[#1a1013] hover:text-[#f8fafc]"
              >
                <Sparkles className="h-3 w-3 shrink-0 text-[#dc2626]" />
                <span className="max-w-[220px] truncate">{chip.label}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Optional subtle 1-line live caption ticker */}
      {liveCaption && (
        <div className="pointer-events-none absolute inset-x-0 bottom-[50px] flex justify-center px-4">
          {inquiries.length === 0 && (
            <div className="max-w-xl truncate rounded-md border border-[#cbd5e1]/12 bg-[#0b0c10]/90 px-2.5 py-0.5 text-[0.72rem] text-[#94a3b8] backdrop-blur-md">
              {liveCaption}
            </div>
          )}
        </div>
      )}

      {/* 48px Ambient Bottom Voice Dock */}
      <div
        data-testid="reader-ambient-dock"
        className={`flex h-12 w-full items-center gap-2 border-t px-2.5 sm:px-4 backdrop-blur-md transition-shadow ${
          speaking
            ? 'border-[#dc2626]/45 bg-[#0b0c10]/95 shadow-[inset_0_1px_14px_rgba(220,38,38,0.22)]'
            : 'border-[#cbd5e1]/12 bg-[#0b0c10]/90'
        }`}
      >
        {/* Left: Source Picker Pill */}
        <button
          type="button"
          onClick={onOpenSourcePicker}
          data-testid="reader-source-picker-btn"
          title="Open paper, web article, or Obsidian note"
          className="flex h-8 max-w-[140px] sm:max-w-[210px] shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-[#cbd5e1]/15 bg-[#12141a] px-2.5 text-[0.74rem] text-[#cbd5e1] transition-colors hover:border-[#dc2626]/55 hover:text-[#f8fafc]"
        >
          <BookOpen className="h-3.5 w-3.5 shrink-0 text-[#dc2626]" />
          <span className="truncate">{sourceTitle || 'Open Source'}</span>
        </button>

        {/* Center-left: Horizontal Frequency-Wave Canvas */}
        <button
          type="button"
          onClick={handleWaveClick}
          data-testid="reader-frequency-wave"
          title={
            speaking
              ? 'Tap to interrupt speech'
              : voiceState === 'recording'
                ? 'Stop recording & send'
                : 'Tap to speak with THEIA'
          }
          className="hidden sm:flex h-8 w-28 md:w-40 shrink-0 cursor-pointer items-center overflow-hidden rounded-lg border border-[#cbd5e1]/12 bg-[#101218] px-1.5 transition-colors hover:border-[#dc2626]/45"
        >
          <canvas ref={canvasRef} className="block h-5 w-full" aria-hidden="true" />
        </button>

        {/* Center: Compact Text Input */}
        <form onSubmit={handleSubmit} className="flex min-w-0 flex-1 items-center gap-1.5">
          <input
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={
              voiceState === 'recording'
                ? 'Listening…'
                : isSending
                  ? 'THEIA is thinking…'
                  : 'Ask about this passage…'
            }
            disabled={isSending}
            className="h-8 min-w-0 flex-1 rounded-lg border border-[#cbd5e1]/15 bg-[#12141a] px-2.5 text-[0.78rem] text-[#f1f5f9] placeholder:text-[#64748b] focus:border-[#dc2626]/60 focus:outline-none disabled:opacity-60"
          />
          {draft.trim().length > 0 && (
            <button
              type="submit"
              disabled={isSending}
              aria-label="Send prompt"
              className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-[#dc2626] text-white transition-colors hover:bg-[#b91c1c] disabled:opacity-50"
            >
              <CornerDownLeft className="h-3.5 w-3.5" />
            </button>
          )}
        </form>

        {/* Right: Mic / Interrupt Button */}
        {speaking && onInterruptTts ? (
          <button
            type="button"
            onClick={onInterruptTts}
            aria-label="Stop speaking"
            title="Interrupt TTS"
            className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-[#dc2626] bg-[#dc2626]/20 text-[#fca5a5] transition-colors hover:bg-[#dc2626]/35"
          >
            <Square className="h-3.5 w-3.5 fill-current" />
          </button>
        ) : (
          <button
            type="button"
            onClick={onToggleVoice}
            disabled={voiceState === 'transcribing'}
            aria-label={voiceState === 'recording' ? 'Stop recording' : 'Start voice input'}
            title={voiceState === 'recording' ? 'Stop recording' : 'Speak to THEIA'}
            className={`flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border transition-all ${
              voiceState === 'recording'
                ? 'border-[#dc2626] bg-[#dc2626] text-white shadow-[0_0_14px_rgba(220,38,38,0.45)]'
                : 'border-[#cbd5e1]/15 bg-[#12141a] text-[#cbd5e1] hover:border-[#dc2626]/55 hover:text-[#f8fafc]'
            }`}
          >
            {voiceState === 'recording' ? (
              <MicOff className="h-4 w-4" />
            ) : (
              <Mic className="h-4 w-4" />
            )}
          </button>
        )}
      </div>
    </div>
  );
}
