import { useState } from 'react';
import { Keyboard, Mic, MicOff, PhoneOff, Send, Square, X } from 'lucide-react';
import { FrequencyWaveBar } from '@/features/voice/FrequencyWaveBar';
import { useLiveCall } from './useLiveCall';
import type { LiveVoiceStatus } from './types';

interface LiveVoiceBarProps {
  active: boolean;
  isGenerating: boolean;
  isSpeaking: boolean;
  error?: string | null;
  deepEscalation?: boolean;
  compactDock?: boolean;
  onUtterance: (transcript: string) => void;
  onSendText?: (text: string) => void;
  onInterrupt: () => void;
  onExit: () => void;
}

const button = 'flex h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-[#cbd5e1]/20 bg-[#12141a] px-2 text-[#cbd5e1] hover:border-[#dc2626]/55 hover:text-white';

export function LiveVoiceBar({ compactDock, error, deepEscalation, onSendText, onExit, ...options }: LiveVoiceBarProps) {
  const { active, isGenerating, isSpeaking, onUtterance } = options;
  const { paused, capturing, transcribing, micReady, micError, liveTranscript,
    handleWaveTap, interrupt, toggleMute } = useLiveCall(options);
  const [quickDraft, setQuickDraft] = useState('');
  const [showQuickInput, setShowQuickInput] = useState(false);
  if (!active) return null;

  const status: LiveVoiceStatus = isSpeaking ? 'Speaking'
    : isGenerating || transcribing ? 'Thinking'
      : paused ? 'Paused' : 'Listening';
  const statusLabel = status === 'Listening' && !micReady ? (micError ? 'Mic unavailable' : 'Connecting…') : status;
  const preview = micError || error || (isSpeaking ? 'Speak up or tap the wave to interrupt'
    : transcribing ? 'Transcribing speech…'
      : isGenerating ? liveTranscript || 'Waiting for Aletheia…'
        : paused ? 'Microphone muted'
          : capturing ? 'Auto-sends when you pause'
            : liveTranscript || 'Speak anytime');

  return (
    <div
      data-testid="live-voice-bar"
      className={`shrink-0 border-t border-[#cbd5e1]/20 bg-[#0b0c10]/95 backdrop-blur-md ${
        compactDock ? 'px-2 pt-1 pb-[max(0.25rem,env(safe-area-inset-bottom,0px))]'
          : 'px-3 pt-2 pb-[max(0.625rem,env(safe-area-inset-bottom,0px))]'
      }`}
    >
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-1">
        <div className="flex min-w-0 items-center gap-2 text-xs">
          <span data-testid="live-voice-status" role="status" className="shrink-0 font-semibold text-[#f1f5f9]">{statusLabel}</span>
          {deepEscalation && (
            <span role="status" className="shrink-0 rounded border border-[#38bdf8]/35 px-1.5 py-0.5 text-[#7dd3fc]">
              JEV → MiMo V2.6 Pro
            </span>
          )}
          <span data-testid="live-voice-transcript" className={`truncate ${micError || error ? 'text-[#fca5a5]' : 'text-[#94a3b8]'}`}>{preview}</span>
        </div>
        <div className="flex min-w-0 items-center gap-1.5">
          {showQuickInput ? (
            <form className="flex min-w-0 flex-1 items-center gap-1.5" onSubmit={(event) => {
              event.preventDefault();
              const text = quickDraft.trim();
              if (!text || isGenerating || transcribing) return;
              setQuickDraft('');
              setShowQuickInput(false);
              (onSendText ?? onUtterance)(text);
            }}>
              <input
                type="text"
                autoFocus
                value={quickDraft}
                onChange={(event) => setQuickDraft(event.target.value)}
                placeholder="Type while the call stays on…"
                data-testid="live-voice-quick-input"
                className="h-11 min-w-0 flex-1 rounded-lg border border-[#cbd5e1]/20 bg-[#12141a] px-3 text-[16px] text-white"
              />
              <button type="submit" className={button} aria-label="Send message" disabled={!quickDraft.trim() || isGenerating || transcribing}>
                <Send className="h-4 w-4" />
              </button>
              <button type="button" className={button} aria-label="Close text input" onClick={() => setShowQuickInput(false)}>
                <X className="h-4 w-4" />
              </button>
            </form>
          ) : (
            <>
              <FrequencyWaveBar
                voiceState={transcribing ? 'transcribing'
                  : capturing ? 'recording'
                    : paused || !micReady || isGenerating || isSpeaking ? 'idle' : 'listening'}
                onToggleVoice={handleWaveTap}
                labelOverride={isSpeaking ? 'TTS' : transcribing ? 'STT' : paused ? 'MUTED' : capturing ? 'REC' : 'LIVE'}
                titleOverride={isSpeaking ? 'Interrupt and listen'
                  : isGenerating || transcribing ? 'Waiting for Aletheia'
                  : paused ? 'Unmute microphone'
                    : capturing ? 'Send utterance now'
                      : !micReady ? 'Retry microphone' : 'Hands-free call is listening'}
                className="!h-11 !max-w-none flex-1 !rounded-lg !px-2.5"
              />
              <button type="button" className={button} data-testid="live-voice-quick-input-toggle"
                title="Type a message during the call" aria-label="Type a message during the call" onClick={() => setShowQuickInput(true)}>
                <Keyboard className="h-4 w-4" />
              </button>
              {isSpeaking && (
                <button type="button" className={button} data-testid="live-voice-interrupt"
                  title="Interrupt and listen" aria-label="Interrupt and listen" onClick={interrupt}>
                  <Square className="h-3.5 w-3.5 fill-current" />
                </button>
              )}
              <button type="button" className={button} data-testid="live-voice-mute"
                title={paused ? 'Unmute microphone' : 'Mute microphone'}
                aria-label={paused ? 'Unmute microphone' : 'Mute microphone'} onClick={toggleMute}>
                {paused ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
              </button>
            </>
          )}
          <button type="button" className={`${button} border-[#dc2626]/45 text-[#fca5a5]`}
            data-testid="live-voice-exit" title="End call" aria-label="End call" onClick={onExit}>
            <PhoneOff className="h-4 w-4" />
            <span className="hidden sm:inline">End Call</span>
          </button>
        </div>
      </div>
    </div>
  );
}
