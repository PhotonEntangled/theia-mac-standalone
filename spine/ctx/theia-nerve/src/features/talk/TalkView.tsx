import { TheiaOrbCallButton } from '@/components/TheiaOrbCallButton';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Mic,
  MicOff,
  Send,
  Square,
  Volume2,
  VolumeX,
  RotateCcw,
  Sparkles,
  Zap,
  Loader2,
  BookmarkPlus,
  Check,
  Pencil,
  X,
  BookOpen,
  Minimize2,
  Paperclip,
  FileText,
  PanelLeft,
  PanelRightOpen,
  PanelRightClose,
  FolderOpen,
  ChevronDown,
} from 'lucide-react';
import { useGateway } from '@/contexts/GatewayContext';
import { useVoiceInput } from '@/features/voice/useVoiceInput';
import { FrequencyWaveBar } from '@/features/voice/FrequencyWaveBar';
import { ReaderView } from '@/features/reader/ReaderView';
import { SourcePickerModal } from '@/features/reader/SourcePickerModal';
import { WidgetCardItem, WidgetCardOverlay } from '@/features/reader/WidgetCardOverlay';
import type {
  ActiveReaderSource,
  HighlightPassageDirective,
  InquiryChip,
  OpenSourceDirective,
  ReaderArticleData,
  ReaderDirective,
  ReaderStoredFile,
  ReaderVaultNoteData,
  ShowWidgetCardDirective,
  SourceLocator,
  ZoomToRegionDirective,
} from '@/features/reader/types';
import { attachTtsAudioElement, unlockAudioContext, playCallAudio } from '@/features/voice/audio-bus';
import { LiveVoiceBar } from './LiveVoiceBar';
import { isLikelyHalfUtterance, joinCarriedUtterance, splitSpeechChunks } from './live-voice-utils';
import { ResearchStage } from './ResearchStage';
import { TheiaVoiceCoreHeader } from './TheiaVoiceCoreHeader';
import { InlineChecklistCard, type PlanStepItem } from './InlineChecklistCard';
import { ExecutionTracePanel } from './ExecutionTracePanel';
import { MobileTalkHud } from './MobileTalkHud';
import { ThreadSidebar } from './ThreadSidebar';
import type {
  ExecutionToolTrace,
  ExecutionTraceData,
  HarnessStatusEvent,
  TalkThread,
  TheiaUiAction,
  VaultNoteDocument,
  VaultNoteSummary,
  VisualStagePayload,
} from './types';

const MAIN_SESSION_KEY = 'agent:main:main';
const ACTIVE_SESSION_STORAGE_KEY = 'theia.talk.activeSessionKey';
const SIDEBAR_OPEN_STORAGE_KEY = 'theia.talk.sidebarOpen';

interface ThreadRunState {
  isGenerating: boolean;
  streamText: string;
  streamTierBadge: string | null;
  streamTools: string[];
  streamHarnessEvents: HarnessStatusEvent[];
  liveTrace: ExecutionTraceData | null;
  deepEscalation?: boolean;
}

const EMPTY_THREAD_RUN: ThreadRunState = {
  isGenerating: false,
  streamText: '',
  streamTierBadge: null,
  streamTools: [],
  streamHarnessEvents: [],
  liveTrace: null,
};

export type TalkChatMode = 'auto' | 'talk' | 'deep';
export type ResolvedTier = 'talk' | 'value' | 'deep';
export type CompactionStage = 'normal' | 'notice' | 'warning' | 'forced';

interface ContextGaugeInfo {
  usedTokens: number;
  maxTokens: number;
  pct: number;
  stage: CompactionStage;
  cycle: number;
  lastCompactedAt: number | null;
}

interface TalkAttachmentItem {
  name: string;
  mimeType: string;
  sizeBytes: number;
  savedPath: string;
  textPreview?: string;
  imageDataUrl?: string;
}

interface TalkMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: number;
  model?: string;
  runId?: string;
  chatMode?: TalkChatMode;
  resolvedTier?: ResolvedTier;
  escalated?: boolean;
  escalationReason?: string;
  tierBadge?: string;
  jevConfidence?: number;
  jevBand?: string;
  toolsCalled?: string[];
  pass2Triggered?: boolean;
  cost?: number;
  latencyMs?: number;
  uiActions?: TheiaUiAction[];
  harnessEvents?: HarnessStatusEvent[];
  executionTrace?: ExecutionTraceData;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    reasoningTokens?: number;
    totalTokens?: number;
  };
}

interface RouterTierInfo {
  talkModel: string;
  valueModel: string;
  fastAltModel: string;
  deepModel: string;
  workerModel: string;
  activeMode: TalkChatMode;
  activeModel: string;
  jevEnabled?: boolean;
  jevModel?: string;
}

interface TalkViewProps {
  compact?: boolean;
  initialReaderOpen?: boolean;
  onSurfaceReader?: () => void;
  onUsageUpdate?: () => void;
  mobileNavigation?: ReactNode;
}

function compactModelBadge(model?: string, tier?: ResolvedTier): string {
  const lower = model?.toLowerCase();
  if (lower?.includes('mimo')) return 'MiMo';
  if (lower?.includes('deepseek')) return 'DeepSeek';
  if (lower?.includes('glm')) return 'GLM';
  if (model) return shortModelName(model);
  return tier === 'deep' ? 'MiMo' : tier === 'value' ? 'GLM' : tier === 'talk' ? 'DeepSeek' : 'Model unknown';
}

async function readTalkStream(response: Response, onProgress: (type: 'bridge' | 'delta', text: string) => void) {
  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
  if (!reader) throw new Error('Empty call response');
  let pending = '';
  let finalData: Record<string, unknown> | undefined;
  const consume = (raw: string): boolean => {
    const trimmed = raw.trim();
    if (!trimmed) return false;
    const event = JSON.parse(trimmed) as { type?: string; text?: string; data?: Record<string, unknown> };
    if (event.type === 'final' && event.data) {
      finalData = event.data;
      return true;
    }
    if ((event.type === 'bridge' || event.type === 'delta') && typeof event.text === 'string') {
      onProgress(event.type, event.text);
    }
    return false;
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        if (pending.trim()) {
          try {
            if (consume(pending)) return finalData;
          } catch {
            // A truncated trailing frame is not a final.
          }
        }
        if (finalData) return finalData;
        throw new Error('The call response stream closed before the reply finished.');
      }
      pending += value;
      let newline = pending.indexOf('\n');
      while (newline >= 0) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        try {
          if (consume(line)) return finalData;
        } catch {
          // Skip a corrupt frame. A final already seen is returned from the catch below.
        }
        newline = pending.indexOf('\n');
      }
    }
  } catch (err) {
    if (finalData) return finalData;
    throw err;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function shortModelName(modelId?: string): string {
  if (!modelId) return '';
  const lower = modelId.toLowerCase();
  if (lower.includes('qwen4-35b-a3b')) return 'Qwen 4 35B';
  if (lower.includes('qwen4-max')) return 'Qwen 4 Max';
  if (lower.includes('glm-5.3-prime')) return 'GLM 5.3 Prime';
  if (lower.includes('deepseek-v4.1-flash')) return 'DeepSeek V4.1 Flash';
  if (lower.includes('glm-5.3-flash')) return 'GLM 5.3 Flash';
  if (lower.includes('mimo-v2.6-pro')) return 'MiMo V2.6 Pro';
  if (lower.includes('minimax-m3.1-flash')) return 'MiniMax M3.1 Flash';
  const parts = modelId.split('/');
  return parts[parts.length - 1] || modelId;
}

function formatCost(cost?: number): string {
  if (typeof cost !== 'number' || !Number.isFinite(cost)) return '';
  if (cost === 0) return '$0.00';
  if (cost < 0.001) return `$${cost.toFixed(5)}`;
  return `$${cost.toFixed(4)}`;
}

function formatLatency(ms?: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '';
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
}

const MISSING_REPLY = 'I didn’t receive a reply. Please try again.';

function visibleFinalReply(text: unknown): string {
  const visible = typeof text === 'string' ? stripTheiaActions(text).trim() : '';
  return visible && visible !== 'Completed with no text output.' ? visible : MISSING_REPLY;
}

function stripTheiaActions(text: string, isStreaming = false): string {
  let out = text
    .replace(/<(?:think|thinking|thought|reasoning)>[\s\S]*?<\/(?:think|thinking|thought|reasoning)>/gi, '')
    .replace(/<(?:think|thinking|thought|reasoning)>[\s\S]*$/gi, '')
    .replace(/```\s*theia[-_]action\b[\s\S]*?```/gi, '')
    .replace(/```\s*theia[-_]action\b[\s\S]*$/gi, '')
    .replace(/<theia_dispatch>[\s\S]*?<\/theia_dispatch>/gi, '')
    .replace(/<theia_dispatch>[\s\S]*$/gi, '')
    .replace(/<(?:tool_call|\|tool_call_begin\|)>[\s\S]*?<\/(?:tool_call|\|tool_call_end\|)>/gi, '')
    .replace(/<function\s*=\s*["']?[a-zA-Z0-9_.-]+["']?\s*>[\s\S]*?<\/function>/gi, '');
  if (isStreaming) {
    out = out
      .replace(/`{1,3}[ \t]*(?:t(?:h(?:e(?:i(?:a(?:[-_](?:a(?:c(?:t(?:i(?:o(?:n)?)?)?)?)?)?)?)?)?)?)?)?$/i, '')
      .replace(/<(?:t(?:h(?:e(?:i(?:a(?:_(?:d(?:i(?:s(?:p(?:a(?:t(?:c(?:h(?:>)?)?)?)?)?)?)?)?)?)?)?)?)?)?)?$/i, '')
      .replace(/<(?:tool_call|\|tool_call_begin\|)[\s\S]*$/i, '')
      .replace(/<function\s*=\s*["']?[a-zA-Z0-9_.-]*[\s\S]*$/i, '');
  }
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

function stripMarkdownForTts(text: string, maxLength = 1_200): string {
  return stripTheiaActions(text)
    .replace(/```[\s\S]*?```/g, ' code block omitted ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_~#>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

export function TalkView({ compact = false, initialReaderOpen = false, onSurfaceReader, onUsageUpdate, mobileNavigation }: TalkViewProps) {
  const { rpc, subscribe, connectionState } = useGateway();
  const [messages, setMessages] = useState<TalkMessage[]>([]);
  const [input, setInput] = useState('');
  const [mode, setMode] = useState<TalkChatMode>('auto');
  const [talkVariant, setTalkVariant] = useState<'primary' | 'fastAlt'>('primary');
  const [routerInfo, setRouterInfo] = useState<RouterTierInfo>({
    talkModel: 'qwen/qwen4-35b-a3b',
    valueModel: 'z-ai/glm-5.3-flash',
    fastAltModel: 'z-ai/glm-5.3-flash',
    deepModel: 'z-ai/glm-5.3-prime',
    workerModel: 'xiaomi/mimo-v2.6-pro',
    activeMode: 'auto',
    activeModel: 'qwen/qwen4-35b-a3b',
  });
  // Multi-thread state (persisted active sessionKey + collapsible sidebar / mobile drawer)
  const [inlineReaderCards, setInlineReaderCards] = useState<ShowWidgetCardDirective[]>([]);
  const [activeSessionKey, setActiveSessionKey] = useState<string>(() => {
    if (typeof window === 'undefined') return MAIN_SESSION_KEY;
    return window.localStorage.getItem(ACTIVE_SESSION_STORAGE_KEY)?.trim() || MAIN_SESSION_KEY;
  });
  const activeSessionKeyRef = useRef<string>(activeSessionKey);
  activeSessionKeyRef.current = activeSessionKey;
  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(ACTIVE_SESSION_STORAGE_KEY, activeSessionKey);
  }, [activeSessionKey]);

  const [threads, setThreads] = useState<TalkThread[]>([]);
  const [threadsLoading, setThreadsLoading] = useState(false);
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    const saved = window.localStorage.getItem(SIDEBAR_OPEN_STORAGE_KEY);
    return saved === null ? true : saved === 'true';
  });
  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(SIDEBAR_OPEN_STORAGE_KEY, String(desktopSidebarOpen));
  }, [desktopSidebarOpen]);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  // Per-thread isolated in-flight generation state
  const [threadRuns, setThreadRuns] = useState<Record<string, ThreadRunState>>({});
  const threadRunsRef = useRef<Record<string, ThreadRunState>>({});
  const updateThreadRun = useCallback(
    (sessionKey: string, updater: (prev: ThreadRunState) => ThreadRunState) => {
      setThreadRuns((prev) => {
        const current = prev[sessionKey] || EMPTY_THREAD_RUN;
        const nextForKey = updater(current);
        const nextMap = { ...prev, [sessionKey]: nextForKey };
        threadRunsRef.current = nextMap;
        return nextMap;
      });
    },
    [],
  );

  const activeRun = threadRuns[activeSessionKey] || EMPTY_THREAD_RUN;
  const isGenerating = activeRun.isGenerating;
  const streamText = activeRun.streamText;
  const streamTierBadge = activeRun.streamTierBadge;
  const streamTools = activeRun.streamTools;
  const streamHarnessEvents = activeRun.streamHarnessEvents;
  const liveTrace = activeRun.liveTrace;

  const generatingSessionKeys = useMemo(() => {
    const set = new Set<string>();
    for (const [key, state] of Object.entries(threadRuns)) {
      if (state?.isGenerating) set.add(key);
    }
    return set;
  }, [threadRuns]);

  const activeThread = useMemo(
    () => threads.find((t) => t.sessionKey === activeSessionKey) || null,
    [threads, activeSessionKey],
  );
  const historyReqSeqRef = useRef(0);
  const [autoSpeak, setAutoSpeak] = useState(true);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [planSteps, setPlanSteps] = useState<PlanStepItem[]>([]);
  const [stagedAttachments, setStagedAttachments] = useState<TalkAttachmentItem[]>([]);
  const [isUploading, setIsUploading] = useState(false);
  const [isDistilling, setIsDistilling] = useState(false);
  const [savedMemoryNote, setSavedMemoryNote] = useState<string | null>(null);
  const [isCompacting, setIsCompacting] = useState(false);
  const [contextGauge, setContextGauge] = useState<ContextGaugeInfo>({
    usedTokens: 0,
    maxTokens: 120_000,
    pct: 0,
    stage: 'normal',
    cycle: 0,
    lastCompactedAt: null,
  });
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');

  // Live Voice mode state
  const [liveVoiceActive, setLiveVoiceActive] = useState(false);

  // Unified Primary Source Reader + Visual Stage state
  const [readerSource, setReaderSource] = useState<ActiveReaderSource | null>(null);
  const [readerLoading, setReaderLoading] = useState(false);
  const [readerError, setReaderError] = useState<string | null>(null);
  const [sourcePickerOpen, setSourcePickerOpen] = useState(false);
  const [highlightDirective, setHighlightDirective] = useState<HighlightPassageDirective | null>(null);
  const [zoomDirective, setZoomDirective] = useState<ZoomToRegionDirective | null>(null);
  const [overlayReaderCards, setOverlayReaderCards] = useState<ShowWidgetCardDirective[]>([]);
  const [readerInquiries, setReaderInquiries] = useState<InquiryChip[]>([]);
  const [readerCurrentPage, setReaderCurrentPage] = useState<number>(1);
  const [readerTotalPages, setReaderTotalPages] = useState<number>(0);
  const handleReaderPageChange = useCallback((page: number, total: number) => {
    setReaderCurrentPage(page);
    setReaderTotalPages(total);
  }, []);
  const [readerPaneOpen, setReaderPaneOpen] = useState<boolean>(() => Boolean(initialReaderOpen && !compact));
  const [stageOpen, setStageOpen] = useState(false);
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 1024px)').matches : true,
  );
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const onChange = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    setIsDesktop(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  const [mobilePane, setMobilePane] = useState<'chat' | 'source'>(() =>
    initialReaderOpen && !compact ? 'source' : 'chat',
  );
  const [mobileZoomSlot, setMobileZoomSlot] = useState<HTMLDivElement | null>(null);
  const readerSourceRef = useRef<ActiveReaderSource | null>(readerSource);
  readerSourceRef.current = readerSource;
  const readerPageRef = useRef<{ current: number; total: number }>({
    current: readerCurrentPage,
    total: readerTotalPages,
  });
  readerPageRef.current = { current: readerCurrentPage, total: readerTotalPages };
  const [stageTab, setStageTab] = useState<'note' | 'visual'>('note');
  const [vaultNotes, setVaultNotes] = useState<VaultNoteSummary[]>([]);
  const [vaultNotesLoading, setVaultNotesLoading] = useState(false);
  const [vaultLoadedOnce, setVaultLoadedOnce] = useState(false);
  const [activeNote, setActiveNote] = useState<VaultNoteDocument | null>(null);
  const [noteLoading, setNoteLoading] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [highlightQuote, setHighlightQuote] = useState<string | null>(null);
  const [highlightLabel, setHighlightLabel] = useState<string | null>(null);
  const [scrollHeading, setScrollHeading] = useState<string | null>(null);
  const [scrollNonce, setScrollNonce] = useState(0);
  const [visualPayload, setVisualPayload] = useState<VisualStagePayload | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioCleanupRef = useRef<(() => void) | null>(null);
  const ttsAbortRef = useRef<AbortController | null>(null);
  const httpTalkRef = useRef(new Map<string, AbortController>());
  const localHttpRunsRef = useRef(new Set<string>());
  const localSocketRunsRef = useRef(new Map<string, string>());
  const interruptedRunsRef = useRef(new Set<string>());
  const activeSpeechRef = useRef<{
    sessionKey: string;
    runId: string;
    fullText: string;
    spokenChunks: string[];
    startedAnyAudio: boolean;
  } | null>(null);
  const carryUtteranceRef = useRef<{ text: string; timer: number | null }>({ text: '', timer: null });
  const lastVoiceUserRef = useRef<{ sessionKey: string; text: string; sentAt: number } | null>(null);
  const [isPreparingSpeech, setIsPreparingSpeech] = useState(false);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const followChat = useRef(true);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const editTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const lastSpokenIdRef = useRef<string | null>(null);
  const autoSpeakRef = useRef(autoSpeak);
  autoSpeakRef.current = autoSpeak;
  const liveVoiceRef = useRef(liveVoiceActive);
  liveVoiceRef.current = liveVoiceActive;
  const activeNoteRef = useRef<VaultNoteDocument | null>(activeNote);
  activeNoteRef.current = activeNote;

  const activeModel =
    mode === 'deep'
      ? routerInfo.deepModel
      : mode === 'talk' && talkVariant === 'fastAlt'
        ? routerInfo.fastAltModel
        : routerInfo.talkModel;

  const stopSpeaking = useCallback(() => {
    activeSpeechRef.current = null;
    if (ttsAbortRef.current) {
      ttsAbortRef.current.abort();
      ttsAbortRef.current = null;
    }
    if (audioRef.current) {
      audioRef.current.onended = null;
      audioRef.current.onerror = null;
      audioRef.current.pause();
      audioRef.current.src = '';
      audioRef.current = null;
    }
    audioCleanupRef.current?.();
    audioCleanupRef.current = null;
    setIsPreparingSpeech(false);
    setIsSpeaking(false);
  }, []);

  const speakText = useCallback(
    async (rawText: string, meta?: { sessionKey?: string; runId?: string }) => {
      const inCall = liveVoiceRef.current;
      const cleaned = stripMarkdownForTts(rawText, inCall ? Infinity : undefined);
      if (!cleaned) return;
      stopSpeaking();
      const ac = new AbortController();
      ttsAbortRef.current = ac;
      const speechState =
        meta?.sessionKey && meta?.runId
          ? {
              sessionKey: meta.sessionKey,
              runId: meta.runId,
              fullText: cleaned,
              spokenChunks: [] as string[],
              startedAnyAudio: false,
            }
          : null;
      activeSpeechRef.current = speechState;
      if (inCall) setIsPreparingSpeech(true);
      else setIsSpeaking(true);
      try {
        const synthesizeOnce = async (text: string) => {
          const res = await fetch('/api/tts', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text }),
            signal: ac.signal,
          });
          if (!res.ok) throw new Error(`TTS HTTP ${res.status}`);
          return res;
        };
        // A transient 5xx from synthesis must not silence the whole reply.
        // Retry the chunk twice with a short backoff before giving up.
        const synthesize = async (text: string) => {
          let lastError: unknown;
          for (let attempt = 0; attempt < 3; attempt++) {
            try {
              return await synthesizeOnce(text);
            } catch (error) {
              lastError = error;
              if (ac.signal.aborted) throw error;
              if (attempt < 2) await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
            }
          }
          throw lastError;
        };
        if (inCall) {
          const chunks = splitSpeechChunks(cleaned, 280);
          for (const chunk of chunks) {
            if (ac.signal.aborted) break;
            let bytes: ArrayBuffer;
            try {
              bytes = await (await synthesize(chunk)).arrayBuffer();
            } catch (error) {
              if (ac.signal.aborted) break;
              setVoiceError(error instanceof Error ? error.message : 'TTS chunk failed.');
              continue;
            }
            if (ac.signal.aborted) break;
            await playCallAudio(bytes, ac.signal, () => {
              if (speechState && activeSpeechRef.current === speechState) {
                speechState.startedAnyAudio = true;
                speechState.spokenChunks.push(chunk);
              }
              setIsPreparingSpeech(false);
              setIsSpeaking(true);
            });
          }
          if (ttsAbortRef.current === ac) stopSpeaking();
          return;
        }
        const res = await synthesize(cleaned);
        const blob = await res.blob();
        if (ac.signal.aborted) return;
        const url = URL.createObjectURL(blob);
        const audio = new Audio(url);
        audioRef.current = audio;
        const detachAudio = attachTtsAudioElement(audio);
        audioCleanupRef.current = () => {
          detachAudio();
          URL.revokeObjectURL(url);
        };
        const cleanup = () => {
          if (ttsAbortRef.current === ac) stopSpeaking();
        };
        audio.onended = cleanup;
        audio.onerror = cleanup;
        await audio.play();
      } catch (error) {
        if (ttsAbortRef.current === ac) {
          stopSpeaking();
          if (inCall) setVoiceError(error instanceof Error ? error.message : 'Call playback failed.');
        }
      }
    },
    [stopSpeaking],
  );

  const bridgePlayback = useRef(new Map<string, Promise<void>>());
  const playBridge = useCallback((sessionKey: string, runId: string, text: string) => {
    if (!liveVoiceRef.current || activeSessionKeyRef.current !== sessionKey || bridgePlayback.current.has(runId)) return;
    updateThreadRun(sessionKey, (run) => ({ ...run, deepEscalation: true }));
    const playback = speakText(text);
    bridgePlayback.current.set(runId, playback);
    void playback.finally(() => bridgePlayback.current.delete(runId));
  }, [speakText, updateThreadRun]);

  const speakReply = useCallback(async (sessionKey: string, runId: string, text: string) => {
    if (!text || (!autoSpeakRef.current && !liveVoiceRef.current)) return;
    const bridge = bridgePlayback.current.get(runId);
    if (bridge) await bridge;
    if (activeSessionKeyRef.current === sessionKey && (autoSpeakRef.current || liveVoiceRef.current)) {
      await speakText(text, { sessionKey, runId });
    }
  }, [speakText]);

  // ── Unified Primary Source Reader helpers ─────────────────────────────

  const surfaceReader = useCallback(() => {
    if (compact) return;
    setStageOpen(false);
    setReaderPaneOpen(true);
    setMobilePane('source');
    onSurfaceReader?.();
  }, [compact, onSurfaceReader]);

  const openStoredFile = useCallback(
    async (file: ReaderStoredFile, initialLocator?: SourceLocator) => {
      surfaceReader();
      setReaderLoading(true);
      setReaderError(null);
      setHighlightDirective(null);
      setZoomDirective(null);
      setReaderCurrentPage(1);
      setReaderTotalPages(0);

      try {
        if (file.kind === 'pdf') {
          setReaderSource({
            sourceId: file.id,
            sourceType: 'pdf',
            title: file.title,
            url: file.url,
          });
          if (initialLocator?.quote || initialLocator?.page) {
            setHighlightDirective({
              type: 'reader.highlight_passage',
              directiveId: `init-${Date.now()}`,
              turnId: 'local',
              sourceId: file.id,
              highlightId: `hl-init-${Date.now()}`,
              locator: initialLocator,
            });
          }
        } else {
          const res = await fetch(file.url);
          if (!res.ok) throw new Error(`Failed to load document (HTTP ${res.status})`);
          const md = await res.text();
          setReaderSource({
            sourceId: file.id,
            sourceType: 'markdown',
            title: file.title,
            url: file.url,
            markdownContent: md,
            textContent: md,
          });
        }
      } catch (err) {
        setReaderError(err instanceof Error ? err.message : 'Failed to open file');
      } finally {
        setReaderLoading(false);
      }
    },
    [surfaceReader],
  );

  const openArticleUrl = useCallback(
    async (rawUrl: string, initialLocator?: SourceLocator) => {
      surfaceReader();
      setReaderLoading(true);
      setReaderError(null);
      setHighlightDirective(null);
      setZoomDirective(null);

      try {
        const endpoint = rawUrl.startsWith('/api/aletheia/reader/article')
          ? rawUrl
          : `/api/aletheia/reader/article?url=${encodeURIComponent(rawUrl)}`;
        const res = await fetch(endpoint);
        const data = await res.json();
        if (!res.ok || !data?.ok || !data.article) {
          throw new Error(data?.error || `Failed to extract article (HTTP ${res.status})`);
        }
        const article = data.article as ReaderArticleData;
        setReaderSource({
          sourceId: `web:${article.url}`,
          sourceType: 'web_article',
          title: article.title,
          author: article.byline || undefined,
          url: article.url,
          article,
          textContent: article.textContent,
        });
        if (initialLocator?.quote || initialLocator?.section) {
          setHighlightDirective({
            type: 'reader.highlight_passage',
            directiveId: `init-${Date.now()}`,
            turnId: 'local',
            highlightId: `hl-init-${Date.now()}`,
            locator: initialLocator,
          });
        }
      } catch (err) {
        setReaderError(err instanceof Error ? err.message : 'Failed to extract article');
      } finally {
        setReaderLoading(false);
      }
    },
    [surfaceReader],
  );

  const openReaderVaultNote = useCallback(
    async (relPath: string, titleHint?: string, initialLocator?: SourceLocator) => {
      surfaceReader();
      setReaderLoading(true);
      setReaderError(null);
      setHighlightDirective(null);
      setZoomDirective(null);

      try {
        const res = await fetch(`/api/aletheia/reader/vault?path=${encodeURIComponent(relPath)}`);
        const data = await res.json();
        if (!res.ok || !data?.ok || !data.note) {
          throw new Error(data?.error || `Failed to open vault note (HTTP ${res.status})`);
        }
        const note = data.note as ReaderVaultNoteData;
        setReaderSource({
          sourceId: `vault:${note.path}`,
          sourceType: 'obsidian_note',
          title: note.title || titleHint || relPath,
          url: `/api/aletheia/reader/vault?path=${encodeURIComponent(note.path)}`,
          vaultPath: note.path,
          markdownContent: note.content,
          textContent: note.textContent,
        });
        if (initialLocator?.quote || initialLocator?.section) {
          setHighlightDirective({
            type: 'reader.highlight_passage',
            directiveId: `init-${Date.now()}`,
            turnId: 'local',
            highlightId: `hl-init-${Date.now()}`,
            locator: initialLocator,
          });
        }
      } catch (err) {
        setReaderError(err instanceof Error ? err.message : 'Failed to open vault note');
      } finally {
        setReaderLoading(false);
      }
    },
    [surfaceReader],
  );

  const handleOpenSourceDirective = useCallback(
    async (dir: OpenSourceDirective) => {
      surfaceReader();
      if (dir.sourceType === 'obsidian_note' && dir.vaultPath) {
        await openReaderVaultNote(dir.vaultPath, dir.title, dir.initialLocator);
        return;
      }
      if (dir.sourceType === 'web_article') {
        await openArticleUrl(dir.url, dir.initialLocator);
        return;
      }
      if (dir.sourceType === 'pdf') {
        setReaderError(null);
        setZoomDirective(null);
        setReaderSource({
          sourceId: dir.sourceId,
          sourceType: 'pdf',
          title: dir.title,
          author: dir.author,
          url: dir.url,
        });
        if (dir.initialLocator?.quote || dir.initialLocator?.page) {
          setHighlightDirective({
            type: 'reader.highlight_passage',
            directiveId: `${dir.directiveId}-hl`,
            turnId: dir.turnId,
            sourceId: dir.sourceId,
            highlightId: `hl-${dir.directiveId}`,
            locator: dir.initialLocator,
          });
        }
        return;
      }
      if (dir.sourceType === 'markdown') {
        setReaderLoading(true);
        setReaderError(null);
        try {
          const res = await fetch(dir.url);
          if (!res.ok) throw new Error(`Failed to load document (HTTP ${res.status})`);
          const md = await res.text();
          setReaderSource({
            sourceId: dir.sourceId,
            sourceType: 'markdown',
            title: dir.title,
            author: dir.author,
            url: dir.url,
            markdownContent: md,
            textContent: md,
          });
        } catch (err) {
          setReaderError(err instanceof Error ? err.message : 'Failed to load markdown source');
        } finally {
          setReaderLoading(false);
        }
      }
    },
    [openArticleUrl, openReaderVaultNote, surfaceReader],
  );

  const handleJumpToLocator = useCallback(
    (sourceId: string | undefined, locator: SourceLocator) => {
      surfaceReader();
      setHighlightDirective({
        type: 'reader.highlight_passage',
        directiveId: `jump-${Date.now()}`,
        turnId: 'local',
        sourceId,
        highlightId: `hl-jump-${Date.now()}`,
        locator,
        pulse: true,
        scrollBehavior: 'smooth',
      });
    },
    [surfaceReader],
  );

  const surfaceReaderRef = useRef(surfaceReader);
  surfaceReaderRef.current = surfaceReader;
  const handleOpenSourceDirectiveRef = useRef(handleOpenSourceDirective);
  handleOpenSourceDirectiveRef.current = handleOpenSourceDirective;

  // ── Vault & Research Stage helpers ───────────────────────────────────

  const loadVaultList = useCallback(async () => {
    setVaultNotesLoading(true);
    try {
      const res = await fetch('/api/aletheia/vault/list?limit=300');
      if (!res.ok) return;
      const data = (await res.json()) as { ok?: boolean; notes?: VaultNoteSummary[] };
      if (data.ok && Array.isArray(data.notes)) {
        setVaultNotes(data.notes);
        setVaultLoadedOnce(true);
      }
    } catch {
      // ignore
    } finally {
      setVaultNotesLoading(false);
    }
  }, []);

  const openVaultNote = useCallback(
    async (query: { path?: string; title?: string }): Promise<VaultNoteDocument | null> => {
      setStageOpen(true);
      setMobilePane('source');
      setStageTab('note');
      setNoteLoading(true);
      setNoteError(null);
      if (!vaultLoadedOnce) {
        void loadVaultList();
      }
      try {
        const qs = new URLSearchParams();
        if (query.path) qs.set('path', query.path);
        else if (query.title) qs.set('title', query.title);
        else return null;

        const res = await fetch(`/api/aletheia/vault/note?${qs.toString()}`);
        const data = (await res.json()) as { ok?: boolean; note?: VaultNoteDocument; error?: string };
        if (!res.ok || !data.ok || !data.note) {
          setNoteError(data.error || `Failed to load note (${res.status})`);
          return null;
        }
        setActiveNote(data.note);
        activeNoteRef.current = data.note;
        setNoteError(null);
        return data.note;
      } catch (err) {
        setNoteError(err instanceof Error ? err.message : 'Failed to load vault note');
        return null;
      } finally {
        setNoteLoading(false);
      }
    },
    [loadVaultList, vaultLoadedOnce],
  );

  const applyUiActions = useCallback(
    async (actions?: TheiaUiAction[]) => {
      if (!Array.isArray(actions) || actions.length === 0) return;
      for (const action of actions) {
        if (!action || typeof action !== 'object') continue;
        if (action.type === 'open_note') {
          setHighlightQuote(null);
          setHighlightLabel(null);
          await openVaultNote({ path: action.path, title: action.title });
        } else if (action.type === 'highlight_quote') {
          setStageOpen(true);
          setMobilePane('source');
          setStageTab('note');
          if (!activeNoteRef.current && action.note) {
            await openVaultNote({ title: action.note });
          }
          setHighlightQuote(action.quote);
          setHighlightLabel(action.note || null);
        } else if (action.type === 'scroll_to') {
          setStageOpen(true);
          setMobilePane('source');
          setStageTab('note');
          setScrollHeading(action.heading);
          setScrollNonce((n) => n + 1);
        } else if (action.type === 'render_visual') {
          setStageOpen(true);
          setMobilePane('source');
          setVisualPayload({
            kind: action.kind,
            title: action.title,
            content: action.content,
          });
          setStageTab('visual');
        }
      }
    },
    [openVaultNote],
  );

  // Listen for optional programmatic UI actions (e.g. from external triggers / testing)
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<TheiaUiAction | TheiaUiAction[]>).detail;
      if (!detail) return;
      const list = Array.isArray(detail) ? detail : [detail];
      void applyUiActions(list);
    };
    window.addEventListener('theia:ui-action', handler);
    return () => window.removeEventListener('theia:ui-action', handler);
  }, [applyUiActions]);

  // Load router tier config
  useEffect(() => {
    fetch('/api/aletheia/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!data?.ok) return;
        setRouterInfo({
          talkModel: data.talkModel || 'qwen/qwen4-35b-a3b',
          valueModel: data.valueModel || 'z-ai/glm-5.3-flash',
          fastAltModel: data.valueModel || data.fastAltModel || 'z-ai/glm-5.3-flash',
          deepModel: data.deepModel || 'z-ai/glm-5.3-prime',
          workerModel: data.workerModel || 'xiaomi/mimo-v2.6-pro',
          activeMode: data.activeMode === 'deep' || data.activeMode === 'talk' ? data.activeMode : 'auto',
          activeModel: data.activeModel || data.talkModel,
          jevEnabled: Boolean(data.jevEnabled),
          jevModel: typeof data.jevModel === 'string' ? data.jevModel : undefined,
        });
        if (data.activeMode === 'deep' || data.activeMode === 'talk') {
          setMode(data.activeMode);
        }
        if (data.contextGauge && typeof data.contextGauge.pct === 'number') {
          setContextGauge(data.contextGauge as ContextGaugeInfo);
        }
      })
      .catch(() => {});
  }, []);

  // Load thread list from backend registry
  const loadThreads = useCallback(async () => {
    setThreadsLoading(true);
    try {
      const res = await fetch('/api/aletheia/threads', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as { ok?: boolean; threads?: TalkThread[] };
      if (data.ok && Array.isArray(data.threads)) {
        setThreads(data.threads);
        if (
          data.threads.length > 0 &&
          !data.threads.some((t) => t.sessionKey === activeSessionKeyRef.current)
        ) {
          const fallback =
            data.threads.find((t) => t.sessionKey === MAIN_SESSION_KEY) || data.threads[0];
          setActiveSessionKey(fallback.sessionKey);
        }
      }
    } catch {
      // ignore
    } finally {
      setThreadsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadThreads();
  }, [loadThreads]);

  // Load chat history from gateway for the active sessionKey
  const loadHistory = useCallback(
    async (targetSessionKey = activeSessionKey) => {
      if (connectionState !== 'connected') return;
      const reqId = ++historyReqSeqRef.current;
      try {
        const res = (await rpc('chat.history', { sessionKey: targetSessionKey, limit: 60 })) as {
          chatMode?: TalkChatMode;
          contextGauge?: ContextGaugeInfo;
          messages?: Array<{
            id?: string;
            role: 'user' | 'assistant' | 'system';
            content?: Array<{ type?: string; text?: string }> | string;
            timestamp?: number;
            model?: string;
            runId?: string;
            chatMode?: TalkChatMode;
            resolvedTier?: ResolvedTier;
            escalated?: boolean;
            escalationReason?: string;
            tierBadge?: string;
            toolsCalled?: string[];
            pass2Triggered?: boolean;
            cost?: number;
            latencyMs?: number;
            uiActions?: TheiaUiAction[];
            harnessEvents?: HarnessStatusEvent[];
            executionTrace?: ExecutionTraceData;
            usage?: TalkMessage['usage'];
          }>;
        };
        if (reqId !== historyReqSeqRef.current || activeSessionKeyRef.current !== targetSessionKey) {
          return;
        }
        if (res?.chatMode === 'auto' || res?.chatMode === 'talk' || res?.chatMode === 'deep') {
          setMode(res.chatMode);
        }
        if (res?.contextGauge && typeof res.contextGauge.pct === 'number') {
          setContextGauge(res.contextGauge);
        }
        if (Array.isArray(res?.messages)) {
          const mapped: TalkMessage[] = res.messages.map((m, i) => ({
            id: m.id || `hist-${i}-${m.timestamp || 0}`,
            role: m.role,
            content: (
              typeof m.content === 'string'
                ? m.content
                : Array.isArray(m.content)
                  ? m.content.map((c) => c.text || '').join('')
                  : ''
            ).replace(/^\[Reader Context:[^\]]*\]\n/, ''),
            timestamp: m.timestamp || Date.now(),
            model: m.model,
            runId: m.runId,
            chatMode: m.chatMode,
            resolvedTier: m.resolvedTier,
            escalated: m.escalated,
            escalationReason: m.escalationReason,
            tierBadge: m.tierBadge,
            toolsCalled: m.toolsCalled,
            pass2Triggered: m.pass2Triggered,
            cost: m.cost,
            latencyMs: m.latencyMs,
            uiActions: m.uiActions,
            harnessEvents: Array.isArray(m.harnessEvents) ? m.harnessEvents : undefined,
            executionTrace: m.executionTrace,
            usage: m.usage,
          }));
          setMessages(mapped);
        }
      } catch {
        // ignore
      }
    },
    [activeSessionKey, connectionState, rpc],
  );

  useEffect(() => {
    void loadHistory(activeSessionKey);
  }, [activeSessionKey, loadHistory]);

  useEffect(() => {
    let active = true;
    const loadSteps = async () => {
      try {
        const res = await fetch(
          `/api/aletheia/talk/steps?sessionKey=${encodeURIComponent(activeSessionKey)}`,
          { cache: 'no-store' },
        );
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          checklist?: { steps?: PlanStepItem[] } | null;
        } | null;
        if (active) {
          setPlanSteps(Array.isArray(data?.checklist?.steps) ? data!.checklist!.steps! : []);
        }
      } catch {
        // non-fatal
      }
    };
    void loadSteps();

    let es: EventSource | null = null;
    try {
      es = new EventSource('/api/events');
      const handlePlan = (e: Event) => {
        try {
          const payload = JSON.parse((e as MessageEvent).data) as {
            sessionKey?: string;
            steps?: PlanStepItem[];
          };
          if (payload.sessionKey === activeSessionKeyRef.current && Array.isArray(payload.steps)) {
            setPlanSteps(payload.steps);
          }
        } catch {
          // ignore
        }
      };
      es.addEventListener('aletheia.plan_steps', handlePlan);
    } catch {
      // ignore if EventSource unavailable
    }

    return () => {
      active = false;
      es?.close();
    };
  }, [activeSessionKey]);


  const handleSelectThread = useCallback((nextSessionKey: string) => {
    if (nextSessionKey === activeSessionKeyRef.current) return;
    setEditingMessageId(null);
    setEditingText('');
    setVoiceError(null);
    setMessages([]);
    setActiveSessionKey(nextSessionKey);
  }, []);

  const handleCreateThread = useCallback(async () => {
    try {
      const res = await fetch('/api/aletheia/threads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = (await res.json()) as { ok?: boolean; thread?: TalkThread };
      if (!res.ok || !data.ok || !data.thread) return;
      setThreads((prev) => [data.thread!, ...prev.filter((t) => t.id !== data.thread!.id)]);
      setEditingMessageId(null);
      setEditingText('');
      setVoiceError(null);
      setMessages([]);
      setContextGauge((prev) => ({ ...prev, usedTokens: 0, pct: 0, stage: 'normal', cycle: 0, lastCompactedAt: null }));
      setActiveSessionKey(data.thread.sessionKey);
      window.setTimeout(() => inputRef.current?.focus(), 40);
    } catch {
      // ignore
    }
  }, []);

  const handleRenameThread = useCallback(async (id: string, title: string) => {
    try {
      const res = await fetch(`/api/aletheia/threads/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title }),
      });
      const data = (await res.json()) as { ok?: boolean; thread?: TalkThread };
      if (!res.ok || !data.ok || !data.thread) return;
      setThreads((prev) => prev.map((t) => (t.id === data.thread!.id ? data.thread! : t)));
    } catch {
      // ignore
    }
  }, []);

  const handleTogglePinThread = useCallback(
    async (id: string, pinned: boolean) => {
      try {
        const res = await fetch(`/api/aletheia/threads/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pinned }),
        });
        if (!res.ok) return;
        await loadThreads();
      } catch {
        // ignore
      }
    },
    [loadThreads],
  );

  const handleDeleteThread = useCallback(
    async (id: string) => {
      try {
        const res = await fetch(`/api/aletheia/threads/${encodeURIComponent(id)}`, {
          method: 'DELETE',
        });
        const data = (await res.json()) as {
          ok?: boolean;
          removed?: TalkThread;
          fallbackThread?: TalkThread;
        };
        if (!res.ok || !data.ok) return;
        if (data.removed?.sessionKey) {
          updateThreadRun(data.removed.sessionKey, () => EMPTY_THREAD_RUN);
        }
        await loadThreads();
        if (data.removed?.sessionKey === activeSessionKeyRef.current) {
          const nextKey = data.fallbackThread?.sessionKey || MAIN_SESSION_KEY;
          setMessages([]);
          setEditingMessageId(null);
          setEditingText('');
          setContextGauge((prev) => ({ ...prev, usedTokens: 0, pct: 0, stage: 'normal', cycle: 0, lastCompactedAt: null }));
          if (nextKey === activeSessionKeyRef.current) {
            void loadHistory(nextKey);
          } else {
            setActiveSessionKey(nextKey);
          }
        }
      } catch {
        // ignore
      }
    },
    [loadHistory, loadThreads, updateThreadRun],
  );

  const applyReaderDirective = useCallback((rd: ReaderDirective) => {
  switch (rd.type) {
    case 'reader.open_source':
      void handleOpenSourceDirectiveRef.current(rd);
      break;
    case 'reader.highlight_passage':
      setHighlightDirective(rd);
      surfaceReaderRef.current();
      break;
    case 'reader.zoom_to_region':
      setZoomDirective(rd);
      surfaceReaderRef.current();
      break;
    case 'reader.show_widget_card':
      if (rd.priority !== 'prefetched_ready') {
        setOverlayReaderCards((prev) =>
          [rd, ...prev.filter((c) => c.cardId !== rd.cardId)].slice(0, 6),
        );
        setInlineReaderCards((prev) =>
          [rd, ...prev.filter((c) => c.cardId !== rd.cardId)].slice(0, 4),
        );
      }
      break;
    case 'reader.suggest_next_inquiries':
      setReaderInquiries(Array.isArray(rd.inquiries) ? rd.inquiries : []);
      break;
  }
  }, []);

  const ignoreRun = useCallback((runId?: string) => Boolean(runId && (
    localHttpRunsRef.current.has(runId) || interruptedRunsRef.current.has(runId)
  )), []);

  // Subscribe to live WS chat/agent/threads events with strict per-sessionKey isolation
  useEffect(() => {
    return subscribe((msg) => {
      if (msg.type === 'event' && msg.event === 'threads') {
        const tp = (msg.payload || {}) as { thread?: TalkThread };
        if (tp.thread && tp.thread.id) {
          const incoming = tp.thread;
          setThreads((prev) => {
            const exists = prev.some((t) => t.id === incoming.id);
            const next = exists
              ? prev.map((t) => (t.id === incoming.id ? incoming : t))
              : [incoming, ...prev];
            return [...next].sort((a, b) => {
              if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
              return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
            });
          });
        } else {
          void loadThreads();
        }
        return;
      }

      if (msg.type === 'event' && msg.event === 'agent') {
        const ap = (msg.payload || {}) as {
          sessionKey?: string;
          runId?: string;
          stream?: string;
          data?: {
            phase?: string;
            text?: string;
            reasoningMs?: number;
            callId?: string;
            name?: string;
            argsPreview?: string;
            chunk?: string;
            ok?: boolean;
            durationMs?: number;
            outputPreview?: string;
            tools?: string[];
            gauge?: ContextGaugeInfo;
            event?: HarnessStatusEvent;
            events?: HarnessStatusEvent[];
          };
        };
        const evKey = ap.sessionKey || MAIN_SESSION_KEY;
        if (evKey.includes(':subagent:') || ignoreRun(ap.runId)) return;

        if (ap.stream === 'thinking') {
          if (ap.data?.phase === 'delta' && typeof ap.data.text === 'string' && ap.data.text.length > 0) {
            const deltaText = ap.data.text;
            updateThreadRun(evKey, (run) => {
              const base: ExecutionTraceData = run.liveTrace || {
                thinking: '',
                thinkingDone: false,
                tools: [],
                startedAt: Date.now(),
              };
              const nextThinking =
                base.thinking.length < 24_000
                  ? base.thinking + deltaText.slice(0, 24_000 - base.thinking.length)
                  : base.thinking;
              return {
                ...run,
                isGenerating: true,
                liveTrace: { ...base, thinking: nextThinking, thinkingDone: false },
              };
            });
          } else if (ap.data?.phase === 'done') {
            const reasoningMs = ap.data.reasoningMs;
            updateThreadRun(evKey, (run) =>
              run.liveTrace ? { ...run, liveTrace: { ...run.liveTrace, thinkingDone: true, reasoningMs } } : run,
            );
          }
        }
        if (ap.stream === 'tool') {
          if (Array.isArray(ap.data?.tools)) {
            const batchTools = ap.data.tools;
            updateThreadRun(evKey, (run) => ({
              ...run,
              streamTools: Array.from(new Set([...run.streamTools, ...batchTools])),
            }));
          }
          if (ap.data?.phase === 'start' && ap.data.callId && ap.data.name) {
            const callId = ap.data.callId;
            const name = ap.data.name;
            const argsPreview = ap.data.argsPreview;
            updateThreadRun(evKey, (run) => {
              const base: ExecutionTraceData = run.liveTrace || {
                thinking: '',
                thinkingDone: true,
                tools: [],
                startedAt: Date.now(),
              };
              const idx = base.tools.findIndex((t) => t.callId === callId);
              const nextItem: ExecutionToolTrace = {
                callId,
                name,
                argsPreview,
                status: 'running',
                liveOutput: '',
                startedAt: Date.now(),
              };
              const nextTools =
                idx >= 0
                  ? base.tools.map((t, i) => (i === idx ? { ...t, ...nextItem } : t))
                  : [...base.tools, nextItem];
              return {
                ...run,
                isGenerating: true,
                streamTools: run.streamTools.includes(name) ? run.streamTools : [...run.streamTools, name],
                liveTrace: { ...base, tools: nextTools },
              };
            });
          } else if (ap.data?.phase === 'output' && ap.data.callId && typeof ap.data.chunk === 'string') {
            const callId = ap.data.callId;
            const chunk = ap.data.chunk;
            updateThreadRun(evKey, (run) => {
              if (!run.liveTrace) return run;
              const nextTools = run.liveTrace.tools.map((t) => {
                if (t.callId !== callId) return t;
                const current = t.liveOutput || '';
                const appended =
                  current.length < 10_000 ? current + chunk.slice(0, 10_000 - current.length) : current;
                return { ...t, liveOutput: appended };
              });
              return { ...run, liveTrace: { ...run.liveTrace, tools: nextTools } };
            });
          } else if (ap.data?.phase === 'end' && ap.data.callId) {
            const callId = ap.data.callId;
            const name = ap.data.name || 'tool';
            const status: 'ok' | 'error' = ap.data.ok === false ? 'error' : 'ok';
            const durationMs = typeof ap.data.durationMs === 'number' ? ap.data.durationMs : 0;
            const outputPreview = typeof ap.data.outputPreview === 'string' ? ap.data.outputPreview : undefined;
            updateThreadRun(evKey, (run) => {
              const base: ExecutionTraceData = run.liveTrace || {
                thinking: '',
                thinkingDone: true,
                tools: [],
                startedAt: Date.now(),
              };
              const idx = base.tools.findIndex((t) => t.callId === callId);
              if (idx >= 0) {
                const nextTools = base.tools.map((t, i) =>
                  i === idx ? { ...t, status, durationMs, outputPreview: outputPreview ?? t.outputPreview } : t,
                );
                return { ...run, liveTrace: { ...base, tools: nextTools } };
              }
              return {
                ...run,
                liveTrace: {
                  ...base,
                  tools: [...base.tools, { callId, name, status, durationMs, outputPreview }],
                },
              };
            });
          }
        }
        if (ap.stream === 'reader' && evKey === activeSessionKeyRef.current && ap.data) {
          applyReaderDirective(ap.data as unknown as ReaderDirective);
        }
        if (ap.stream === 'compaction' && ap.data?.gauge && evKey === activeSessionKeyRef.current) {
          setContextGauge(ap.data.gauge);
        }
        if (ap.stream === 'harness') {
          if (Array.isArray(ap.data?.events)) {
            const nextEvents = ap.data.events;
            updateThreadRun(evKey, (run) => ({ ...run, streamHarnessEvents: nextEvents }));
          } else if (ap.data?.event) {
            const ev = ap.data.event;
            updateThreadRun(evKey, (run) => {
              const last = run.streamHarnessEvents[run.streamHarnessEvents.length - 1];
              if (last && last.kind === ev.kind && last.label === ev.label) return run;
              return { ...run, streamHarnessEvents: [...run.streamHarnessEvents, ev] };
            });
          }
        }
        return;
      }

      if (msg.type !== 'event' || msg.event !== 'chat') return;
      const p = (msg.payload || {}) as {
        sessionKey?: string;
        state?: string;
        runId?: string;
        model?: string;
        mode?: TalkChatMode;
        resolvedTier?: ResolvedTier;
        escalated?: boolean;
        escalationReason?: string;
        tierBadge?: string;
        toolsCalled?: string[];
        pass2Triggered?: boolean;
        cost?: number;
        latencyMs?: number;
        spokenText?: string;
        uiActions?: TheiaUiAction[];
        harnessEvents?: HarnessStatusEvent[];
        executionTrace?: ExecutionTraceData;
        usage?: TalkMessage['usage'];
        contextGauge?: ContextGaugeInfo;
        errorMessage?: string;
        message?: {
          content?: Array<{ text?: string }>;
          timestamp?: number;
          model?: string;
          chatMode?: TalkChatMode;
          resolvedTier?: ResolvedTier;
          escalated?: boolean;
          escalationReason?: string;
          tierBadge?: string;
          toolsCalled?: string[];
          pass2Triggered?: boolean;
          cost?: number;
          latencyMs?: number;
          uiActions?: TheiaUiAction[];
          harnessEvents?: HarnessStatusEvent[];
          executionTrace?: ExecutionTraceData;
          usage?: TalkMessage['usage'];
        };
      };
      const evKey = p.sessionKey || MAIN_SESSION_KEY;
      if (evKey.includes(':subagent:') || ignoreRun(p.runId)) return;
      if (p.runId === localSocketRunsRef.current.get(evKey)
        && (p.state === 'final' || p.state === 'error' || p.state === 'aborted')) {
        localSocketRunsRef.current.delete(evKey);
      }
      const isActiveThread = evKey === activeSessionKeyRef.current;

      if (p.state === 'started') {
        updateThreadRun(evKey, () => ({
          isGenerating: true,
          streamText: '',
          streamTierBadge: p.tierBadge || null,
          streamTools: [],
          streamHarnessEvents: [],
          liveTrace: {
            thinking: '',
            thinkingDone: false,
            tools: [],
            model: p.model,
            tierBadge: p.tierBadge,
            startedAt: Date.now(),
          },
        }));
      } else if (p.state === 'voice_bridge') {
        if (p.runId && p.spokenText && localSocketRunsRef.current.get(evKey) === p.runId) {
          playBridge(evKey, p.runId, p.spokenText);
        }
      } else if (p.state === 'delta') {
        const txt = p.message?.content?.map((c) => c.text || '').join('') || '';
        const cleanedTxt = stripTheiaActions(txt, true);
        updateThreadRun(evKey, (run) => ({
          ...run,
          isGenerating: true,
          streamTierBadge: p.tierBadge || run.streamTierBadge,
          streamText: cleanedTxt,
          liveTrace:
            p.tierBadge || p.model
              ? run.liveTrace
                ? {
                    ...run.liveTrace,
                    model: p.model || run.liveTrace.model,
                    tierBadge: p.tierBadge || run.liveTrace.tierBadge,
                  }
                : {
                    thinking: '',
                    thinkingDone: true,
                    tools: [],
                    model: p.model,
                    tierBadge: p.tierBadge,
                    startedAt: Date.now(),
                  }
              : run.liveTrace,
        }));
      } else if (p.state === 'final') {
        const rawTxt = p.message?.content?.map((c) => c.text || '').join('') || '';
        const txt = visibleFinalReply(rawTxt);
        const msgId = `final-${p.runId || Date.now()}`;
        const actions = p.uiActions ?? p.message?.uiActions;
        const serverTrace = p.executionTrace ?? p.message?.executionTrace;
        const localTrace = threadRunsRef.current[evKey]?.liveTrace || null;
        const resolvedLatency = p.latencyMs ?? p.message?.latencyMs;
        let completedTrace: ExecutionTraceData | undefined;
        if (serverTrace && (serverTrace.thinking?.trim() || (serverTrace.tools && serverTrace.tools.length > 0))) {
          completedTrace = {
            ...serverTrace,
            thinkingDone: true,
            durationMs: serverTrace.durationMs ?? resolvedLatency,
          };
        } else if (localTrace && (localTrace.thinking.trim() || localTrace.tools.length > 0)) {
          completedTrace = {
            ...localTrace,
            thinkingDone: true,
            model: p.model || p.message?.model || localTrace.model,
            tierBadge: p.tierBadge ?? p.message?.tierBadge ?? localTrace.tierBadge,
            durationMs:
              resolvedLatency ?? (localTrace.startedAt ? Math.max(0, Date.now() - localTrace.startedAt) : undefined),
            tools: localTrace.tools.map((t) =>
              t.status === 'running' ? { ...t, status: 'ok' as const } : t,
            ),
          };
        }
        updateThreadRun(evKey, () => EMPTY_THREAD_RUN);
        onUsageUpdate?.();
        if (isActiveThread) {
          if (p.contextGauge && typeof p.contextGauge.pct === 'number') {
            setContextGauge(p.contextGauge);
          }
          setMessages((prev) => [
            ...prev,
            {
              id: msgId,
              role: 'assistant',
              content: txt,
              timestamp: p.message?.timestamp || Date.now(),
              model: p.model || p.message?.model,
              runId: p.runId,
              chatMode: p.mode || p.message?.chatMode,
              resolvedTier: p.resolvedTier ?? p.message?.resolvedTier,
              escalated: p.escalated ?? p.message?.escalated,
              escalationReason: p.escalationReason ?? p.message?.escalationReason,
              tierBadge: p.tierBadge ?? p.message?.tierBadge,
              toolsCalled: p.toolsCalled ?? p.message?.toolsCalled,
              pass2Triggered: p.pass2Triggered ?? p.message?.pass2Triggered,
              cost: p.cost ?? p.message?.cost,
              latencyMs: resolvedLatency,
              uiActions: actions,
              harnessEvents: p.harnessEvents ?? p.message?.harnessEvents,
              executionTrace: completedTrace,
              usage: p.usage ?? p.message?.usage,
            },
          ]);
          if (actions && actions.length > 0) {
            void applyUiActions(actions);
          }
          const ttsPayload = visibleFinalReply(p.spokenText || txt);
          if ((autoSpeakRef.current || liveVoiceRef.current) && ttsPayload && lastSpokenIdRef.current !== msgId) {
            lastSpokenIdRef.current = msgId;
            void speakReply(evKey, p.runId || msgId, ttsPayload);
          }
        }
      } else if (p.state === 'error' || p.state === 'aborted') {
        updateThreadRun(evKey, () => EMPTY_THREAD_RUN);
        if (isActiveThread && p.state === 'error' && p.errorMessage) {
          if (liveVoiceRef.current) setVoiceError(p.errorMessage);
          setMessages((prev) => [
            ...prev,
            {
              id: `err-${Date.now()}`,
              role: 'system',
              content: `Error: ${p.errorMessage}`,
              timestamp: Date.now(),
            },
          ]);
        }
      }
    });
  }, [subscribe, playBridge, speakReply, onUsageUpdate, applyUiActions, updateThreadRun, loadThreads, applyReaderDirective, ignoreRun]);

  // An accepted WS turn cannot be blindly retried: it may already have run tools.
  // Leave the dock usable if its terminal event was lost with the connection.
  useEffect(() => {
    if (connectionState === 'connected') return;
    for (const [sessionKey, runId] of localSocketRunsRef.current) {
      localSocketRunsRef.current.delete(sessionKey);
      interruptedRunsRef.current.add(runId);
      updateThreadRun(sessionKey, () => EMPTY_THREAD_RUN);
      if (sessionKey === activeSessionKeyRef.current && liveVoiceRef.current) {
        setVoiceError('Connection lost during the turn. You can try speaking again.');
      }
    }
  }, [connectionState, updateThreadRun]);

  const updateChatFollow = useCallback(() => {
    const scroller = chatScrollRef.current;
    if (!scroller?.clientHeight) return;
    followChat.current = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 80;
    setShowJumpToLatest(!followChat.current);
  }, []);

  const jumpToLatest = useCallback(() => {
    followChat.current = true;
    const scroller = chatScrollRef.current;
    if (scroller?.clientHeight) scroller.scrollTop = scroller.scrollHeight;
    setShowJumpToLatest(false);
  }, []);

  useLayoutEffect(() => {
    jumpToLatest();
  }, [activeSessionKey, jumpToLatest]);

  useLayoutEffect(() => {
    const scroller = chatScrollRef.current;
    if (followChat.current && scroller?.clientHeight) scroller.scrollTop = scroller.scrollHeight;
  }, [messages, streamText, liveTrace, streamTools, isGenerating, mobilePane]);

  useEffect(() => stopSpeaking, [stopSpeaking]);

  useEffect(() => {
    if (!editingMessageId) return;
    const el = editTextareaRef.current;
    if (el) {
      el.focus();
      const len = el.value.length;
      el.setSelectionRange(len, len);
    }
  }, [editingMessageId]);

  const handleModeSwitch = useCallback(
    async (nextMode: TalkChatMode, nextVariant: 'primary' | 'fastAlt' = talkVariant) => {
      setMode(nextMode);
      setTalkVariant(nextVariant);
      const nextModel =
        nextMode === 'deep'
          ? routerInfo.deepModel
          : nextMode === 'talk' && nextVariant === 'fastAlt'
            ? routerInfo.fastAltModel
            : routerInfo.talkModel;
      if (connectionState === 'connected') {
        await rpc('sessions.patch', {
          key: activeSessionKey,
          chatMode: nextMode,
          model: nextModel,
          thinkingLevel: nextMode === 'deep' ? 'high' : 'off',
        }).catch(() => {});
      }
    },
    [activeSessionKey, connectionState, rpc, routerInfo, talkVariant],
  );

  const handleFileSelect = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;
    setIsUploading(true);
    setVoiceError(null);
    try {
      const uploaded: TalkAttachmentItem[] = [];
      for (const file of files.slice(0, 4)) {
        const fd = new FormData();
        fd.append('file', file, file.name);
        const res = await fetch('/api/aletheia/upload', {
          method: 'POST',
          body: fd,
        });
        const data = (await res.json()) as {
          ok?: boolean;
          error?: string;
          attachment?: TalkAttachmentItem;
        };
        if (!res.ok || !data.ok || !data.attachment) {
          throw new Error(data.error || `Upload failed for ${file.name} (HTTP ${res.status})`);
        }
        uploaded.push(data.attachment);
      }
      setStagedAttachments((prev) => [...prev, ...uploaded].slice(0, 6));
    } catch (err) {
      setVoiceError(err instanceof Error ? err.message : 'File upload failed');
    } finally {
      setIsUploading(false);
    }
  }, []);

  const sendMessage = useCallback(
    async (
      rawText: string,
      editTarget?: { messageId: string; messageIndex: number; userMessageIndex: number },
      retryRunId?: string,
    ) => {
      const turnMode = retryRunId ? 'deep' : mode;
      const turnModel = retryRunId ? routerInfo.deepModel : activeModel;
      const attachmentsToSend = editTarget || retryRunId ? [] : stagedAttachments;
      const trimmed = rawText.trim() || (attachmentsToSend.length > 0 ? `Analyze attached file${attachmentsToSend.length > 1 ? 's' : ''}: ${attachmentsToSend.map((a) => a.name).join(', ')}` : '');
      if ((!trimmed && !retryRunId) || isGenerating) return;
      const voiceCall = liveVoiceRef.current;
      stopSpeaking();
      setVoiceError(null);
      if (editTarget) {
        setEditingMessageId(null);
        setEditingText('');
      } else if (!retryRunId) {
        setInput('');
        if (attachmentsToSend.length > 0) setStagedAttachments([]);
      }

      const displayContent =
        attachmentsToSend.length > 0 && rawText.trim()
          ? `${rawText.trim()}\n\n[Attached: ${attachmentsToSend.map((a) => a.name).join(', ')}]`
          : trimmed;

      const optimisticId = `u-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const nextUserMessage: TalkMessage = {
        id: optimisticId,
        role: 'user',
        content: displayContent,
        timestamp: Date.now(),
        chatMode: turnMode,
        runId: optimisticId,
      };
      const targetSessionKey = activeSessionKey;
      setMessages((prev) =>
        editTarget ? [...prev.slice(0, editTarget.messageIndex), nextUserMessage] : [...prev, nextUserMessage],
      );
      updateThreadRun(targetSessionKey, () => ({
        isGenerating: true,
        streamText: '',
        streamTierBadge: null,
        streamTools: [],
        streamHarnessEvents: [],
        liveTrace: {
          thinking: '',
          thinkingDone: false,
          tools: [],
          model: turnMode === 'auto' ? undefined : turnModel,
          startedAt: Date.now(),
        },
      }));

      const replaceFields = editTarget
        ? {
            replaceFromMessageId: editTarget.messageId,
            replaceFromUserIndex: editTarget.userMessageIndex,
          }
        : {};

      const activeSource = readerSourceRef.current;
      const pageMeta =
        activeSource?.sourceType === 'pdf' && readerPageRef.current.total > 0
          ? `, page ${readerPageRef.current.current}/${readerPageRef.current.total}`
          : '';
      const vaultMeta = activeSource?.vaultPath ? `, vault=${activeSource.vaultPath}` : '';
      const outboundMessage =
        !editTarget && !retryRunId && activeSource
          ? `[Reader Context: "${activeSource.title}" (${activeSource.sourceType}, id=${activeSource.sourceId}${pageMeta}${vaultMeta})]\n${trimmed}`
          : trimmed;

      try {
        if (connectionState === 'connected') {
          localSocketRunsRef.current.set(targetSessionKey, optimisticId);
          await rpc('chat.send', {
            sessionKey: targetSessionKey,
            idempotencyKey: optimisticId,
            voiceCall,
            message: outboundMessage,
            chatMode: turnMode,
            ...(turnMode === 'auto' ? {} : { model: turnModel }),
            retryRunId,
            userMessageId: optimisticId,
            ...(attachmentsToSend.length > 0 ? { attachments: attachmentsToSend } : {}),
            ...replaceFields,
          });
        } else {
          // Direct HTTP fallback owns its response; ignore this run's WS broadcasts
          // if the connection happens to return before the HTTP request finishes.
          const request = new AbortController();
          httpTalkRef.current.set(targetSessionKey, request);
          const localRuns = localHttpRunsRef.current;
          localRuns.add(optimisticId);
          if (localRuns.size > 20) localRuns.delete(localRuns.values().next().value!);
          const res = await fetch('/api/aletheia/talk', {
            method: 'POST',
            signal: request.signal,
            headers: { 'Content-Type': 'application/json', ...(voiceCall ? { Accept: 'application/x-ndjson' } : {}) },
            body: JSON.stringify({
              sessionKey: targetSessionKey,
              message: outboundMessage,
              voiceCall,
              mode: turnMode,
              ...(turnMode === 'auto' ? {} : { model: turnModel }),
              retryRunId,
              userMessageId: optimisticId,
              ...(attachmentsToSend.length > 0 ? { attachments: attachmentsToSend } : {}),
              ...replaceFields,
            }),
          });
          const data = res.headers.get('Content-Type')?.includes('application/x-ndjson')
            ? await readTalkStream(res, (type, text) => {
                if (request.signal.aborted) return;
                if (type === 'bridge') playBridge(targetSessionKey, optimisticId, text);
                else updateThreadRun(targetSessionKey, (run) => ({ ...run, streamText: text }));
              })
            : await res.json();
          if (request.signal.aborted) return;
          if (httpTalkRef.current.get(targetSessionKey) === request) httpTalkRef.current.delete(targetSessionKey);
          updateThreadRun(targetSessionKey, () => EMPTY_THREAD_RUN);
          void loadThreads();
          if (data.ok) {
            const reply = visibleFinalReply(data.reply);
            onUsageUpdate?.();
            if (activeSessionKeyRef.current === targetSessionKey) {
              const msgId = `final-${optimisticId}`;
              if (Array.isArray(data.readerDirectives)) {
                for (const directive of data.readerDirectives as ReaderDirective[]) applyReaderDirective(directive);
              }
              const actions: TheiaUiAction[] | undefined = Array.isArray(data.uiActions) ? data.uiActions : undefined;
              setMessages((prev) => [
                ...prev,
                {
                  id: msgId,
                  role: 'assistant',
                  content: reply,
                  timestamp: Date.now(),
                  model: data.model,
                  runId: optimisticId,
                  chatMode: data.mode,
                  resolvedTier: data.resolvedTier,
                  escalated: data.escalated,
                  escalationReason: data.escalationReason,
                  tierBadge: data.tierBadge,
                  toolsCalled: data.toolsCalled,
                  pass2Triggered: data.pass2Triggered,
                  cost: data.usage?.cost,
                  latencyMs: data.latencyMs,
                  uiActions: actions,
                  harnessEvents: Array.isArray(data.harnessEvents) ? (data.harnessEvents as HarnessStatusEvent[]) : undefined,
                  usage: data.usage,
                },
              ]);
              if (data.contextGauge && typeof data.contextGauge.pct === 'number') {
                setContextGauge(data.contextGauge as ContextGaugeInfo);
              }
              if (actions && actions.length > 0) {
                void applyUiActions(actions);
              }
              const ttsPayload = visibleFinalReply(data.spokenText || reply);
              if ((autoSpeakRef.current || liveVoiceRef.current) && ttsPayload) {
                void speakReply(targetSessionKey, optimisticId, ttsPayload);
              }
            }
          } else {
            throw new Error(data.error || 'Request failed');
          }
        }
      } catch (err) {
        httpTalkRef.current.delete(targetSessionKey);
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (interruptedRunsRef.current.has(optimisticId)) return;
        if (localSocketRunsRef.current.get(targetSessionKey) === optimisticId) {
          localSocketRunsRef.current.delete(targetSessionKey);
        }
        updateThreadRun(targetSessionKey, () => EMPTY_THREAD_RUN);
        if (activeSessionKeyRef.current === targetSessionKey) {
          const errorMessage = err instanceof Error ? err.message : String(err);
          if (voiceCall) setVoiceError(errorMessage);
          setMessages((prev) => [
            ...prev,
            {
              id: `err-${Date.now()}`,
              role: 'system',
              content: `Failed to send: ${err instanceof Error ? err.message : String(err)}`,
              timestamp: Date.now(),
            },
          ]);
        }
      }
    },
    [activeModel, activeSessionKey, applyReaderDirective, applyUiActions, connectionState, isGenerating, loadThreads, mode, onUsageUpdate, playBridge, routerInfo.deepModel, rpc, speakReply, stagedAttachments, stopSpeaking, updateThreadRun],
  );

  const handleAbort = useCallback(async () => {
    const key = activeSessionKey;
    const runId = localSocketRunsRef.current.get(key);
    if (runId) {
      localSocketRunsRef.current.delete(key);
      const ignored = interruptedRunsRef.current;
      ignored.add(runId);
      if (ignored.size > 20) ignored.delete(ignored.values().next().value!);
    }
    httpTalkRef.current.get(key)?.abort();
    httpTalkRef.current.delete(key);
    updateThreadRun(key, () => EMPTY_THREAD_RUN);
    if (connectionState === 'connected') await rpc('chat.abort', { sessionKey: key }).catch(() => {});
  }, [activeSessionKey, connectionState, rpc, updateThreadRun]);

  // Spoken-only barge-in truncation + pre-speech interruption carry (Desktop parity).
  const handleLiveVoiceInterrupt = useCallback(() => {
    const snap = activeSpeechRef.current;
    const prevUser = lastVoiceUserRef.current;
    stopSpeaking();

    if (snap && snap.startedAnyAudio) {
      const spoken = snap.spokenChunks.join(' ').trim();
      if (spoken.length < snap.fullText.length) {
        const truncatedText = spoken ? `${spoken} …` : '…';
        if (activeSessionKeyRef.current === snap.sessionKey) {
          setMessages((prev) => {
            const idx = [...prev].reverse().findIndex(
              (m) => m.role === 'assistant' && (!snap.runId || m.runId === snap.runId || m.id === snap.runId),
            );
            const targetIdx = idx >= 0 ? prev.length - 1 - idx : (prev[prev.length - 1]?.role === 'assistant' ? prev.length - 1 : -1);
            if (targetIdx < 0) return prev;
            const next = [...prev];
            next[targetIdx] = { ...next[targetIdx], content: truncatedText };
            return next;
          });
        }
        void fetch('/api/aletheia/talk/truncate-spoken', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionKey: snap.sessionKey,
            runId: snap.runId,
            spokenText: spoken,
          }),
        }).catch(() => {});
      }
      return;
    }

    if (
      isGenerating &&
      (!snap || !snap.startedAnyAudio) &&
      prevUser &&
      prevUser.sessionKey === activeSessionKeyRef.current &&
      Date.now() - prevUser.sentAt <= 15_000
    ) {
      if (carryUtteranceRef.current.timer !== null) {
        window.clearTimeout(carryUtteranceRef.current.timer);
        carryUtteranceRef.current.timer = null;
      }
      carryUtteranceRef.current.text = prevUser.text;
      void handleAbort();
    }
  }, [handleAbort, isGenerating, stopSpeaking]);

  const handleLiveVoiceUtterance = useCallback(
    (transcript: string) => {
      if (carryUtteranceRef.current.timer !== null) {
        window.clearTimeout(carryUtteranceRef.current.timer);
        carryUtteranceRef.current.timer = null;
      }

      const carried = carryUtteranceRef.current.text;
      if (carried) {
        carryUtteranceRef.current.text = '';
        const merged = joinCarriedUtterance(carried, transcript);
        lastVoiceUserRef.current = {
          sessionKey: activeSessionKeyRef.current,
          text: merged,
          sentAt: Date.now(),
        };
        void sendMessage(merged);
        return;
      }

      if (isLikelyHalfUtterance(transcript)) {
        const cleanFrag = transcript.trim();
        carryUtteranceRef.current.text = cleanFrag;
        carryUtteranceRef.current.timer = window.setTimeout(() => {
          const pending = carryUtteranceRef.current.text;
          carryUtteranceRef.current.timer = null;
          if (!pending) return;
          carryUtteranceRef.current.text = '';
          lastVoiceUserRef.current = {
            sessionKey: activeSessionKeyRef.current,
            text: pending,
            sentAt: Date.now(),
          };
          void sendMessage(pending);
        }, 6000);
        return;
      }

      lastVoiceUserRef.current = {
        sessionKey: activeSessionKeyRef.current,
        text: transcript,
        sentAt: Date.now(),
      };
      void sendMessage(transcript);
    },
    [sendMessage],
  );

  const handleToggleLiveVoice = useCallback(() => {
    const next = !liveVoiceRef.current;
    liveVoiceRef.current = next;
    if (next) unlockAudioContext();
    else {
      if (carryUtteranceRef.current.timer !== null) {
        window.clearTimeout(carryUtteranceRef.current.timer);
        carryUtteranceRef.current.timer = null;
      }
      carryUtteranceRef.current.text = '';
      if (isGenerating) void handleAbort();
    }
    stopSpeaking();
    setVoiceError(null);
    setLiveVoiceActive(next);
  }, [handleAbort, isGenerating, stopSpeaking]);

  const handleToggleReaderPane = useCallback(() => {
    setStageOpen(false);
    setReaderPaneOpen((prev) => {
      const next = !prev;
      setMobilePane(next ? 'source' : 'chat');
      return next;
    });
  }, []);

  const handleStartEdit = useCallback(
    (msg: TalkMessage) => {
      if (isGenerating || msg.role !== 'user') return;
      setEditingMessageId(msg.id);
      setEditingText(msg.content);
    },
    [isGenerating],
  );

  const handleCancelEdit = useCallback(() => {
    setEditingMessageId(null);
    setEditingText('');
  }, []);

  const handleSaveEdit = useCallback(() => {
    if (!editingMessageId || isGenerating) return;
    const trimmed = editingText.trim();
    if (!trimmed) return;
    const messageIndex = messages.findIndex((m) => m.id === editingMessageId);
    if (messageIndex < 0) {
      setEditingMessageId(null);
      setEditingText('');
      return;
    }
    const userMessageIndex = messages
      .slice(0, messageIndex)
      .filter((m) => m.role === 'user').length;
    void sendMessage(trimmed, {
      messageId: editingMessageId,
      messageIndex,
      userMessageIndex,
    });
  }, [editingMessageId, editingText, isGenerating, messages, sendMessage]);

  const handleReset = useCallback(async () => {
    stopSpeaking();
    const key = activeSessionKey;
    if (connectionState === 'connected') {
      await rpc('sessions.reset', { sessionKey: key }).catch(() => {});
    }
    setMessages([]);
    updateThreadRun(key, () => EMPTY_THREAD_RUN);
    setEditingMessageId(null);
    setEditingText('');
    setContextGauge((prev) => ({ ...prev, usedTokens: 0, pct: 0, stage: 'normal', cycle: 0, lastCompactedAt: null }));
    void loadThreads();
  }, [activeSessionKey, connectionState, loadThreads, rpc, stopSpeaking, updateThreadRun]);

  const handleCompactContext = useCallback(async () => {
    if (isCompacting || messages.length === 0) return;
    setIsCompacting(true);
    try {
      const res = await fetch('/api/aletheia/talk/compact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionKey: activeSessionKey,
          note_to_self: 'Manual compaction triggered by operator via TalkView.',
        }),
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || 'Compaction failed');
      if (data.gauge) {
        setContextGauge(data.gauge as ContextGaugeInfo);
      }
      if (typeof data.handoffContent === 'string') {
        setMessages([
          {
            id: `compact-${data.cycle || 1}-${Date.now()}`,
            role: 'assistant',
            content: data.handoffContent,
            timestamp: data.lastCompactedAt || Date.now(),
            chatMode: mode,
            harnessEvents: Array.isArray(data.harnessEvents)
              ? (data.harnessEvents as HarnessStatusEvent[])
              : [{ kind: 'compacted', label: `Compacted · cycle ${data.cycle || 1}` }],
          },
        ]);
      } else {
        await loadHistory(activeSessionKey);
      }
    } catch (err) {
      setVoiceError(err instanceof Error ? err.message : 'Compaction failed');
    } finally {
      setIsCompacting(false);
    }
  }, [activeSessionKey, isCompacting, loadHistory, messages.length, mode]);

  const handleDistillMemory = useCallback(async () => {
    if (isDistilling || messages.length === 0) return;
    setIsDistilling(true);
    setSavedMemoryNote(null);
    try {
      const res = await fetch('/api/aletheia/memory/distill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionKey: activeSessionKey,
          messages: messages
            .filter((m) => m.role === 'user' || m.role === 'assistant')
            .map((m) => ({ role: m.role, content: m.content })),
        }),
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || 'Distillation failed');
      setSavedMemoryNote(data.wikilink || data.filename || 'Saved');
      setTimeout(() => setSavedMemoryNote(null), 5000);
    } catch (err) {
      setVoiceError(err instanceof Error ? err.message : 'Save memory failed');
    } finally {
      setIsDistilling(false);
    }
  }, [activeSessionKey, isDistilling, messages]);

  const { voiceState, startRecording, stopAndTranscribe, error: voiceInputError } = useVoiceInput(
    useCallback(
      (transcript: string) => {
        if (liveVoiceRef.current) return;
        setVoiceError(null);
        void sendMessage(transcript);
      },
      [sendMessage],
    ),
    undefined, undefined, undefined, undefined, !liveVoiceActive,
  );

  useEffect(() => {
    if (voiceInputError) setVoiceError(voiceInputError);
  }, [voiceInputError]);

  const toggleRecording = useCallback(() => {
    if (voiceState === 'recording') {
      stopAndTranscribe();
    } else if (voiceState !== 'transcribing') {
      void startRecording();
    }
  }, [voiceState, startRecording, stopAndTranscribe]);

  const isRecording = voiceState === 'recording';
  const isTranscribing = voiceState === 'transcribing';
  const isMobileTalk = !isDesktop && !compact;
  const isMobileSourceActive = isMobileTalk && mobilePane === 'source';
  const splitActive = (readerPaneOpen || stageOpen) && !compact;
  const mobileActionClass = 'grid size-9 shrink-0 place-items-center rounded-md border border-cyan-500/20 bg-[#08121d] text-[#cbd5e1] disabled:opacity-40';

  return (
    <div className="relative flex h-full min-h-0 min-w-0 w-full flex-1 flex-col overflow-hidden bg-transparent text-[#f1f5f9]">
      {isMobileTalk && (
        <MobileTalkHud
          pane={mobilePane}
          sourceTitle={readerSource?.title || (stageOpen ? visualPayload?.title || activeNote?.title : undefined)}
          threadTitle={activeThread?.title || 'Main'}
          onPaneChange={(pane) => {
            if (pane === 'source') setStageOpen(false);
            setMobilePane(pane);
          }}
          onOpenSource={() => setSourcePickerOpen(true)}
          onOpenThreads={() => setMobileDrawerOpen(true)}
          zoomSlotRef={setMobileZoomSlot}
          mode={mode === 'talk' && talkVariant === 'fastAlt' ? 'talk-glm' : mode}
          onModeChange={(value) => void handleModeSwitch(
            value === 'talk-glm' ? 'talk' : value,
            value === 'talk-glm' ? 'fastAlt' : value === 'talk' ? 'primary' : talkVariant,
          )}
          controls={
            <>
              <span
                title={`Context gauge · ${contextGauge.stage}`}
                className={`min-w-8 shrink-0 text-center font-mono text-[0.7rem] ${contextGauge.stage === 'forced' || contextGauge.stage === 'warning' ? 'text-[#f87171]' : 'text-[#94a3b8]'}`}
              >{Math.round(contextGauge.pct)}%</span>
              <button type="button" className={mobileActionClass} aria-label="Compact context" disabled={isCompacting || messages.length === 0} onClick={() => void handleCompactContext()}>
                {isCompacting ? <Loader2 className="size-4 animate-spin" /> : <Minimize2 className="size-4" />}
              </button>
              <button type="button" className={mobileActionClass} aria-label={savedMemoryNote ? `Saved ${savedMemoryNote}` : 'Save memory'} disabled={isDistilling || messages.length === 0} onClick={() => void handleDistillMemory()}>
                {isDistilling ? <Loader2 className="size-4 animate-spin" /> : savedMemoryNote ? <Check className="size-4 text-emerald-400" /> : <BookmarkPlus className="size-4" />}
              </button>
              <button type="button" className={mobileActionClass} aria-label="Clear conversation" onClick={() => void handleReset()}>
                <RotateCcw className="size-4" />
              </button>
              <TheiaOrbCallButton
                testId="mobile-live-voice-toggle"
                active={liveVoiceActive}
                onClick={handleToggleLiveVoice}
                variant="compact"
              />
              {mobileNavigation}
            </>
          }
        />
      )}
      {false && !isMobileTalk && <TheiaVoiceCoreHeader
        voiceState={voiceState}
        liveVoiceActive={liveVoiceActive}
        isSpeaking={isSpeaking}
        isGenerating={isGenerating}
        onToggleVoice={liveVoiceActive ? handleLiveVoiceInterrupt : isSpeaking ? stopSpeaking : toggleRecording}
        compact={compact}
        wide={splitActive}
      />}

      {/* Talk Mode Control Strip */}
      {!isMobileTalk && <div className="shrink-0 border-b border-[#cbd5e1]/12 bg-[#0d0f15]/90 px-3 py-2 sm:px-5">
        <div
          className={`mx-auto flex flex-wrap items-center justify-between gap-2 ${
            compact || splitActive ? 'w-full' : 'max-w-5xl'
          }`}
        >
          {/* Left: Thread Sidebar Toggle / Mobile Thread Pill + Mode Switcher + Model Chip */}
          <div className="flex min-w-0 items-center gap-2">
            {!compact && (
              <>
                <button
                  type="button"
                  data-testid="desktop-threads-toggle"
                  onClick={() => setDesktopSidebarOpen((prev) => !prev)}
                  title={desktopSidebarOpen ? 'Collapse threads sidebar' : 'Show threads sidebar'}
                  aria-label={desktopSidebarOpen ? 'Collapse threads sidebar' : 'Show threads sidebar'}
                  className={`hidden cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-[0.76rem] transition-colors lg:inline-flex ${
                    desktopSidebarOpen
                      ? 'border-[#cbd5e1]/28 bg-[#161822] text-[#f8fafc]'
                      : 'border-border bg-[#111216] text-[#94a3b8] hover:border-[#cbd5e1]/22 hover:text-[#f1f5f9]'
                  }`}
                >
                  <PanelLeft className="h-3.5 w-3.5 text-[#cbd5e1]" />
                  {generatingSessionKeys.size > 0 && (
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#dc2626]" />
                  )}
                </button>

              </>
            )}
            <div
              className="inline-flex rounded-lg border border-border bg-[#111216] p-0.5"
              role="group"
              aria-label="Conversation mode"
            >
              <button
                type="button"
                data-testid="mode-auto"
                aria-pressed={mode === 'auto'}
                onClick={() => void handleModeSwitch('auto')}
                className={`cursor-pointer whitespace-nowrap rounded-md px-2 py-1 text-[0.8rem] font-medium ${
                  mode === 'auto' ? 'bg-cyan-500/25 text-cyan-100 border border-cyan-400/50' : 'text-[#94a3b8] hover:text-[#f1f5f9]'
                }`}
              >
                Auto (JEV)
              </button>
              <button
                type="button"
                data-testid="mode-talk"
                aria-pressed={mode === 'talk'}
                onClick={() => void handleModeSwitch('talk', talkVariant)}
                className={`flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1 text-[0.8rem] font-medium transition-colors ${
                  mode === 'talk'
                    ? 'bg-cyan-500/25 text-cyan-100 border border-cyan-400/50'
                    : 'text-[#94a3b8] hover:text-[#f1f5f9]'
                }`}
              >
                <Zap className="h-3.5 w-3.5" />
                <span>Talk</span>
              </button>
              <button
                type="button"
                data-testid="mode-deep"
                aria-pressed={mode === 'deep'}
                onClick={() => void handleModeSwitch('deep')}
                className={`flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1 text-[0.8rem] font-medium transition-colors ${
                  mode === 'deep'
                    ? 'bg-cyan-500/25 text-cyan-100 border border-cyan-400/50'
                    : 'text-[#94a3b8] hover:text-[#f1f5f9]'
                }`}
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>Deep</span>
              </button>
            </div>

            {mode === 'talk' ? (
              <button
                type="button"
                onClick={() => void handleModeSwitch('talk', talkVariant === 'primary' ? 'fastAlt' : 'primary')}
                title="Switch the manual Talk model between DeepSeek and GLM"
                className="hidden cursor-pointer rounded-md border border-border bg-[#111216] px-2 py-1 font-mono text-[0.72rem] text-[#94a3b8] transition-colors hover:border-[rgba(226,232,240,0.22)] hover:text-[#f1f5f9] sm:inline-block"
              >
                {shortModelName(activeModel)}
              </button>
            ) : mode === 'deep' ? (
              <span className="hidden rounded-md border border-[#38bdf8]/25 bg-[#38bdf8]/10 px-2 py-1 font-mono text-[0.72rem] text-[#38bdf8] sm:inline-block">
                {shortModelName(activeModel)}
              </span>
            ) : null}
          </div>

          {/* Right: Context Gauge, Compact, Live Voice, Vault/Paper Stage, Save Memory & Reset */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              data-testid="context-gauge-pill"
              title={`Context Gauge: ${contextGauge.usedTokens.toLocaleString()} / ${contextGauge.maxTokens.toLocaleString()} tokens (${contextGauge.pct}%) · Stage: ${contextGauge.stage} · Cycle ${contextGauge.cycle}`}
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 font-mono text-[0.7rem] tracking-tight ${
                contextGauge.stage === 'forced'
                  ? 'animate-pulse border-[#dc2626] bg-[#dc2626]/20 text-[#fca5a5]'
                  : contextGauge.stage === 'warning'
                    ? 'border-[#dc2626]/55 bg-[#1c1013] text-[#f87171]'
                    : contextGauge.stage === 'notice'
                      ? 'border-[rgba(226,232,240,0.3)] bg-[#16171d] text-[#e2e8f0]'
                      : 'border-border bg-[#111216] text-[#94a3b8]'
              }`}
            >
              <span>{Math.round(contextGauge.pct)}%</span>
              <span className="hidden uppercase sm:inline">· {contextGauge.stage}</span>
            </span>

            <button
              type="button"
              data-testid="compact-context-btn"
              onClick={() => void handleCompactContext()}
              disabled={isCompacting || messages.length === 0}
              title="Compact active conversation context now (preserves note_to_self verbatim)"
              className="flex cursor-pointer items-center gap-1 rounded-md border border-border bg-[#111216] px-2 py-1 text-[0.74rem] text-[#cbd5e1] transition-colors hover:border-[#dc2626]/60 hover:text-white disabled:cursor-not-allowed disabled:opacity-45"
            >
              {isCompacting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#dc2626]" />
              ) : (
                <Minimize2 className="h-3.5 w-3.5 text-[#94a3b8]" />
              )}
              <span className="hidden sm:inline">Compact</span>
            </button>

            <TheiaOrbCallButton
              testId="live-voice-toggle"
              active={liveVoiceActive}
              onClick={handleToggleLiveVoice}
              variant="inline"
            />

            {!compact && (
              <>
                {/* Open Source button (opens SourcePickerModal: PDF / URL / Vault) */}
                <button
                  type="button"
                  data-testid="talk-open-source-btn"
                  onClick={() => setSourcePickerOpen(true)}
                  title="Open PDF paper, web URL, or ALETHEIORAMA vault note"
                  className="flex min-h-[44px] lg:min-h-0 cursor-pointer items-center gap-1.5 rounded-md border border-cyan-500/20 bg-[#08121d] px-2.5 py-1 text-[0.76rem] font-medium text-[#cbd5e1] transition-colors hover:border-[#dc2626]/60 hover:text-[#f8fafc]"
                >
                  <FolderOpen className="h-3.5 w-3.5 text-[#dc2626]" />
                  <span>Open Source</span>
                </button>

                {/* Desktop (>=1024px) 1-click Split View Collapse / Expand toggle */}
                {(readerSource || readerPaneOpen) && (
                  <button
                    type="button"
                    data-testid="reader-split-toggle"
                    onClick={handleToggleReaderPane}
                    title={readerPaneOpen ? 'Collapse Reader split pane' : 'Expand Reader split pane'}
                    className={`hidden cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 text-[0.76rem] font-medium transition-colors lg:inline-flex ${
                      readerPaneOpen
                        ? 'border-[#cbd5e1]/30 bg-[#181a22] text-[#f8fafc]'
                        : 'border-border bg-[#111216] text-[#94a3b8] hover:border-[#dc2626]/55 hover:text-[#f1f5f9]'
                    }`}
                  >
                    {readerPaneOpen ? (
                      <PanelRightClose className="h-3.5 w-3.5 text-[#dc2626]" />
                    ) : (
                      <PanelRightOpen className="h-3.5 w-3.5 text-[#dc2626]" />
                    )}
                    <span>{readerPaneOpen ? 'Hide Source' : 'Show Source'}</span>
                    {readerSource && !readerPaneOpen && (
                      <span className="h-1.5 w-1.5 rounded-full bg-[#dc2626]" aria-hidden="true" />
                    )}
                  </button>
                )}
              </>
            )}

            <button
              type="button"
              onClick={() => void handleDistillMemory()}
              disabled={isDistilling || messages.length === 0}
              title="Distill this conversation into ALETHEIORAMA/_theia-memory/sessions/"
              className="flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-[#111216] px-2.5 py-1 text-[0.76rem] text-[#94a3b8] transition-colors hover:border-[rgba(226,232,240,0.22)] hover:text-[#f1f5f9] disabled:cursor-not-allowed disabled:opacity-45"
            >
              {isDistilling ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : savedMemoryNote ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <BookmarkPlus className="h-3.5 w-3.5" />
              )}
              <span className="hidden md:inline">
                {savedMemoryNote ? `Saved ${savedMemoryNote}` : 'Save Memory'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => void handleReset()}
              title="Start a fresh conversation"
              className="flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-[#111216] px-2.5 py-1 text-[0.76rem] text-[#94a3b8] transition-colors hover:border-[rgba(226,232,240,0.22)] hover:text-[#f1f5f9]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span className="hidden md:inline">Clear</span>
            </button>
          </div>
        </div>
      </div>}



      {/* Mobile Slide-Over Thread Drawer */}
      {!compact && (
        <ThreadSidebar
          variant="mobile"
          open={mobileDrawerOpen}
          onClose={() => setMobileDrawerOpen(false)}
          threads={threads}
          activeSessionKey={activeSessionKey}
          generatingSessionKeys={generatingSessionKeys}
          loading={threadsLoading}
          onSelectThread={handleSelectThread}
          onCreateThread={handleCreateThread}
          onRenameThread={handleRenameThread}
          onTogglePinThread={handleTogglePinThread}
          onDeleteThread={handleDeleteThread}
        />
      )}

      {/* Main Content Area: Optional Thread Sidebar + Chat Thread + Optional Split-Screen Stage */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
        {!compact && (
          <ThreadSidebar
            variant="desktop"
            open={desktopSidebarOpen}
            onClose={() => setDesktopSidebarOpen(false)}
            threads={threads}
            activeSessionKey={activeSessionKey}
            generatingSessionKeys={generatingSessionKeys}
            loading={threadsLoading}
            onSelectThread={handleSelectThread}
            onCreateThread={handleCreateThread}
            onRenameThread={handleRenameThread}
            onTogglePinThread={handleTogglePinThread}
            onDeleteThread={handleDeleteThread}
          />
        )}

        {/* Primary Column: Chat Thread + Bottom Voice/Composer Dock */}
        <div
          className={`flex min-h-0 min-w-0 w-full flex-1 flex-col overflow-hidden ${
            splitActive
              ? 'lg:w-[46%] lg:flex-none lg:border-r lg:border-border'
              : ''
          }`}
        >
          {/* Mobile Full-Bleed Reader Stage (renders above the persistent 48px Live Voice / quick-input dock) */}
          {isMobileSourceActive && (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:hidden">
              {stageOpen && visualPayload && !readerSource ? (
                <ResearchStage
                  notes={vaultNotes}
                  notesLoading={vaultNotesLoading}
                  activeNote={activeNote}
                  noteLoading={noteLoading}
                  noteError={noteError}
                  highlightQuote={highlightQuote}
                  highlightLabel={highlightLabel}
                  scrollHeading={scrollHeading}
                  scrollNonce={scrollNonce}
                  visual={visualPayload}
                  activeTab={stageTab}
                  onTabChange={setStageTab}
                  onSelectNote={(notePath) => void openVaultNote({ path: notePath })}
                  onClearHighlight={() => {
                    setHighlightQuote(null);
                    setHighlightLabel(null);
                  }}
                  onClose={() => {
                    setStageOpen(false);
                    setMobilePane('chat');
                  }}
                />
              ) : (
                <ReaderView
                  source={readerSource}
                  loadingSource={readerLoading}
                  sourceError={readerError}
                  highlightDirective={highlightDirective}
                  zoomDirective={zoomDirective}
                  inquiries={readerInquiries}
                  currentPage={readerCurrentPage}
                  totalPages={readerTotalPages}
                  onOpenSourcePicker={() => setSourcePickerOpen(true)}
                  onSelectInquiry={(chip) => {
                    setReaderInquiries((prev) => prev.filter((i) => i.id !== chip.id));
                    void sendMessage(chip.prompt);
                  }}
                  onViewportPageChange={handleReaderPageChange}
                  mobileChrome
                  zoomSlot={mobileZoomSlot}
                />
              )}
            </div>
          )}

          {/* Scrollable Conversation Thread */}
          <div className={`relative min-h-0 min-w-0 flex-1 flex-col ${isMobileSourceActive ? 'hidden' : 'flex'}`}>
            <div
              ref={chatScrollRef}
              onScroll={updateChatFollow}
              data-testid="talk-chat-scroll"
              className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-y-contain px-3 py-5 sm:px-5"
            >
            <div className={`mx-auto flex min-h-full min-w-0 w-full flex-col justify-end gap-4 lg:min-h-0 lg:justify-start ${compact || splitActive ? 'w-full' : 'max-w-5xl'}`}>
              {messages.length === 0 && !isGenerating ? (
                <div className="flex flex-col items-center justify-center py-14 text-center sm:py-20">
                  <div className="mb-4 flex justify-center">
                    <TheiaOrbCallButton
                      active={liveVoiceActive}
                      onClick={handleToggleLiveVoice}
                      variant="hero"
                    />
                  </div>
                  <h1 className="text-[1.15rem] font-semibold tracking-tight text-[#f1f5f9]">
                    Talk with Theia
                  </h1>
                  <p className="mt-1.5 max-w-md text-[0.88rem] leading-relaxed text-[#94a3b8]">
                    Start a call for hands-free conversation, {isMobileTalk ? 'switch to Source to read a note' : 'open a source to read'}, or type below.
                  </p>
                  <div className="mt-5 flex flex-wrap justify-center gap-2 font-mono text-[0.72rem] text-[#94a3b8]">
                    <span className="rounded-full border border-border bg-[#111216] px-3 py-1">
                      Talk: {shortModelName(routerInfo.talkModel)}
                    </span>
                    <span className="rounded-full border border-[#f59e0b]/30 bg-[#f59e0b]/10 px-3 py-1 text-[#fbbf24]">
                      Value: {shortModelName(routerInfo.valueModel)}
                    </span>
                    <span className="rounded-full border border-[#38bdf8]/30 bg-[#38bdf8]/10 px-3 py-1 text-[#38bdf8]">
                      Deep: {shortModelName(routerInfo.deepModel)}
                    </span>
                  </div>
                </div>
              ) : (
                messages.map((m, index) => {
                  const badge = compactModelBadge(m.model, m.resolvedTier);
                  const prompt = m.runId
                    ? messages.find((candidate) => candidate.role === 'user' && candidate.runId === m.runId)
                    : messages.slice(0, index).reverse().find((candidate) => candidate.role === 'user');
                  const canEscalate = m.role === 'assistant' && badge !== 'MiMo' && Boolean(m.runId || prompt);
                  if (m.role === 'system') {
                    return (
                      <div
                        key={m.id}
                        className="mx-auto rounded-lg border border-[#ef4444]/30 bg-[#ef4444]/10 px-3.5 py-2 text-[0.82rem] text-[#fca5a5]"
                      >
                        {m.content}
                      </div>
                    );
                  }
                  const isUser = m.role === 'user';
                  const isEditing = isUser && editingMessageId === m.id;
                  return (
                    <div key={m.id} className={`group flex min-w-0 w-full flex-col ${isUser ? 'items-end' : 'items-start'}`}>
                      {isEditing ? (
                        <div
                          data-testid="talk-edit-container"
                          className="w-full max-w-[92%] rounded-2xl border border-cyan-400/40 bg-[#071521] p-3 text-[#f8fafc] shadow-sm sm:max-w-[85%]"
                        >
                          <textarea
                            ref={editTextareaRef}
                            rows={Math.min(6, Math.max(2, editingText.split('\n').length))}
                            value={editingText}
                            onChange={(e) => setEditingText(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') {
                                e.preventDefault();
                                handleCancelEdit();
                              } else if (e.key === 'Enter' && !e.shiftKey) {
                                e.preventDefault();
                                handleSaveEdit();
                              }
                            }}
                            aria-label="Edit message"
                            data-testid="talk-edit-textarea"
                            className="w-full resize-none rounded-lg border border-border bg-[#0f0f13] px-3 py-2 text-[16px] leading-relaxed text-[#f8fafc] placeholder:text-[#64748b] focus:border-[#dc2626]/60 focus:outline-none sm:text-[0.94rem]"
                          />
                          <div className="mt-2.5 flex items-center justify-between gap-2">
                            <span className="hidden text-[0.72rem] text-[#64748b] sm:inline">
                              Enter to resend · Shift+Enter for newline · Esc to cancel
                            </span>
                            <div className="ml-auto flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={handleCancelEdit}
                                data-testid="talk-edit-cancel"
                                className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-border bg-[#111216] px-2.5 py-1.5 text-[0.78rem] font-medium text-[#94a3b8] transition-colors hover:border-[rgba(226,232,240,0.22)] hover:text-[#f1f5f9]"
                              >
                                <X className="h-3.5 w-3.5" />
                                <span>Cancel</span>
                              </button>
                              <button
                                type="button"
                                onClick={handleSaveEdit}
                                disabled={!editingText.trim() || isGenerating}
                                data-testid="talk-edit-save"
                                className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-[#dc2626] px-3 py-1.5 text-[0.78rem] font-medium text-white transition-colors hover:bg-[#b91c1c] disabled:cursor-not-allowed disabled:bg-[#181a20] disabled:text-[#64748b]"
                              >
                                <Send className="h-3.5 w-3.5" />
                                <span>Save &amp; Resend</span>
                              </button>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div
                            className={`min-w-0 max-w-full overflow-x-hidden break-words rounded-2xl px-4 py-3 text-[0.94rem] leading-relaxed sm:max-w-[84%] ${
                              isUser
                                ? 'theia-holo-bubble-user'
                                : 'theia-holo-bubble-ai'
                            }`}
                          >
                            {isUser ? (
                              <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{m.content}</p>
                            ) : (
                              <>
                                {m.executionTrace &&
                                  (m.executionTrace.thinking.trim().length > 0 || m.executionTrace.tools.length > 0) && (
                                    <ExecutionTracePanel
                                      trace={m.executionTrace}
                                      isLive={false}
                                      fallbackModelLabel={m.tierBadge || shortModelName(m.model)}
                                    />
                                  )}
                                <div className="prose prose-invert prose-sm min-w-0 max-w-full overflow-x-hidden break-words [overflow-wrap:anywhere] [&_a]:break-all [&_code]:break-words [&_code]:rounded [&_code]:bg-[#181a20] [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.82rem] [&_ol]:my-1.5 [&_p]:my-1.5 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0 [&_pre]:max-w-full [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:border [&_pre]:border-border [&_pre]:bg-[#09090b] [&_pre]:p-3 [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto [&_ul]:my-1.5">
                                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{m.content}</ReactMarkdown>
                                </div>
                              </>
                            )}
                          </div>

                          {isUser && (
                            <div className="mt-1 flex items-center justify-end px-1">
                              <button
                                type="button"
                                disabled={isGenerating}
                                onClick={() => handleStartEdit(m)}
                                data-testid="talk-edit-message-btn"
                                title="Edit and resend this message"
                                className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[0.72rem] text-[#64748b] opacity-80 transition-all enabled:hover:bg-[#181a20] enabled:hover:text-[#f1f5f9] disabled:cursor-not-allowed disabled:opacity-35 sm:opacity-55 sm:group-hover:enabled:opacity-100"
                              >
                                <Pencil className="h-3 w-3" />
                                <span>Edit</span>
                              </button>
                            </div>
                          )}
                        </>
                      )}

                      {/* Inline harness feedback chips (obsidian / silver / crimson) */}
                      {!isUser && m.harnessEvents && m.harnessEvents.length > 0 && (
                        <div
                          data-testid="harness-status-chips"
                          className="mt-1.5 flex max-w-full flex-wrap items-center gap-1.5 px-1 font-mono text-[0.68rem]"
                        >
                          {m.harnessEvents.map((ev, evIdx) => {
                            const chipTone =
                              ev.kind === 'storm_breaker' || ev.kind === 'loop_detector'
                                ? 'border-[#dc2626]/55 bg-[#1a0d11] text-[#fca5a5]'
                                : ev.kind === 'escalated'
                                  ? 'border-[#dc2626]/35 bg-[#150f13] text-[#e2c6cc]'
                                  : ev.kind === 'compacting' || ev.kind === 'compacted'
                                    ? 'border-[#94a3b8]/35 bg-[#0e1015] text-[#cbd5e1]'
                                    : 'border-[#64748b]/30 bg-[#0c0e13] text-[#94a3b8]';
                            const dotTone =
                              ev.kind === 'storm_breaker' || ev.kind === 'loop_detector' || ev.kind === 'escalated'
                                ? 'bg-[#dc2626]'
                                : ev.kind === 'compacting'
                                  ? 'bg-[#cbd5e1] animate-pulse'
                                  : 'bg-[#94a3b8]';
                            return (
                              <span
                                key={`${ev.kind}-${evIdx}`}
                                className={`inline-flex max-w-full items-center gap-1.5 break-words rounded-full border px-2 py-0.5 leading-tight ${chipTone}`}
                              >
                                <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotTone}`} aria-hidden="true" />
                                <span className="min-w-0 break-words">{ev.label}</span>
                              </span>
                            );
                          })}
                        </div>
                      )}

                      {/* Subtle per-reply metadata tag + escalation badge + tool chip + replay UI actions chip */}
                      {m.role === 'assistant' && (
                        <div className="mt-1.5 flex max-w-full flex-wrap items-center gap-2 px-1 font-mono text-[0.7rem] text-[#94a3b8]">
                          <span
                              title={m.escalationReason || m.model}
                              className={
                                m.escalated
                                  ? 'rounded border border-[#f59e0b]/35 bg-[#f59e0b]/12 px-1.5 py-0.5 text-[#fbbf24]'
                                  : m.resolvedTier === 'deep' || m.chatMode === 'deep'
                                    ? 'rounded border border-[#38bdf8]/35 bg-[#38bdf8]/10 px-1.5 py-0.5 text-[#38bdf8]'
                                    : 'rounded border border-border px-1.5 py-0.5'
                              }
                            >
                              {badge}
                          </span>
                          {canEscalate && (
                            <button
                              type="button"
                              disabled={isGenerating}
                              onClick={() => void sendMessage(prompt?.content || 'Rerun previous turn', undefined, m.runId || m.id)}
                              className="rounded border border-[#38bdf8]/35 px-1.5 py-0.5 text-[#7dd3fc] hover:bg-[#38bdf8]/10 disabled:opacity-50"
                            >
                              Escalate to MiMo
                            </button>
                          )}
                          {m.toolsCalled && m.toolsCalled.length > 0 && (
                            <span className="rounded border border-[#10b981]/30 bg-[#10b981]/10 px-1.5 py-0.5 text-[#34d399]">
                              {Array.from(new Set(m.toolsCalled)).join(', ')}
                            </span>
                          )}
                          {m.pass2Triggered && (
                            <span className="rounded border border-[#a855f7]/35 bg-[#a855f7]/12 px-1.5 py-0.5 text-[#c084fc]">
                              Pass-2 Verified
                            </span>
                          )}
                          {m.cost !== undefined && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{formatCost(m.cost)}</span>
                            </>
                          )}
                          {m.latencyMs ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{formatLatency(m.latencyMs)}</span>
                            </>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => void speakText(m.content)}
                            title="Speak this reply via Kokoro CUDA TTS"
                            className="ml-1 inline-flex cursor-pointer items-center text-[#94a3b8] transition-colors hover:text-[#f1f5f9]"
                          >
                            <Volume2 className="h-3.5 w-3.5" />
                          </button>
                          {m.uiActions && m.uiActions.length > 0 && !compact && (
                            <button
                              type="button"
                              onClick={() => void applyUiActions(m.uiActions)}
                              className="inline-flex cursor-pointer items-center gap-1 rounded border border-[#dc2626]/35 bg-[#181014] px-1.5 py-0.5 text-[0.68rem] text-[#fca5a5] hover:border-[#dc2626] hover:text-white"
                            >
                              <BookOpen className="h-3 w-3" />
                              <span>Open in Stage</span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}

              {/* Inline Generative Widget Cards triggered during Talk */}
              {inlineReaderCards.length > 0 && (
                <div className="flex w-full flex-col items-start gap-2">
                  {inlineReaderCards.map((card) => (
                    <WidgetCardItem
                      key={card.cardId}
                      card={card}
                      inline
                      onDismiss={(id) =>
                        setInlineReaderCards((prev) => prev.filter((c) => c.cardId !== id))
                      }
                      onOpenVaultNote={(qmdPath, title) => void openReaderVaultNote(qmdPath, title)}
                      onJumpToLocator={handleJumpToLocator}
                    />
                  ))}
                </div>
              )}

              {/* Live streaming assistant bubble */}
              {isGenerating && (
                <div className="flex min-w-0 w-full flex-col items-start">
                  <div className="min-w-0 w-full max-w-full overflow-x-hidden break-words rounded-2xl border border-cyan-500/20 bg-[#08121d] px-4 py-3 text-[0.94rem] leading-relaxed text-[#f1f5f9] sm:max-w-[84%]">
                    {streamHarnessEvents.length > 0 && (
                      <div className="mb-2 flex max-w-full flex-wrap items-center gap-1.5 font-mono text-[0.68rem]">
                        {streamHarnessEvents.map((ev, evIdx) => {
                          const chipTone =
                            ev.kind === 'storm_breaker' || ev.kind === 'loop_detector'
                              ? 'border-[#dc2626]/55 bg-[#1a0d11] text-[#fca5a5]'
                              : ev.kind === 'escalated'
                                ? 'border-[#dc2626]/35 bg-[#150f13] text-[#e2c6cc]'
                                : ev.kind === 'compacting' || ev.kind === 'compacted'
                                  ? 'border-[#94a3b8]/35 bg-[#0e1015] text-[#cbd5e1]'
                                  : 'border-[#64748b]/30 bg-[#0c0e13] text-[#94a3b8]';
                          const dotTone =
                            ev.kind === 'storm_breaker' || ev.kind === 'loop_detector' || ev.kind === 'escalated'
                              ? 'bg-[#dc2626]'
                              : ev.kind === 'compacting'
                                ? 'bg-[#cbd5e1] animate-pulse'
                                : 'bg-[#94a3b8]';
                          return (
                            <span
                              key={`stream-${ev.kind}-${evIdx}`}
                              className={`inline-flex max-w-full items-center gap-1.5 break-words rounded-full border px-2 py-0.5 leading-tight ${chipTone}`}
                            >
                              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotTone}`} aria-hidden="true" />
                              <span className="min-w-0 break-words">{ev.label}</span>
                            </span>
                          );
                        })}
                      </div>
                    )}
                    <ExecutionTracePanel
                      trace={
                        liveTrace || {
                          thinking: '',
                          thinkingDone: false,
                          tools: streamTools.map((name, idx) => ({
                            callId: `legacy-${idx}-${name}`,
                            name,
                            status: 'running' as const,
                          })),
                          tierBadge: streamTierBadge || undefined,
                          startedAt: Date.now(),
                        }
                      }
                      isLive={true}
                      hasStreamText={Boolean(streamText)}
                      fallbackModelLabel={
                        streamTierBadge || (mode === 'auto' ? 'JEV routing' : shortModelName(
                          mode === 'deep'
                            ? routerInfo.deepModel
                            : mode === 'talk' && talkVariant === 'fastAlt'
                              ? routerInfo.fastAltModel
                              : routerInfo.talkModel,
                        ))
                      }
                    />
                    {streamText ? (
                      <div className="prose prose-invert prose-sm min-w-0 max-w-full overflow-x-hidden break-words [overflow-wrap:anywhere] [&_a]:break-all [&_code]:break-words [&_code]:rounded [&_code]:bg-[#181a20] [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.82rem] [&_ol]:my-1.5 [&_p]:my-1.5 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0 [&_pre]:max-w-full [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:border [&_pre]:border-border [&_pre]:bg-[#09090b] [&_pre]:p-3 [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto [&_ul]:my-1.5">
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>{streamText}</ReactMarkdown>
                      </div>
                    ) : null}
                  </div>
                </div>
              )}

            </div>
            </div>
            {showJumpToLatest && (
              <button
                type="button"
                onClick={jumpToLatest}
                className="absolute bottom-2 left-1/2 z-10 inline-flex -translate-x-1/2 items-center gap-1 whitespace-nowrap rounded-full border border-[#cbd5e1]/20 bg-[#141720] px-3 py-1.5 text-xs text-[#cbd5e1] shadow-md hover:text-white"
              ><ChevronDown className="size-3.5" />Jump to latest</button>
            )}
          </div>

          {/* Bottom Dock: Single Shared LiveVoiceBar (never unmounts on Chat|Source flip), or 48px Mobile Source Dock, or Talk Composer */}
          {liveVoiceActive ? (
            <LiveVoiceBar
              active={liveVoiceActive}
              compactDock={isMobileSourceActive}
              isGenerating={isGenerating || isPreparingSpeech}
              isSpeaking={isSpeaking}
              error={voiceError}
              deepEscalation={activeRun.deepEscalation}
              onUtterance={handleLiveVoiceUtterance}
              onSendText={(txt) => void sendMessage(txt)}
              onInterrupt={handleLiveVoiceInterrupt}
              onExit={handleToggleLiveVoice}
            />
          ) : isMobileSourceActive ? (
            <div
              data-testid="mobile-source-voice-dock"
              className="shrink-0 border-t border-cyan-500/15 bg-[#040811]/92 px-2 py-1 backdrop-blur-md pb-[max(0.25rem,calc(env(safe-area-inset-bottom,0px)*0.35))]"
            >
              <div className="flex min-h-[48px] w-full items-center gap-1.5">
                <FrequencyWaveBar
                  voiceState={voiceState}
                  onToggleVoice={isSpeaking ? stopSpeaking : toggleRecording}
                  className="!h-11 !max-w-[116px] shrink-0 !rounded-lg !px-2"
                />

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (input.trim() && !isGenerating) {
                      void sendMessage(input);
                    }
                  }}
                  className="flex min-w-0 flex-1 items-center gap-1.5"
                >
                  <input
                    type="text"
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    placeholder={isRecording ? 'Listening…' : isGenerating ? 'Thinking…' : 'Ask about this source…'}
                    disabled={isGenerating}
                    data-testid="mobile-source-quick-input"
                    className="h-11 min-w-0 flex-1 rounded-lg border border-[#cbd5e1]/18 bg-[#12141a] px-2.5 text-[16px] text-[#f1f5f9] placeholder:text-[#64748b] focus:border-[#dc2626]/65 focus:outline-none disabled:opacity-60"
                  />
                  {input.trim().length > 0 && (
                    <button
                      type="submit"
                      disabled={isGenerating}
                      aria-label="Send message"
                      className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-cyan-400/50 bg-cyan-500/25 text-cyan-100 transition-colors hover:bg-cyan-500/40 disabled:opacity-50"
                    >
                      <Send className="h-4 w-4" />
                    </button>
                  )}
                </form>

                {isSpeaking ? (
                  <button
                    type="button"
                    onClick={stopSpeaking}
                    aria-label="Stop speaking"
                    title="Interrupt speech"
                    className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-[#dc2626] bg-[#dc2626]/20 text-[#fca5a5]"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={toggleRecording}
                    disabled={isTranscribing}
                    aria-label={isRecording ? 'Stop recording' : 'Start voice input'}
                    className={`flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-lg border transition-all ${
                      isRecording
                        ? 'border-[#dc2626] bg-[#dc2626] text-white shadow-[0_0_14px_rgba(220,38,38,0.45)]'
                        : 'border-[#dc2626]/45 bg-[#181014] text-[#ef4444] hover:border-[#dc2626] hover:bg-[#dc2626] hover:text-white'
                    }`}
                  >
                    {isTranscribing ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : isRecording ? (
                      <MicOff className="h-4 w-4" />
                    ) : (
                      <Mic className="h-4 w-4" />
                    )}
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div
              data-testid="talk-composer-dock"
              className="shrink-0 bg-gradient-to-t from-[#040811] via-[#040811]/85 to-transparent px-2.5 pt-1.5 pb-[max(0.375rem,calc(env(safe-area-inset-bottom,0px)*0.35))] sm:px-5 sm:pb-3"
            >
              <div className={`mx-auto flex flex-col gap-2 ${compact || splitActive ? 'w-full' : 'max-w-5xl'}`}>
                {planSteps.length > 0 && (
                  <InlineChecklistCard
                    steps={planSteps}
                    onClear={() => {
                      setPlanSteps([]);
                      void fetch('/api/aletheia/talk/steps', {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ sessionKey: activeSessionKey, steps: [] }),
                      }).catch(() => {});
                    }}
                  />
                )}
                {voiceError && (
                  <div className="rounded-lg border border-[#ef4444]/35 bg-[#ef4444]/10 px-3 py-1.5 text-[0.78rem] text-[#fca5a5]">
                    {voiceError}
                  </div>
                )}

                {/* Staged Attachment Chips */}
                {stagedAttachments.length > 0 && (
                  <div
                    data-testid="talk-staged-attachments"
                    className="flex flex-wrap items-center gap-1.5"
                  >
                    {stagedAttachments.map((att, idx) => (
                      <span
                        key={`${att.savedPath}-${idx}`}
                        className="inline-flex max-w-[220px] items-center gap-1.5 rounded-lg border border-[#cbd5e1]/20 bg-[#12151f] px-2 py-1 text-[0.72rem] text-[#e2e8f0]"
                      >
                        {att.imageDataUrl ? (
                          <img
                            src={att.imageDataUrl}
                            alt={att.name}
                            className="h-4 w-4 shrink-0 rounded object-cover"
                          />
                        ) : (
                          <FileText className="h-3.5 w-3.5 shrink-0 text-[#cbd5e1]" />
                        )}
                        <span className="truncate font-mono">{att.name}</span>
                        <button
                          type="button"
                          aria-label={`Remove ${att.name}`}
                          onClick={() =>
                            setStagedAttachments((prev) => prev.filter((_, i) => i !== idx))
                          }
                          className="shrink-0 cursor-pointer text-[#94a3b8] hover:text-white"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept="image/*,application/pdf,audio/*,.txt,.md,.csv,.json,.docx,.doc,.xml,.yaml,.yml,.log,.ts,.tsx,.js,.py"
                  onChange={(e) => void handleFileSelect(e)}
                  className="hidden"
                  data-testid="talk-file-input"
                />

                {/* Compact Single-Row Composer: Upload + Mic + Input + TTS/Stop + Send */}
                <div className="theia-holo-composer flex items-end gap-1.5 rounded-2xl p-1.5">
                  <button
                    type="button"
                    disabled={isUploading || isGenerating}
                    onClick={() => fileInputRef.current?.click()}
                    data-testid="talk-upload-button"
                    aria-label="Attach file or media"
                    title="Attach image, PDF, audio, or document"
                    className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-[rgba(var(--accent-rgb,34,211,238),0.24)] bg-[#060d19]/80 text-[#cbd5e1] transition-colors hover:border-[rgba(var(--accent-rgb,34,211,238),0.55)] hover:text-white disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {isUploading ? (
                      <Loader2 className="h-4 w-4 animate-spin text-[#dc2626]" />
                    ) : (
                      <Paperclip className="h-4 w-4" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={toggleRecording}
                    data-testid="talk-mic-button"
                    aria-label={isRecording ? 'Stop voice recording' : 'Tap to talk'}
                    title={isRecording ? 'Stop & transcribe (Parakeet CUDA)' : 'Tap to talk (Parakeet CUDA)'}
                    className={`flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg border transition-all duration-150 ${
                      isRecording
                        ? 'border-[#ef4444] bg-[#dc2626] text-white shadow-[0_0_14px_rgba(220,38,38,0.5)]'
                        : isTranscribing
                          ? 'border-[#f59e0b]/50 bg-[#f59e0b]/15 text-[#f59e0b]'
                          : 'border-[rgba(var(--accent-rgb,34,211,238),0.40)] bg-[rgba(var(--accent-rgb,34,211,238),0.10)] text-[var(--accent-hex,#22d3ee)] hover:border-[var(--accent-hex,#22d3ee)] hover:bg-[rgba(var(--accent-rgb,34,211,238),0.26)] hover:text-white'
                    }`}
                  >
                    {isTranscribing ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : isRecording ? (
                      <MicOff className="h-4 w-4" />
                    ) : (
                      <Mic className="h-4 w-4" />
                    )}
                  </button>

                  <textarea
                    ref={inputRef}
                    rows={1}
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void sendMessage(input);
                      }
                    }}
                    placeholder={
                      mode === 'deep'
                        ? 'Ask Theia in Deep mode…'
                        : 'Message Theia…'
                    }
                    className="max-h-36 min-h-[36px] flex-1 resize-none bg-transparent px-2 py-1.5 text-[16px] text-[#f1f5f9] placeholder:text-[#64748b] focus:outline-none sm:text-[0.92rem]"
                  />

                  {isSpeaking ? (
                    <button
                      type="button"
                      onClick={stopSpeaking}
                      title="Stop speaking"
                      aria-label="Stop speaking"
                      className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-[#ef4444]/45 bg-[#ef4444]/15 text-[#fca5a5] transition-colors hover:bg-[#ef4444]/25"
                    >
                      <Square className="h-3.5 w-3.5 fill-current" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        if (autoSpeak && isSpeaking) stopSpeaking();
                        setAutoSpeak((v) => !v);
                      }}
                      title={autoSpeak ? 'Auto-speak replies: ON (Kokoro CUDA)' : 'Auto-speak replies: OFF'}
                      aria-label="Toggle TTS auto-speak"
                      className={`flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg border transition-colors ${
                        autoSpeak
                          ? 'border-[#10b981]/35 bg-[#10b981]/10 text-[#10b981]'
                          : 'border-[#cbd5e1]/15 bg-[#0b0c10] text-[#94a3b8] hover:text-[#f1f5f9]'
                      }`}
                    >
                      {autoSpeak ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
                    </button>
                  )}

                  {isGenerating ? (
                    <button
                      type="button"
                      onClick={() => void handleAbort()}
                      aria-label="Stop generating"
                      className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-[#ef4444]/20 text-[#ef4444] transition-colors hover:bg-[#ef4444]/30"
                    >
                      <Square className="h-4 w-4 fill-current" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void sendMessage(input)}
                      disabled={!input.trim() && stagedAttachments.length === 0}
                      aria-label="Send message"
                      className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-cyan-400/50 bg-cyan-500/25 text-cyan-100 transition-colors hover:bg-cyan-500/40 disabled:cursor-not-allowed disabled:bg-[#181a20] disabled:text-[#64748b]"
                    >
                      <Send className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Desktop (>= lg) Right Split-Screen Pane: Unified ReaderView (or Visual Stage) */}
        {splitActive && isDesktop && (
          <div className="hidden min-h-0 flex-1 flex-col overflow-hidden lg:flex">
            {stageOpen && visualPayload && !readerPaneOpen ? (
              <ResearchStage
                notes={vaultNotes}
                notesLoading={vaultNotesLoading}
                activeNote={activeNote}
                noteLoading={noteLoading}
                noteError={noteError}
                highlightQuote={highlightQuote}
                highlightLabel={highlightLabel}
                scrollHeading={scrollHeading}
                scrollNonce={scrollNonce}
                visual={visualPayload}
                activeTab={stageTab}
                onTabChange={setStageTab}
                onSelectNote={(notePath) => void openVaultNote({ path: notePath })}
                onClearHighlight={() => {
                  setHighlightQuote(null);
                  setHighlightLabel(null);
                }}
                onClose={() => {
                  setStageOpen(false);
                  setMobilePane('chat');
                }}
              />
            ) : (
              <ReaderView
                source={readerSource}
                loadingSource={readerLoading}
                sourceError={readerError}
                highlightDirective={highlightDirective}
                zoomDirective={zoomDirective}
                inquiries={readerInquiries}
                currentPage={readerCurrentPage}
                totalPages={readerTotalPages}
                onOpenSourcePicker={() => setSourcePickerOpen(true)}
                onSelectInquiry={(chip) => {
                  setReaderInquiries((prev) => prev.filter((i) => i.id !== chip.id));
                  void sendMessage(chip.prompt);
                }}
                onViewportPageChange={handleReaderPageChange}
                onCollapsePane={() => setReaderPaneOpen(false)}
              />
            )}
          </div>
        )}
      </div>

      {/* Dismissible Generative Widget Card Overlay (surfaces over BOTH Chat and Source stages) */}
      {!compact && (
        <WidgetCardOverlay
          cards={overlayReaderCards}
          onDismiss={(id) =>
            setOverlayReaderCards((prev) => prev.filter((c) => c.cardId !== id))
          }
          onDismissAll={() => setOverlayReaderCards([])}
          onOpenVaultNote={(qmdPath, title) => void openReaderVaultNote(qmdPath, title)}
          onJumpToLocator={handleJumpToLocator}
        />
      )}

      {/* Unified Primary Source Picker Modal (PDF Upload / Web URL / ALETHEIORAMA Vault) */}
      {!compact && (
        <SourcePickerModal
          open={sourcePickerOpen}
          onClose={() => setSourcePickerOpen(false)}
          onOpenStoredFile={(f) => void openStoredFile(f)}
          onOpenArticleUrl={(u) => void openArticleUrl(u)}
          onOpenVaultNote={(p, t) => void openReaderVaultNote(p, t)}
        />
      )}
    </div>
  );
}
