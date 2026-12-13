import { FrequencyWaveBar } from '@/features/voice/FrequencyWaveBar';
import { THEIA_ACRONYM, THEIA_WORDMARK } from '@/lib/theia-brand';

interface TheiaVoiceCoreHeaderProps {
  voiceState: 'idle' | 'listening' | 'recording' | 'transcribing';
  liveVoiceActive: boolean;
  isSpeaking: boolean;
  isGenerating: boolean;
  onToggleVoice: () => void;
  compact?: boolean;
  wide?: boolean;
}

export function TheiaVoiceCoreHeader({
  voiceState,
  liveVoiceActive,
  isSpeaking,
  isGenerating,
  onToggleVoice,
  compact = false,
  wide = false,
}: TheiaVoiceCoreHeaderProps) {
  if (compact) return null;

  const effectiveWaveState: 'idle' | 'listening' | 'recording' | 'transcribing' =
    voiceState !== 'idle'
      ? voiceState
      : liveVoiceActive && !isSpeaking && !isGenerating
        ? 'listening'
        : 'idle';

  const coreStatusText =
    voiceState === 'recording'
      ? 'CAPTURE'
      : voiceState === 'transcribing'
        ? 'TRANSCRIBE'
        : isSpeaking
          ? 'SPEAKING'
          : isGenerating
            ? 'SYNTHESIS'
            : liveVoiceActive
              ? 'LIVE'
              : 'STANDBY';

  const coreHot =
    voiceState === 'recording' ||
    voiceState === 'transcribing' ||
    liveVoiceActive;

  return (
    <section
      data-testid="theia-voice-core-header"
      aria-label="THEIA Voice Core"
      className="relative shrink-0 overflow-hidden border-b border-[#cbd5e1]/15 bg-[#0b0c10] px-3 py-2.5 sm:px-5"
    >
      {/* Subtle holographic top hairline highlight */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-[#cbd5e1]/35 to-transparent"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute left-1/2 top-0 h-16 w-64 -translate-x-1/2 rounded-full bg-[#dc2626]/10 blur-2xl"
      />

      <div
        className={`relative mx-auto flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between ${
          wide ? 'w-full' : 'max-w-3xl'
        }`}
      >
        {/* Left: Holographic THEIA Wordmark + Configurable Acronym Subtitle */}
        <div className="flex min-w-0 items-center justify-between gap-2 sm:justify-start">
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              aria-hidden="true"
              className={`relative flex h-6 w-1 shrink-0 rounded-full ${
                coreHot
                  ? 'bg-[#dc2626] shadow-[0_0_12px_rgba(220,38,38,0.8)]'
                  : 'bg-[#dc2626]/80 shadow-[0_0_8px_rgba(220,38,38,0.45)]'
              }`}
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="font-display text-[0.98rem] font-semibold tracking-[0.22em] text-[#f8fafc] drop-shadow-[0_0_10px_rgba(203,213,225,0.2)] sm:text-[1.06rem]">
                  {THEIA_WORDMARK}
                </h1>
                <span
                  data-testid="voice-core-status"
                  className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[0.6rem] font-semibold tracking-[0.12em] ${
                    coreHot
                      ? 'border-[#dc2626]/60 bg-[#dc2626]/15 text-[#fca5a5]'
                      : isSpeaking
                        ? 'border-[#cbd5e1]/35 bg-[#cbd5e1]/10 text-[#f1f5f9]'
                        : 'border-[#cbd5e1]/15 bg-[#11131a] text-[#cbd5e1]/75'
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      coreHot
                        ? 'bg-[#ef4444] animate-pulse'
                        : isSpeaking
                          ? 'bg-[#cbd5e1] animate-pulse'
                          : 'bg-[#dc2626]/70'
                    }`}
                  />
                  {coreStatusText}
                </span>
              </div>
              <p
                data-testid="theia-acronym-subtitle"
                className="truncate font-mono text-[0.62rem] tracking-[0.06em] text-[#cbd5e1]/65 sm:text-[0.66rem]"
                title={THEIA_ACRONYM}
              >
                {THEIA_ACRONYM}
              </p>
            </div>
          </div>
        </div>

        {/* Right / Mobile Full-Width: Reactive Horizontal Frequency-Wave Visualizer */}
        <div className="flex w-full items-center sm:w-[240px] md:w-[280px] sm:shrink-0">
          <FrequencyWaveBar
            voiceState={effectiveWaveState}
            onToggleVoice={onToggleVoice}
            className="!h-9 !max-w-none w-full"
          />
        </div>
      </div>
    </section>
  );
}
