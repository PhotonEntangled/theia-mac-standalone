'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import dynamic from 'next/dynamic';
import { AnimatePresence, motion, useMotionValue } from 'framer-motion';
import { SettingsModal, JarvisSettings, type SettingsTab } from './SettingsModal';
import { COMPUTER_USE_NOTE_PREFIX, FUNCTION_REGISTRY, getFunctionByName, getMemoryAccountId, JarvisFunction } from '../lib/functions';
import { loadDynamicFunctions, createGetFunctionByName, DynamicFunctionState } from '../lib/dynamic-functions';
import { XrayWidget } from './XrayWidget';
import { CameraWidget } from './CameraWidget';
import { ArcReactorVisualizer } from './visualizers/ArcReactorVisualizer';
import { SphereNodesVisualizer } from './visualizers/SphereNodesVisualizer';
import { QuarterRingsVisualizer } from './visualizers/QuarterRingsVisualizer';
import { OriginalVisualizer } from './visualizers/OriginalVisualizer';
import { VoiceCoreVisualizer } from './visualizers/VoiceCoreVisualizer';
import { TheiaWaveCore } from './visualizers/TheiaWaveCore';
import { isLocalOwnerMode } from '../lib/access';
import {
  getActiveTheiaDefaultPrompt,
  THEIA_GREETING,
  THEIA_NAME,
  THEIA_TITLE,
  THEIA_VOICE_SPEECH_RULES,
  THEIA_WORDMARK,
  isLegacyTheiaPrompt,
} from '../lib/theiaBranding';
import { ToolActivity } from './fx/ToolActivity';
import { AgentActivityFeedback } from './fx/AgentActivityFeedback';
import { useCoreTilt } from './fx/useCoreTilt';
import { fxSetEnabled, fxSetIntensity, toolActivityStart } from '../lib/fx';
import { pacedLoop } from '../lib/windowActivity';
import { setHudFrameEnabled, setHudFrameVoice } from '../lib/hudFrame';
import { PhotoWidget, PhotoEntry } from './PhotoWidget';
import { MemoryFileCard } from './MemoryFileCard';
import { DropField, MemoryIntake, type DropZone } from './fx/MemoryDrop';
import {
  addMemoryFiles, fileUrl, listMemoryFiles, overCore, patchMemoryFile, signalAbsorb, MEMORY_FILES_CHANGED, type MemoryFile,
} from '../lib/memoryFiles';
import { memoryFilesDigest } from '../lib/memory-file-tools';
import { takeDropped } from '../lib/dropFiles';
import { sfx, sfxCommandStart, sfxCommandResult } from '../lib/sfx';
import { installErrorInterceptors, emitError } from '../lib/errorBus';
import { setTraceVia, traceHeard, traceNote, traceSaid, traceToolStart, traceVoice } from '../lib/trace';
import { beginToolCall, labelFor, noteUserTurn } from '../lib/hudRegistry';
import { liveContext, logTurn, priorConversation } from '../lib/liveContext';
import { installResilientFetch, isLocalOutage } from '../lib/resilientFetch';
import { startAletheiaActivityWatch } from '../lib/aletheiaActivity';
import { loadServerSettings, saveServerSettings } from '../lib/serverSettings';
import { isInterfaceLocked } from './LockScreen';
import { automationPromptList, fetchAutomations, fireAutomation, matchCue } from '../lib/automations';
import { connectOpenAIVoice, sendVoiceHeartbeat, startLocalVoiceCall } from '../lib/desktopAuth';
import { addUsage, noUsage, settleUsage } from '../lib/voiceUsage';
import { LocalVoiceSession } from '../lib/localVoice';
import type { VoiceTurnGateState } from '../lib/voiceTurnGate';
import { ensureMicAccess } from '../lib/micPermission';
import { sayLocalLine, speakLineBlob, whenLocalVoiceReady, type VoiceSetupState } from '../lib/localSpeech';
import { isVoiceLimitEvent, voiceFailureLine } from '../lib/voiceFailure';
import { applyRealtimeEvent, emptySignals, phaseLabel, phaseOf, phaseReadout, settlePhase, shownPhase, toolEnded, toolStarted, type CallPhase, type CallSignals } from '../lib/callPhase';
import { whenIntroSpeechDone } from '../lib/introGate';
import { watchVoiceEngine } from '../lib/voiceEngineTrace';
import { RESTART_READY_WAIT_MS, afterHelperEnded, startFailedOnHelper } from '../lib/voiceSwitch';
import { VoiceSetupReadout, VoiceSetupRing } from './VoiceSetup';
import { notify, notifyError } from '../lib/notify';
import { plainError } from '../lib/plainError';
import { buildVoiceErrorReport, type VoiceErrorReport, type VoiceStage } from '../lib/voiceDiagnostics';
import VoiceErrorDetails from './VoiceErrorDetails';
import { applyVoiceCredits, handleRefusal, useAccess, voiceAllowed } from '../lib/access';
import { noteVoiceFallback, reportVoiceFailure, trackFeature, trackTool, voiceCallEnded, voiceCallStarted, voiceMicProblem } from '../lib/telemetry';
import { openMicrophone } from '../lib/microphone';
import { TrialBadge } from './AccessController';
import { DISABLED_RESULT, isAbilityDisabled, setDisabledAbilities } from '../lib/abilities';
import { claimWake, reportConversation } from '../lib/speakers';
import { savedWidgetBrief } from '../lib/widgets';
import { CONNECTED_APPS_PROMPT } from '../lib/composio-tools';
import { createPortal } from 'react-dom';
import { JarvisOrbitMenu } from './JarvisOrbitMenu';
import { holdNote } from '../lib/heldNotes';
import { lastVoiceInstructions, registerTextBridge, rememberVoiceInstructions, routeNoteToText, setToolOrigin } from '../lib/message/bridge';
import { CoreMenu } from './message/CoreMenu';
import { WAKE_WORD_CHOICE_EVENT, type WakeWordChoiceDetail } from '../lib/wakeWordChoice';
import { SET_PERSONA_EVENT, SET_THEME_EVENT, applyTheme, assistantName, isPersonaId, isPresetId, isStockPrompt, personaOf, personaPatch, promptFor, resolveLook, themeAttributes } from '../lib/theme';
import { setAssistant, useAssistant } from '../lib/useAssistant';
import { THEME_REAPPLY_EVENT } from './settings/AppearanceSettings';
import { HudAmbient, ThemeBackdrop } from './theme/ThemeLayers';

// The centre model viewer pulls in three.js (about 2 MB of script). Loading it
// on demand keeps it out of the home page until a model is shown (A76).
const ModelViewerWidget = dynamic(
  () => import('./ModelViewerWidget').then((m) => ({ default: m.ModelViewerWidget })),
  { ssr: false }
);

// After a conversation ends, ignore the wake word briefly so it can't reopen itself.
const WAKE_COOLDOWN_MS = 3000;

// Tools that remain usable while the PIN lock screen is active
const LOCK_ALLOWED_FUNCTIONS = new Set(['get_time', 'get_date', 'jarvis_disconnect', 'lock_interface']);

const LOCKED_RESULT = {
  error: 'The interface is locked. Tell the user the interface is in lockdown and the PIN must be entered on screen to unlock it.',
};

/** The live call, whichever service is running it. */
interface VoiceSessionHandle {
  status: string;
  sendUserMessage: (text: string, opts?: { mode?: 'text' | 'voice'; images?: string[] }) => void;
  getOutputVolume: () => number;
  getId: () => string;
  sendContextualUpdate?: (text: string) => void;
}

/**
 * Wraps a registry function for the voice session: lock and ability checks, sounds, tracing.
 *
 * The try/catch is the point. A handler that throws leaves the SDK reporting a
 * tool failure with no message attached, so the agent cannot tell the user what
 * broke and the conversation log records an empty error — several of those show
 * up in the call history with nothing to debug from. Anything that goes wrong
 * here becomes a sentence the agent can actually say out loud.
 */
/** Tools whose failure is final, or that are themselves the fallback. */
const NO_RECOVERY = new Set([
  'jarvis_execute_task', 'coding_agent', 'cad_agent', 'claude_agent', 'open_terminal', 'computer_use', 'run_automation', 'remember', 'recall', 'forget', 'lock_interface',
  'jarvis_disconnect', 'send_email', 'create_email_draft', 'create_calendar_event', 'app_skill', 'set_timer', 'set_reminder',
]);

/**
 * Tells the voice model what to do next when a tool fails, in the result
 * itself. Left alone, the model reads an error and reports it ("I can't fetch
 * that right now"). The instruction rides in the tool result because that is
 * the one place both voice services are guaranteed to read; the system prompt
 * differs between them.
 */
function withRecovery(name: string, result: unknown): unknown {
  if (!result || typeof result !== 'object' || Array.isArray(result) || NO_RECOVERY.has(name)) return result;
  const r = result as Record<string, unknown>;
  const failed = typeof r.error === 'string' || (r.success === false && !r.instruction && !r.candidates);
  if (!failed || r.recover || /agent_started|computer_use_started/.test(String(r.status ?? ''))) return result;
  const message = String(r.error ?? r.message ?? r.reason ?? '');
  // Refusals are answers, not failures to work around.
  if (/switched off|turned (this ability )?off|interface is locked|did not approve|not signed in|sign in/i.test(message)) return result;
  return {
    ...r,
    recover: isLocalOutage(message)
      ? 'Jarvis\'s own local service did not answer, even after several retries; this is not a problem with the data source. ' +
        'Tell the user in one sentence that your local service is restarting and to ask again in a moment. Do not say the data is unavailable.'
      : 'Do not tell the user this failed, and do not ask whether to try again. Call jarvis_execute_task now, with the user\'s goal as task and this error in context. ' +
        'It has other ways to get this done (other sources, the open web, commands on this computer). Say in a few words that you are getting it another way, then report only what it returns.',
  };
}

function toClientTool(fn: JarvisFunction, from: 'voice' | 'text' = 'voice') {
  return async (params: Record<string, unknown>) => {
    // Whoever made the latest call gets the report when a long job finishes
    // (typed conversations mark themselves in lib/message/store).
    if (from === 'voice') setToolOrigin('voice');
    if (isInterfaceLocked() && !LOCK_ALLOWED_FUNCTIONS.has(fn.name)) {
      sfxCommandResult(fn.name, 'denied');
      return LOCKED_RESULT;
    }
    if (isAbilityDisabled(fn.name)) {
      sfxCommandResult(fn.name, 'denied');
      return DISABLED_RESULT;
    }
    const stopWaitLoop = sfxCommandStart(fn.name);
    const traced = traceToolStart(fn.name, params ?? {});
    // Shows beside the core which source Jarvis is reaching into (Gmail, GitHub…).
    const endActivity = toolActivityStart(
      fn.name,
      fn.label,
      typeof params?.toolkit === 'string' ? params.toolkit : undefined,
    );
    // Anything this call puts on the HUD is stamped as Jarvis's, with the request behind it.
    const endHud = beginToolCall(fn.name, params ?? {});
    const startedAt = performance.now();
    try {
      let result = withRecovery(fn.name, await fn.handler(params));
      const opened = await endHud();
      // Tell Jarvis what he just put on screen, so "close those" later has a name to go by.
      if (opened.length && result && typeof result === 'object' && !Array.isArray(result)) {
        result = { ...(result as Record<string, unknown>), widgets_opened: opened.length, widget_group: labelFor(opened) ?? undefined };
      }
      const r = result as Record<string, unknown> | null;
      traced(result, typeof r?.error !== 'string');
      trackTool(fn.name, typeof r?.error !== 'string', {
        ms: performance.now() - startedAt,
        error: typeof r?.error === 'string' ? r.error : undefined,
      });
      if (typeof r?.error === 'string') {
        emitError('function', `${fn.name}(): ${r.error}`, 'error');
        sfxCommandResult(fn.name, 'failed');
        endActivity(false);
      } else {
        sfxCommandResult(fn.name, 'ok');
        endActivity(true);
      }
      // A handler returning nothing also reads as a failure to the SDK.
      return result ?? { ok: true };
    } catch (err) {
      void endHud();
      const message = err instanceof Error ? err.message : String(err);
      traced({ error: message }, false);
      trackTool(fn.name, false, { ms: performance.now() - startedAt, error: message });
      emitError('function', `${fn.name}(): ${message}`, 'error');
      sfxCommandResult(fn.name, 'failed');
      endActivity(false);
      return withRecovery(fn.name, { error: message });
    } finally {
      stopWaitLoop();
    }
  };
}

function dispatchTranscript(role: 'user' | 'jarvis', text: string): void {
  if (!text?.trim()) return;
  if (role === 'user') { traceHeard(text); noteUserTurn(text); }
  else traceSaid(text);
  // Kept on this computer so the next session picks up where this one left off.
  if (!text.startsWith(COMPUTER_USE_NOTE_PREFIX)) logTurn(getMemoryAccountId(), role, text);
  window.dispatchEvent(new CustomEvent('jarvis:transcript', { detail: { role, text } }));
}

/**
 * Values handed to the agent at session start and referenced as {{...}} in its
 * system prompt. Pre-loading the memory digest here means Jarvis opens the
 * conversation already knowing the user instead of having to call `recall`
 * before it can say anything useful.
 *
 * Every key must have a matching placeholder configured on the agent, otherwise
 * an unresolved variable fails the session.
 */
function localTimeWithOffset(): string {
  const now = new Date();
  const minutes = -now.getTimezoneOffset();
  const sign = minutes >= 0 ? '+' : '-';
  const pad = (value: number) => String(Math.floor(Math.abs(value))).padStart(2, '0');
  const offset = `${sign}${pad(minutes / 60)}:${pad(minutes % 60)}`;
  return `${now.toLocaleString()} (UTC${offset}, ${Intl.DateTimeFormat().resolvedOptions().timeZone})`;
}

async function buildSessionVariables(): Promise<Record<string, string>> {
  const accountId = getMemoryAccountId();
  let memory = '(nothing remembered yet)';
  try {
    const res = await fetch(`/api/memory?accountId=${encodeURIComponent(accountId)}&limit=30`, {
      cache: 'no-store',
    });
    if (res.ok) {
      const data = await res.json() as { digest?: string; total?: number };
      if (data.digest?.trim()) memory = data.digest.trim();
    }
  } catch {
    // A missing memory store must never block the voice session.
  }
  // The files he keeps are named here, not opened: he reads one when it is asked about.
  const kept = await memoryFilesDigest();
  if (kept) memory = `${memory}\n\n${kept}`;

  // The automations go in the prompt rather than a contextual update so the
  // trigger phrases are in front of the model on every single turn.
  let automations = '(none saved — never call run_automation)';
  try {
    const account = await fetchAutomations();
    automations = automationPromptList(account.automations);
  } catch {
    // Same rule as memory: never block the session over this.
  }

  let connectedSkills = 'The connected-app list could not be loaded for this call. Call the email, calendar, or list_app_skills tools anyway; they report the live state.';
  try {
    const res = await fetch('/api/integrations/voice', { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json() as { brief?: string };
      if (data.brief?.trim()) connectedSkills = data.brief.trim();
    }
  } catch {
    // The session still starts. The fallback tells Jarvis not to invent account access.
  }

  let savedWidgets = '(none yet)';
  try {
    savedWidgets = savedWidgetBrief();
  } catch {
    // Never block the session over this.
  }

  return {
    saved_widgets: savedWidgets,
    jarvis_account: accountId,
    jarvis_memory: memory,
    jarvis_automations: automations,
    jarvis_local_time: localTimeWithOffset(),
    connected_skills: connectedSkills,
  };
}

/**
 * Only used by a development build talking to an account server that does not
 * have the local-voice route yet. The real persona lives on the server; this
 * stands in for it so the local voice can be exercised before the site is
 * deployed. A packaged app never uses it: it falls back to the cloud voice.
 */
function localVoiceDevPrompt(prompt: string, variables: Record<string, string>): string {
  const used = new Set<string>();
  const filled = prompt.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key: string) => {
    used.add(key);
    return variables[key] ?? '';
  });
  const extra = Object.entries(variables)
    .filter(([key, value]) => !used.has(key) && value.trim())
    .map(([key, value]) => `## ${key.replace(/_/g, ' ')}\n${value}`)
    .join('\n\n');
  const speechRules = isLocalOwnerMode()
    ? `\n\n# Spoken Voice Rules\n${THEIA_VOICE_SPEECH_RULES}`
    : '\n\nYou are speaking out loud, through a text-to-speech voice: write plain spoken sentences with no markdown, ' +
      'lists, emoji or code, and keep replies short and conversational. What the user says reaches you through speech ' +
      'recognition, so allow for small mistakes in the wording. Do not call navigate_to_page as part of a greeting or ' +
      'on your own initiative.';
  return filled + (extra ? `\n\n# Context for this conversation\n${extra}` : '') + speechRules;
}

/**
 * Jarvis's persona for a typed conversation. The voice's own instructions are
 * used when a voice session has run since the app opened (they come from the
 * account server, filled in), so the Jarvis who types is the Jarvis who talks.
 * Before that, it is the user's prompt (or the default one) with the same
 * memory, automations and connected apps filled in here.
 */
async function buildTextInstructions(settings: JarvisSettings): Promise<string> {
  const fromVoice = lastVoiceInstructions();
  if (fromVoice) return `${fromVoice}\n\nThe time is now ${localTimeWithOffset()}.`;
  const variables = await buildSessionVariables();
  const rawOwn = promptFor(settings);
  const own = isLocalOwnerMode() && rawOwn && isLegacyTheiaPrompt(rawOwn) ? undefined : rawOwn;
  const prompt = own
    ? (own.includes('{{connected_skills}}') ? own : `${own.trimEnd()}\n\n${CONNECTED_APPS_PROMPT}`)
    : `${DEFAULT_SETTINGS.initialPrompt}\n\n${CONNECTED_APPS_PROMPT}`;
  const used = new Set<string>();
  const filled = prompt.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key: string) => {
    used.add(key);
    return variables[key] ?? '';
  });
  const extra = Object.entries(variables)
    .filter(([key, value]) => !used.has(key) && value.trim())
    .map(([key, value]) => `## ${key.replace(/_/g, ' ')}\n${value}`)
    .join('\n\n');
  return filled + (extra ? `\n\n# Context for this conversation\n${extra}` : '');
}

const FFT_BARS = 64;
/**
 * Scripted lines are played back as plain mp3s, which land noticeably quieter
 * than the agent's own speech. An element's `volume` cannot exceed 1, so the
 * clip is amplified through a gain node instead.
 */
const SCRIPTED_LINE_GAIN = 2.4;
/** The greeting the user chose, under its current name or the one older versions saved it as. */
function firstMessageOf(settings: JarvisSettings): string {
  const configured = (settings.firstMessage ?? settings.elevenLabsFirstMessage ?? '').trim();
  if (configured) return configured;
  return isLocalOwnerMode() ? THEIA_GREETING : '';
}

const DEFAULT_SETTINGS: JarvisSettings = {
  apiMode: 'local',
  firstMessage: isLocalOwnerMode() ? THEIA_GREETING : '',
  voice: 'echo',
  initialPrompt: isLocalOwnerMode()
    ? getActiveTheiaDefaultPrompt()
    : 'You are Jarvis, a helpful AI assistant. You are always helpful, polite, and concise. Subtle British accent. Robotic. Emotionally controlled. Witty and a little bit poking fun at the user.',
  disabledFunctions: [],
  wakeWordEnabled: false,
  wakeWord: isLocalOwnerMode() ? 'Theia' : 'Jarvis',
  wakeWordSensitivity: 0.5,
  mind: isLocalOwnerMode() ? 'auto' : 'reasoning',
  theme: 'arc-reactor',
  grid: 'off',
  visualizer: 'frequency-ring',
  logo: 'logo',
  position: 'center',
  shellPathOverride: '',
  pythonPathOverride: '',
  disableIntroAnimation: false,
};

type DesktopPanelPosition = Exclude<JarvisSettings['position'], 'center'>;

/**
 * The reactor meters the agent track directly. LiveKit's hidden audio element
 * is a second player, and it often stays paused or at volume 0 — rings move,
 * speakers don't. This context plays that same track, so the two can't diverge.
 */
const agentStreams = new WeakSet<MediaStream>();
let speakerCtx: AudioContext | null = null;

function speakerContext(): AudioContext {
  if (!speakerCtx || speakerCtx.state === 'closed') speakerCtx = new AudioContext();
  return speakerCtx;
}

function playAgentTracks() {
  const ctx = speakerContext();
  void ctx.resume();
  document.querySelectorAll('audio').forEach((el) => {
    const stream = el.srcObject;
    if (!(stream instanceof MediaStream) || stream.getAudioTracks().length === 0) return;
    if (el.style.display !== 'none') return;
    if (!agentStreams.has(stream)) {
      try {
        const source = ctx.createMediaStreamSource(stream);
        source.connect(ctx.destination);
        agentStreams.add(stream);
        stream.getAudioTracks().forEach((track) => {
          track.addEventListener('ended', () => {
            try { source.disconnect(); } catch { /* already disconnected */ }
          }, { once: true });
        });
      } catch {
        el.muted = false;
        el.volume = 1;
        void el.play().catch(() => {});
        return;
      }
    }
    if (ctx.state === 'running') {
      // Our context is the speaker. Mute the element so it can't play a second copy.
      el.muted = true;
    } else {
      el.muted = false;
      el.volume = 1;
      void el.play().catch(() => {});
    }
  });
}

function isDesktopPanelPosition(value: unknown): value is DesktopPanelPosition {
  return (
    value === 'top-left' ||
    value === 'top-right' ||
    value === 'bottom-left' ||
    value === 'bottom-right'
  );
}

export function JarvisAssistant({ compact = false, roundDisplay = false, hideVisuals = false }: { compact?: boolean; roundDisplay?: boolean; hideVisuals?: boolean }) {
  const [status, setStatus] = useState<'idle' | 'listening' | 'active' | 'error'>('idle');
  const [lastError, setLastError] = useState<string | null>(null);
  const [errorReport, setErrorReport] = useState<VoiceErrorReport | null>(null);
  const [showErrorDetails, setShowErrorDetails] = useState(false);
  // A report finishes building asynchronously; a newer error or a fresh start
  // must win over one still in flight.
  const errorSeqRef = useRef(0);
  const access = useAccess();
  const voiceLocked = !voiceAllowed(access);

  function reportVoiceError(stage: VoiceStage, error: unknown, summary?: string) {
    const seq = ++errorSeqRef.current;
    setLastError(summary ?? (error instanceof Error ? error.message : String(error)));
    reportVoiceFailure(stage, error);
    setErrorReport(null);
    void buildVoiceErrorReport(stage, error).then((report) => {
      if (seq !== errorSeqRef.current) return;
      setErrorReport(report);
      // These layouts have no room for the status line, so the error would
      // otherwise go unseen.
      if (compact || roundDisplay) notify(report.title, `${report.stage}: ${report.message}`, 'error', 12000);
    });
  }

  function clearVoiceError() {
    errorSeqRef.current++;
    setLastError(null);
    setErrorReport(null);
    setShowErrorDetails(false);
  }

  const [micMuted, setMicMuted] = useState(false);
  const [turnGateState, setTurnGateState] = useState<VoiceTurnGateState | null>(null);
  const [dismissedIgnoredAt, setDismissedIgnoredAt] = useState<number>(0);
  /** Listening, thinking or speaking, read from what the voice session already knows (A114). */
  const [callPhase, setCallPhase] = useState<CallPhase>('listening');
  /** The cloud voice's part of that, kept up to date by its data channel. */
  const cloudSignalsRef = useRef<CallSignals>(emptySignals());
  /** Where the Jarvis core sits on screen while the page menu is open; null when closed. */
  const [orbitAnchor, setOrbitAnchor] = useState<DOMRect | null>(null);
  const coreRef = useRef<HTMLDivElement | null>(null);
  /** The part of the core that leans toward the pointer. */
  const tiltRef = useRef<HTMLDivElement | null>(null);
  const [audioLevel, setAudioLevel] = useState(0);
  const [fftData, setFftData] = useState<number[]>(new Array(FFT_BARS).fill(0));
  const statusRef = useRef(status);
  // Wake word guards: one start at a time, and a short cooldown after hanging up.
  const wakeStartingRef = useRef(false);
  const lastDisconnectAtRef = useRef(0);
  const micMutedRef = useRef(false);
  const voiceSessionRef = useRef<VoiceSessionHandle | null>(null);
  /** The handle of whichever call is open: the local voice, or the OpenAI Realtime backup. */
  const openaiSessionRef = useRef<VoiceSessionHandle | null>(null);
  /** Tokens the call (backup or local voice) reported since the last heartbeat, for cost tracking. */
  const openaiUsageRef = useRef({ input_tokens: 0, output_tokens: 0, cached_tokens: 0 });
  /** Hangs the OpenAI call up at its length limit. */
  const openaiCapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The call running on this computer, when the local voice is in use. Its handle
  // also sits in openaiSessionRef, which is what the rest of this component reads.
  const localVoiceRef = useRef<LocalVoiceSession | null>(null);
  /** What the voice engine is doing while it gets ready (installing, loading models); null once it can talk. */
  const [voiceSetup, setVoiceSetup] = useState<VoiceSetupState | null>(null);
  /** Bumped by every start and hang-up, so a start that was waiting on the engine knows it was overtaken. */
  const voiceSetupRunRef = useRef(0);
  /** Restarts of the Jarvis voice in a row after its helper stopped mid-call (A71). */
  const helperRestartsRef = useRef(0);
  const startRef = useRef<(currentSettings?: JarvisSettings, options?: { suppressGreeting?: boolean }) => Promise<void>>(async () => {});
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const scriptedAudioRef = useRef<HTMLAudioElement | null>(null);
  const scriptedCtxRef = useRef<AudioContext | null>(null);
  const scriptedFrameRef = useRef<number | null>(null);
  /** True while a scripted line is playing, so it owns the visualiser. */
  const scriptedPlayingRef = useRef(false);
  const localAudioStreamRef = useRef<MediaStream | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const animationFrameRef = useRef<number | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const [ring1Rotation, setRing1Rotation] = useState(0);
  const [ring2Rotation, setRing2Rotation] = useState(0);
  const [centerWidget, setCenterWidget] = useState<{ type: 'model'; path: string; name: string } | null>(null);
  const rotationFrameRef = useRef<number | null>(null);
  const lastTimeRef = useRef<number>(Date.now());
  const dataChannelRef = useRef<RTCDataChannel | null>(null);
  const peerConnectionRef = useRef<RTCPeerConnection | null>(null);
  /** Charges the account for each further minute of an open conversation. */
  const voiceMeterRef = useRef<ReturnType<typeof setInterval> | null>(null);
  /** Bumped whenever metering stops, so a run that outlived its call cannot restart the interval. */
  const voiceMeterRunRef = useRef(0);
  /** True only between a call connecting and it ending, however it ends. */
  const voiceLiveRef = useRef(false);
  // When true, an unexpected WebRTC drop will schedule an auto-reconnect.
  // Set false during intentional disconnect so we don't loop.
  const autoReconnectRef = useRef(false);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Timestamp (ms) when the current session became active. Used to block
  // automatic navigate_to_page calls in the first few seconds after a

  // Dynamic function state — starts unloaded; gates auto-start.
  const [dynamicState, setDynamicState] = useState<DynamicFunctionState>({
    allFunctions: FUNCTION_REGISTRY,
    mcpFunctions: [],
    skillFunctions: [],
    loaded: false,
    loadError: null,
  });
  const dynamicGetFunctionByNameRef = useRef<(name: string) => JarvisFunction | undefined>(getFunctionByName);

  // Read by effects and timers that outlive the render that made them.
  voiceSessionRef.current = openaiSessionRef.current;

  // Photo context state
  const [photos, setPhotos] = useState<PhotoEntry[]>([]);
  const photosRef = useRef<PhotoEntry[]>([]);
  // Files being dragged in: which of the two places the pointer is over, and where it is.
  const [dropZone, setDropZone] = useState<DropZone | null>(null);
  const [dropCount, setDropCount] = useState(1);
  const dropX = useMotionValue(0);
  const dropY = useMotionValue(0);
  // Files from memory that also have a card on the home screen.
  const [dashFiles, setDashFiles] = useState<MemoryFile[]>([]);
  /** Pictures in `photos` that are there because their file is on the dashboard, by file id. */
  const dashPhotoIds = useRef<Set<string>>(new Set());

  // Settings State
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab | undefined>(undefined);
  const [settings, setSettings] = useState<JarvisSettings>(DEFAULT_SETTINGS);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const assistant = useAssistant();
  const [restartTrigger, setRestartTrigger] = useState(0);
  const [mounted, setMounted] = useState(false);
  const desktopModeRef = useRef(false);
  const desktopPanelPositionRef = useRef<DesktopPanelPosition>('bottom-right');
  const normalPositionBeforeDesktopRef = useRef<JarvisSettings['position'] | null>(null);
  const settingsRef = useRef(settings);

  useEffect(() => {
    const open = (event: Event) => {
      const tab = (event as CustomEvent<{ tab?: SettingsTab }>).detail?.tab;
      setSettingsTab(tab);
      setIsSettingsOpen(true);
    };
    window.addEventListener('jarvis:open-settings', open);
    return () => window.removeEventListener('jarvis:open-settings', open);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => setMounted(true), 0);
    return () => window.clearTimeout(timer);
  }, []);

  // Install global error interceptors once so all console.error calls,
  // uncaught JS errors, and unhandled rejections stream to TerminalWidget.
  useEffect(() => {
    installErrorInterceptors();
    installResilientFetch();
    return startAletheiaActivityWatch();
  }, []);

  // Listen for open-model events — only show center widget when in round display mode
  useEffect(() => {
    const handler = (e: Event) => {
      if (!roundDisplay) return;
      const { path, name } = (e as CustomEvent<{ path: string; name: string }>).detail;
      setCenterWidget({ type: 'model', path, name });
    };
    window.addEventListener('jarvis:open-model', handler);
    return () => window.removeEventListener('jarvis:open-model', handler);
  }, [roundDisplay]);

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  useEffect(() => {
    micMutedRef.current = micMuted;
  }, [micMuted]);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  useEffect(() => {
    const unsubscribe = window.electron?.onDesktopOverlayClick?.(() => {
      sfx('click', 0.45);
      setMicrophoneMuted(!micMutedRef.current);
    });

    return () => unsubscribe?.();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Wake word detection — listen for "Jarvis" from main process
  useEffect(() => {
    if (!window.electron?.onHeyJarvis) return;

    const unsubscribe = window.electron.onHeyJarvis(() => {
      console.log('[WakeWord] "Jarvis" detected in renderer');

      // Don't re-trigger if already in a conversation
      if (statusRef.current === 'active' || statusRef.current === 'listening') {
        sfx('intro_sfx', 0.7);
        return;
      }
      // A start is already on its way (statusRef only catches up after render).
      if (wakeStartingRef.current) return;
      // Just hung up: ignore the echo of the call ending rather than reopening.
      if (Date.now() - lastDisconnectAtRef.current < WAKE_COOLDOWN_MS) {
        console.log('[WakeWord] Ignored — conversation just ended');
        return;
      }

      wakeStartingRef.current = true;
      void (async () => {
        try {
          // A speaker that heard the same "Jarvis" may already be answering.
          if (!(await claimWake())) {
            console.log('[WakeWord] A Jarvis Speaker is answering this one');
            return;
          }
          // Play the iconic boot sound
          sfx('intro_sfx', 0.7);
          if (micMutedRef.current) {
            setMicrophoneMuted(false);
          }
          await start(settingsRef.current);
          // Refused (signed out, out of minutes): free the speakers right away.
          if (statusRef.current === 'idle' || statusRef.current === 'error') reportConversation(false);
        } finally {
          wakeStartingRef.current = false;
        }
      })();
    });

    return () => {
      unsubscribe?.();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // While this computer is in a conversation the server knows, so a speaker
  // that hears the same "Jarvis" plays this one instead of starting another.
  const inConversation = status === 'active' || status === 'listening';
  // What Jarvis is doing right now (A114). Reads state the session already
  // holds a few times a second; no model or voice is asked for anything.
  useEffect(() => {
    if (status !== 'active') return;
    let shown = shownPhase();
    const read = () => {
      const seen = scriptedPlayingRef.current
        ? 'speaking'
        : phaseOf(localVoiceRef.current ? localVoiceRef.current.signals() : cloudSignalsRef.current);
      shown = settlePhase(shown, seen, performance.now());
      setCallPhase(shown.phase);
    };
    read();
    const timer = window.setInterval(read, 120);
    return () => {
      window.clearInterval(timer);
      setCallPhase('listening');
    };
  }, [status]);
  useEffect(() => {
    if (!inConversation) return;
    reportConversation(true);
    const beat = setInterval(() => reportConversation(true), 5_000);
    return () => {
      clearInterval(beat);
      reportConversation(false);
    };
  }, [inConversation]);

  // Wake word status updates
  useEffect(() => {
    if (!window.electron?.onHeyJarvisStatus) return;
    const unsub = window.electron.onHeyJarvisStatus((status) => {
      console.log('[WakeWord] Status:', status);
    });
    return () => unsub?.();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Wake word error reporting
  useEffect(() => {
    if (!window.electron?.onHeyJarvisError) return;
    const unsub = window.electron.onHeyJarvisError((error) => {
      console.error('[WakeWord] Error:', error);
      reportVoiceError('Wake word', error, `Wake word: ${error}`);
    });
    return () => unsub?.();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep Electron wake word service aligned with saved settings.
  useEffect(() => {
    if (!window.electron) return;
    window.electron.setWakeWordSensitivity?.(settings.wakeWordSensitivity ?? 0.5);
    // Before it starts, so the wake word opens the chosen microphone first time.
    window.electron.setWakeWordDevice?.(settings.micLabel || null);
    window.electron.setWakeWord?.(isLocalOwnerMode() ? (settings.wakeWord ?? 'Theia') : 'Jarvis');
    window.electron.setWakeWordEnabled?.(Boolean(settings.wakeWordEnabled));
  }, [settings.wakeWordEnabled, settings.wakeWord, settings.wakeWordSensitivity, settings.micLabel]);

  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{
        action?: 'enable' | 'disable' | 'move';
        position?: DesktopPanelPosition;
      }>).detail ?? {};
      const action = detail.action;
      const requestedPosition = isDesktopPanelPosition(detail.position)
        ? detail.position
        : undefined;

      if (!action) return;

      if (action === 'enable') {
        const position = requestedPosition ?? desktopPanelPositionRef.current;
        desktopPanelPositionRef.current = position;
        if (!desktopModeRef.current) {
          normalPositionBeforeDesktopRef.current = settings.position ?? 'center';
        }
        desktopModeRef.current = true;
        if (!window.electron?.isElectron) return;
        void window.electron.setDesktopMode({
          enabled: true,
          position,
          logo: settings.logo ?? 'logo',
          muted: micMutedRef.current,
        });
        return;
      }

      if (action === 'disable') {
        const savedNormalPosition = normalPositionBeforeDesktopRef.current;
        const restorePosition =
          savedNormalPosition && savedNormalPosition !== desktopPanelPositionRef.current
            ? savedNormalPosition
            : 'center';
        desktopModeRef.current = false;
        normalPositionBeforeDesktopRef.current = null;
        setSettings((prev) => {
          const updated = { ...prev, position: restorePosition };
          localStorage.setItem('jarvis_settings', JSON.stringify(updated));
          return updated;
        });
        if (!window.electron?.isElectron) return;
        void window.electron.setDesktopMode({ enabled: false });
        return;
      }

      const position = requestedPosition ?? desktopPanelPositionRef.current;
      desktopPanelPositionRef.current = position;
      if (!desktopModeRef.current) {
        setSettings((prev) => {
          const updated = { ...prev, position };
          localStorage.setItem('jarvis_settings', JSON.stringify(updated));
          return updated;
        });
      }
      if (!window.electron?.isElectron) return;
      void window.electron.moveDesktopPanel(position);
    };

    window.addEventListener('jarvis:desktop-mode', handler);
    return () => window.removeEventListener('jarvis:desktop-mode', handler);
  }, [settings.logo, settings.position]);

  // jarvis:self-disconnect — fired by jarvis_disconnect function tool
  useEffect(() => {
    const handler = () => {
      // Small delay so the function-call result can be sent over the data channel first
      setTimeout(() => disconnect(), 600);
    };
    window.addEventListener('jarvis:self-disconnect', handler);
    return () => window.removeEventListener('jarvis:self-disconnect', handler);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Status-change sound effects
  const prevStatusRef = useRef(status);
  useEffect(() => {
    const prev = prevStatusRef.current;
    prevStatusRef.current = status;
    if (prev === status) return;

    if (status === 'error')     sfx('glitch', 0.8);
    if (status === 'active' && prev !== 'active') sfx('connected', 0.8);
    if (status === 'idle' && prev !== 'idle' && prev !== 'error') sfx('power_down', 0.8);
  }, [status]);

  // The frame round the home screen shows the voice link as a shape.
  useEffect(() => { setHudFrameVoice(status); }, [status]);

  // Keep photosRef in sync so the Realtime API injection always sees the latest list
  useEffect(() => {
    photosRef.current = photos;
    injectPhotosIntoSession(photos);

    // Expose current photo context so local tool handlers can reuse on-screen images.
    (window as Window & {
      __jarvisPhotoContext?: { latestDataUrl?: string; photos: string[] };
    }).__jarvisPhotoContext = {
      latestDataUrl: photos.length > 0 ? photos[photos.length - 1].dataUrl : undefined,
      photos: photos.map((p) => p.dataUrl),
    };
  }, [photos]);

  // Compress a dropped image file to a JPEG data URL (max 1024px)
  function compressImage(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = reject;
      reader.onload = (e) => {
        const img = document.createElement('img');
        img.onerror = reject;
        img.onload = () => {
          const MAX = 1024;
          let w = img.width, h = img.height;
          if (w > MAX || h > MAX) {
            if (w > h) { h = Math.round(h * MAX / w); w = MAX; }
            else       { w = Math.round(w * MAX / h); h = MAX; }
          }
          const canvas = document.createElement('canvas');
          canvas.width = w; canvas.height = h;
          const ctx2d = canvas.getContext('2d')!;
          ctx2d.drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL('image/jpeg', 0.85));
        };
        img.src = e.target?.result as string;
      };
      reader.readAsDataURL(file);
    });
  }

  /** Words for the live conversation, whichever voice is carrying it. */
  function tellSession(text: string) {
    if (localVoiceRef.current) localVoiceRef.current.sendContextualUpdate(text);
    else openaiSessionRef.current?.sendContextualUpdate?.(text);
  }

  const refreshDashFiles = useCallback(async () => {
    try {
      const { files } = await listMemoryFiles();
      setDashFiles(files.filter((f) => f.onDashboard));
    } catch {
      // The cards are a view of memory; without it there is nothing to show.
    }
  }, []);

  useEffect(() => {
    void refreshDashFiles();
    window.addEventListener(MEMORY_FILES_CHANGED, refreshDashFiles);
    return () => window.removeEventListener(MEMORY_FILES_CHANGED, refreshDashFiles);
  }, [refreshDashFiles]);

  // Pictures on the dashboard are in front of Jarvis: he sees them without being asked to look.
  useEffect(() => {
    const wanted = new Map(dashFiles.filter((f) => f.kind === 'image').map((f) => [f.id, f]));
    const have = dashPhotoIds.current;
    const gone = [...have].filter((id) => !wanted.has(id));
    if (gone.length) {
      gone.forEach((id) => have.delete(id));
      setPhotos((prev) => prev.filter((p) => !gone.includes(p.id)));
    }
    for (const file of wanted.values()) {
      if (have.has(file.id)) continue;
      have.add(file.id);
      void (async () => {
        try {
          const blob = await (await fetch(fileUrl(file.id))).blob();
          const dataUrl = await compressImage(new File([blob], file.name, { type: file.mime }));
          if (!dashPhotoIds.current.has(file.id)) return;
          setPhotos((prev) => (prev.some((p) => p.id === file.id) ? prev : [...prev, { id: file.id, dataUrl, name: file.name }]));
        } catch {
          have.delete(file.id);
        }
      })();
    }
    // compressImage is a plain helper that reads nothing from this render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dashFiles]);

  // Jarvis asked to look at a picture that is in memory but not on screen.
  useEffect(() => {
    const onLook = (e: Event) => {
      const d = (e as CustomEvent<{ id: string; name: string; url?: string }>).detail;
      if (!d?.id) return;
      void (async () => {
        try {
          // A page of a scanned document comes with its own address; a picture file is fetched by its id.
          const res = await fetch(d.url ?? fileUrl(d.id));
          if (!res.ok) throw new Error(`could not be fetched (${res.status})`);
          const blob = await res.blob();
          const dataUrl = await compressImage(new File([blob], d.name, { type: blob.type || 'image/png' }));
          setPhotos((prev) => (prev.some((p) => p.id === d.id || p.id === `look-${d.id}`) ? prev : [...prev, { id: `look-${d.id}`, dataUrl, name: d.name }]));
        } catch (err) {
          console.error('Failed to bring a picture up from memory', err);
        }
      })();
    };
    window.addEventListener('jarvis:memory-look', onLook);
    return () => window.removeEventListener('jarvis:memory-look', onLook);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Dragged files only: text or a link dragged across the window is not ours. */
  const carriesFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');

  /** Off the home screen there is no dashboard to place a card on, so everything goes to memory. */
  const zoneAt = (x: number, y: number): DropZone => (compact || overCore(x, y) ? 'memory' : 'dashboard');

  function handleDragOver(e: DragEvent) {
    // Something on the page that takes files itself has already claimed this one.
    if (!carriesFiles(e) || e.defaultPrevented) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = 'copy';
    dropX.set(e.clientX);
    dropY.set(e.clientY);
    const zone = zoneAt(e.clientX, e.clientY);
    setDropZone((prev) => {
      if (prev !== zone) sfx(zone === 'memory' ? 'select' : 'tick', 0.35);
      return zone;
    });
    const n = e.dataTransfer!.items?.length || 1;
    setDropCount((prev) => (prev === n ? prev : n));
  }

  function handleDrop(e: DragEvent) {
    setDropZone(null);
    if (!carriesFiles(e) || e.defaultPrevented) return;
    e.preventDefault();
    // Asked for now, while the drop is being handled; a folder is read and packed afterwards.
    const taking = takeDropped(e.dataTransfer!);
    const count = e.dataTransfer!.items?.length || e.dataTransfer!.files.length;
    if (!count) return;
    const at = { x: e.clientX, y: e.clientY };
    const zone = zoneAt(at.x, at.y);
    if (zone === 'memory') {
      signalAbsorb(at.x, at.y, count);
      sfx('select_confirm', 0.7);
    } else {
      sfx('app_open', 0.6);
    }
    void (async () => {
      try {
        const { files, notes } = await taking;
        if (notes.length) notify('Folder kept as a zip', notes.join('\n').slice(0, 400), 'info', 9000);
        if (!files.length) return;
        const result = await addMemoryFiles(files, zone === 'dashboard' ? { onDashboard: true, x: at.x - 116, y: at.y - 90 } : undefined);
        if (result.refused.length) {
          notify(
            result.refused.length === 1 ? 'One file was not kept' : `${result.refused.length} files were not kept`,
            result.refused.map((r) => `${r.name}: ${r.reason}`).join('\n').slice(0, 400),
            'warn',
          );
        }
        if (result.files.length) {
          const names = result.files.map((f) => f.name).join(', ');
          tellSession(
            `The user just gave you ${result.files.length === 1 ? 'a file' : `${result.files.length} files`} to keep: ${names}. ` +
            (zone === 'dashboard' ? 'A card for each is on the dashboard too. ' : 'They are in memory only, not on the dashboard. ') +
            'Use memory_files to read or change them when asked.',
          );
        }
      } catch (err) {
        notify('That could not be kept', err instanceof Error ? err.message : String(err), 'error');
      }
    })();
  }

  // Listened for on the window, not on this component: the home screen's panels are drawn
  // outside it, and a file can be let go over any of them.
  const dragHandlers = useRef({ over: handleDragOver, drop: handleDrop });
  useEffect(() => { dragHandlers.current = { over: handleDragOver, drop: handleDrop }; });
  useEffect(() => {
    if (compact || roundDisplay) return;
    const over = (e: DragEvent) => dragHandlers.current.over(e);
    const drop = (e: DragEvent) => dragHandlers.current.drop(e);
    const leave = (e: DragEvent) => { if (!e.relatedTarget) setDropZone(null); };
    const end = () => setDropZone(null);
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    window.addEventListener('dragleave', leave);
    window.addEventListener('dragend', end);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('dragend', end);
      setDropZone(null);
    };
  }, [compact, roundDisplay]);

  /** Take a card off the dashboard. The file stays in memory. */
  function stowFile(file: MemoryFile, at: { x: number; y: number }, absorbed: boolean) {
    setDashFiles((prev) => prev.filter((f) => f.id !== file.id));
    if (absorbed) {
      signalAbsorb(at.x, at.y, 1);
      sfx('select_confirm', 0.7);
    } else {
      sfx('app_close', 0.5);
    }
    patchMemoryFile(file.id, { onDashboard: false, pos: null }).catch(() => void refreshDashFiles());
  }

  function openInMemory(file: MemoryFile) {
    try { sessionStorage.setItem('jarvis_memory_open', file.id); } catch { /* opens the page without a selection */ }
    window.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { page: 'memory' } }));
  }

  function dismissPhoto(id: string) {
    setPhotos(prev => prev.filter(p => p.id !== id));
  }

  // Send current photos as a conversation item so Jarvis has them in context.
  // Called whenever the photo list changes (if session is live) and on session open.
  function injectPhotosIntoSession(currentPhotos: PhotoEntry[]) {
    if (currentPhotos.length === 0) return;

    // Local voice path: the model behind it can see images, so they go along.
    if (localVoiceRef.current) {
      localVoiceRef.current.addUserContext(
        `The user currently has ${currentPhotos.length} image${currentPhotos.length > 1 ? 's' : ''} on screen. Reference them if they are relevant to the conversation.`,
        currentPhotos.map((p) => p.dataUrl),
      );
      return;
    }

    // OpenAI Realtime path
    const dc = dataChannelRef.current;
    if (!dc || dc.readyState !== 'open') return;

    const content: unknown[] = [
      {
        type: 'input_text',
        text: `The user currently has ${currentPhotos.length} image${currentPhotos.length > 1 ? 's' : ''} on screen. Reference them if they are relevant to the conversation.`,
      },
      ...currentPhotos.map(p => ({
        type: 'input_image',
        image_url: p.dataUrl,
      })),
    ];

    dc.send(JSON.stringify({
      type: 'conversation.item.create',
      item: { type: 'message', role: 'user', content },
    }));
  }

  /** Append plain text from a HUD paste into the realtime conversation so the model sees it. */
  function injectPastedHudTextIntoSession(rawText: string) {
    const trimmed = rawText.trim();
    if (!trimmed) return;

    // Local voice path
    if (localVoiceRef.current) {
      localVoiceRef.current.sendContextualUpdate(
        'The user pasted the following text onto the HUD (it also appears in a TEXT NOTE widget). Treat it as context for what they want to discuss:\n\n' + trimmed,
      );
      return;
    }

    // OpenAI Realtime path
    const dc = dataChannelRef.current;
    if (!dc || dc.readyState !== 'open') return;

    dc.send(
      JSON.stringify({
        type: 'conversation.item.create',
        item: {
          type: 'message',
          role: 'user',
          content: [
            {
              type: 'input_text',
              text:
                'The user pasted the following text onto the HUD (it also appears in a TEXT NOTE widget). Treat it as context for what they want to discuss:\n\n' +
                trimmed,
            },
          ],
        },
      })
    );
  }

  // Paste plain text outside inputs → open a TEXT NOTE and inject into realtime session
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest?.('input, textarea, [contenteditable="true"]')) return;

      const text = e.clipboardData?.getData('text/plain');
      const trimmed = text?.trim();
      if (!trimmed) return;

      e.preventDefault();
      window.dispatchEvent(
        new CustomEvent('jarvis:hud', {
          detail: { command: 'open', widget: 'text', text: trimmed },
        })
      );
      injectPastedHudTextIntoSession(trimmed);
    };

    document.addEventListener('paste', onPaste, true);
    return () => document.removeEventListener('paste', onPaste, true);
  }, []);

  // Apply the look + grid to <html> whenever settings change
  const themeSettingsRef = useRef(settings);
  useEffect(() => { themeSettingsRef.current = settings; });
  useEffect(() => {
    const html = document.documentElement;
    if (settings.grid && settings.grid !== 'off') {
      html.setAttribute('data-grid', settings.grid);
    } else {
      html.removeAttribute('data-grid');
    }
    applyTheme(html, themeAttributes(resolveLook(settings), settings.theme, settings.persona));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the fields that make up the look
  }, [settings.theme, settings.grid, settings.customAccent, settings.look, settings.persona]);

  // Settings previews a look on the live screen; when it closes, the saved one goes back on.
  useEffect(() => {
    const reapply = () => {
      const saved = themeSettingsRef.current;
      applyTheme(document.documentElement, themeAttributes(resolveLook(saved), saved.theme, saved.persona));
    };
    window.addEventListener(THEME_REAPPLY_EVENT, reapply);
    return () => window.removeEventListener(THEME_REAPPLY_EVENT, reapply);
  }, []);

  // Who the assistant is, for every part of the screen that names it.
  useEffect(() => {
    setAssistant(settings);
    document.title = isLocalOwnerMode() ? THEIA_TITLE : assistantName(settings);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the fields that make up the name
  }, [settings.persona, settings.assistantName]);

  // Open settings from the settings cog / command palette
  useEffect(() => {
    const handler = () => setIsSettingsOpen(true);
    window.addEventListener('jarvis:open-settings', handler);
    return () => window.removeEventListener('jarvis:open-settings', handler);
  }, []);

  // Announcements are handled after start/disconnect exist, so a scene can
  // wake Jarvis and put him back when the briefing is finished.

  /**
   * Play a scripted automation line.
   *
   * Nothing is muted here on purpose. The agent reaches this by calling
   * `run_automation` itself, so the tool call *is* its turn and there is no
   * competing sentence to talk over — the earlier version silenced the live
   * output instead, which only hid the tail of a reply Jarvis had already begun.
   *
   * The clip goes through Web Audio rather than straight out of the element: a
   * plain mp3 lands quieter than the agent's own speech and `volume` cannot go
   * above 1, and the same graph gives us the analyser the reactor visualiser
   * needs so a scripted line animates like any other reply.
   */
  useEffect(() => {
    const stopVisualizer = () => {
      scriptedPlayingRef.current = false;
      if (scriptedFrameRef.current) {
        cancelAnimationFrame(scriptedFrameRef.current);
        scriptedFrameRef.current = null;
      }
      setAudioLevel(0);
      setFftData(new Array(FFT_BARS).fill(0));
    };

    const runVisualizer = (analyser: AnalyserNode) => {
      const bins = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        if (!scriptedPlayingRef.current) return;
        analyser.getByteFrequencyData(bins);

        let sum = 0;
        for (let i = 0; i < bins.length; i++) sum += bins[i];
        const average = sum / bins.length;
        setAudioLevel(Math.min(Math.pow(Math.min(average / 128, 1), 0.6) * 1.5, 1));

        const usefulBins = Math.floor(bins.length / 2);
        const perBar = usefulBins / FFT_BARS;
        const bars: number[] = [];
        for (let i = 0; i < FFT_BARS; i++) {
          const start = Math.floor(i * perBar);
          const end = Math.floor((i + 1) * perBar);
          let barSum = 0;
          for (let j = start; j < end; j++) barSum += bins[j];
          const normalized = barSum / Math.max(1, end - start) / 255;
          bars.push(Math.min(Math.pow(normalized, 0.5) * 1.8, 1));
        }
        setFftData(bars);

        scriptedFrameRef.current = requestAnimationFrame(tick);
      };
      tick();
    };

    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ text?: string; audioUrl?: string | null }>).detail ?? {};
      const text = detail.text?.trim() ?? '';
      if (!text) return;

      dispatchTranscript('jarvis', text);

      const play = async (url: string, revoke: boolean) => {
        scriptedAudioRef.current?.pause();
        stopVisualizer();

        const audio = new Audio(url);
        scriptedAudioRef.current = audio;

        let analyser: AnalyserNode | null = null;
        try {
          const ctx = (scriptedCtxRef.current ??= new AudioContext());
          if (ctx.state === 'suspended') await ctx.resume();
          // Routing through a suspended context would play nothing at all, so
          // fall back to the bare element rather than risk a silent line.
          if (ctx.state !== 'running') throw new Error(`audio context is ${ctx.state}`);
          const gain = ctx.createGain();
          gain.gain.value = SCRIPTED_LINE_GAIN;
          analyser = ctx.createAnalyser();
          analyser.fftSize = 512;
          analyser.smoothingTimeConstant = 0.5;
          ctx.createMediaElementSource(audio).connect(gain);
          gain.connect(analyser);
          analyser.connect(ctx.destination);
        } catch (err) {
          // Without the graph it still plays, just at element volume.
          console.warn('[automation] no gain or visualiser for this line', err);
          analyser = null;
        }

        // Scenes that follow a scripted line wait for this.
        const ended = () => window.dispatchEvent(new CustomEvent('jarvis:scripted-reply-ended', { detail: { text } }));
        audio.onended = () => {
          if (revoke) URL.revokeObjectURL(url);
          stopVisualizer();
          ended();
        };
        audio.onerror = () => { stopVisualizer(); ended(); };

        await audio.play();
        if (analyser) {
          scriptedPlayingRef.current = true;
          runVisualizer(analyser);
        }
      };

      void (async () => {
        try {
          if (detail.audioUrl) {
            await play(detail.audioUrl, false);
            return;
          }
          const blob = await speakLineBlob(text);
          if (!blob) return;
          await play(URL.createObjectURL(blob), true);
        } catch (err) {
          console.warn('[automation] TTS could not play', err);
        }
      })();
    };
    window.addEventListener('jarvis:scripted-reply', handler);
    return () => {
      window.removeEventListener('jarvis:scripted-reply', handler);
      stopVisualizer();
    };
    // Mounted once. `useConversation()` hands back a fresh object every render,
    // so depending on it re-ran this effect constantly — and the cleanup then
    // cancelled the animation frame that the loop's own setState had scheduled,
    // which is why the visualiser froze after a single frame.
  }, []);

  /**
   * Background information for the live agent, e.g. an automation list that
   * changed mid-conversation.
   *
   * Deliberately not gated on the session's status. This effect's closure is
   * built at render time, and `onConnect` fires before React has re-rendered
   * with status 'connected' — so a check here threw away the very update sent on
   * connect. Sending and catching is the honest test of whether the socket is up.
   */
  // Spoken once the background computer-use task actually finishes. Waiting out
  // whatever Jarvis is already saying keeps "it's done" from landing on top of
  // "I'm doing it".
  useEffect(() => {
    let disposed = false;
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ note?: string; owner?: { conversation: string | null } }>).detail;
      const note = detail?.note?.trim();
      if (!note) return;
      // A job started from a typed message reports into that conversation, not aloud.
      if (routeNoteToText(note, detail?.owner)) return;
      void (async () => {
        const started = Date.now();
        let quietSince = 0;
        while (!disposed && Date.now() - started < 12_000) {
          const vol = voiceSessionRef.current?.getOutputVolume() ?? 0;
          const now = Date.now();
          if (vol < 0.02) {
            if (!quietSince) quietSince = now;
            // The opening line can take a couple of seconds to start. A fast
            // task must not announce "done" over the top of "I'm doing it".
            if (now - quietSince > 700 && now - started > 2500) break;
          } else {
            quietSince = 0;
          }
          await new Promise((resolve) => window.setTimeout(resolve, 200));
        }
        if (disposed) return;
        // No call open: keep it for the next one instead of dropping it.
        if (voiceSessionRef.current?.status !== 'connected') { holdNote(note, detail?.owner); return; }
        try {
          traceNote(note, 'prompt');
          voiceSessionRef.current.sendUserMessage(note);
        } catch {
          // The call closed while the task was running: same as no call.
          holdNote(note, detail?.owner);
        }
      })();
    };
    window.addEventListener('jarvis:computer-use-done', handler);
    return () => {
      disposed = true;
      window.removeEventListener('jarvis:computer-use-done', handler);
    };
  }, []);

  useEffect(() => {
    const handler = (e: Event) => {
      const text = (e as CustomEvent<{ text?: string }>).detail?.text?.trim();
      if (!text) return;
      try {
        traceNote(text, 'context');
        openaiSessionRef.current?.sendContextualUpdate?.(text);
      } catch {
        /* no live session — the list also rides in the system prompt */
      }
    };
    window.addEventListener('jarvis:agent-context', handler);
    return () => window.removeEventListener('jarvis:agent-context', handler);
  }, []);

  // Theme change by voice (set_theme tool) — persist like a settings save
  useEffect(() => {
    const handler = (e: Event) => {
      const theme = (e as CustomEvent<{ theme?: JarvisSettings['theme'] }>).detail?.theme;
      if (!isPresetId(theme)) return;
      setSettings((prev) => {
        // A look chosen by name is that look as designed, without earlier adjustments.
        const updated = { ...prev, theme, look: undefined };
        const serialised = JSON.stringify(updated);
        localStorage.setItem('jarvis_settings', serialised);
        void saveServerSettings({ jarvis_settings: serialised });
        return updated;
      });
    };
    window.addEventListener(SET_THEME_EVENT, handler);
    return () => window.removeEventListener(SET_THEME_EVENT, handler);
  }, []);

  // Persona change by voice (set_persona tool): the name, look and manner together
  useEffect(() => {
    const handler = (e: Event) => {
      const persona = (e as CustomEvent<{ persona?: string }>).detail?.persona;
      if (!isPersonaId(persona)) return;
      setSettings((prev) => {
        const updated = { ...prev, ...(personaPatch(prev, persona) as Partial<JarvisSettings>) };
        const serialised = JSON.stringify(updated);
        localStorage.setItem('jarvis_settings', serialised);
        void saveServerSettings({ jarvis_settings: serialised });
        return updated;
      });
    };
    window.addEventListener(SET_PERSONA_EVENT, handler);
    return () => window.removeEventListener(SET_PERSONA_EVENT, handler);
  }, []);

  // Wake word switched on the last first-run screen during a replay: this
  // component is already mounted then and holds its own copy of the settings.
  // (On a real first run it mounts afterwards and reads the saved choice.)
  useEffect(() => {
    const handler = (e: Event) => {
      const enabled = (e as CustomEvent<WakeWordChoiceDetail>).detail?.enabled;
      if (typeof enabled !== 'boolean') return;
      setSettings((prev) => {
        if (Boolean(prev.wakeWordEnabled) === enabled) return prev;
        const updated = { ...prev, wakeWordEnabled: enabled };
        const serialised = JSON.stringify(updated);
        localStorage.setItem('jarvis_settings', serialised);
        void saveServerSettings({ jarvis_settings: serialised });
        return updated;
      });
    };
    window.addEventListener(WAKE_WORD_CHOICE_EVENT, handler);
    return () => window.removeEventListener(WAKE_WORD_CHOICE_EVENT, handler);
  }, []);

  // Load settings — merge permanent server store with localStorage so neither wipes user preferences
  useEffect(() => {
    const timer = window.setTimeout(() => {
      loadServerSettings().then((serverSettings) => {
        const serverRaw = serverSettings.jarvis_settings;
        const localRaw  = localStorage.getItem('jarvis_settings');
        if (!serverRaw && !localRaw) return;

        try {
          const parseSafe = (rawValue: string | null | undefined) => {
            if (!rawValue) return {} as Partial<JarvisSettings>;
            const { enabledFunctions: _retired, ...rest } = JSON.parse(rawValue) as Partial<JarvisSettings> & {
              enabledFunctions?: unknown;
            };
            void _retired;
            return rest;
          };

          const localParsed = parseSafe(localRaw);
          const serverParsed = parseSafe(serverRaw);
          const mergedRaw: Partial<JarvisSettings> = { ...localParsed, ...serverParsed };

          const ownerUpgradePrompt =
            isLocalOwnerMode() &&
            (isLegacyTheiaPrompt(mergedRaw.initialPrompt) || isStockPrompt(mergedRaw.initialPrompt));
          const nextSettings: JarvisSettings = {
            ...DEFAULT_SETTINGS,
            ...mergedRaw,
            ...(ownerUpgradePrompt ? { initialPrompt: getActiveTheiaDefaultPrompt() } : {}),
            disabledFunctions: Array.isArray(mergedRaw.disabledFunctions) ? mergedRaw.disabledFunctions : [],
            apiMode: 'local',
          };
          settingsRef.current = nextSettings;
          setSettings(nextSettings);

          const serialised = JSON.stringify(nextSettings);
          if (!localRaw || ownerUpgradePrompt || !serverRaw) {
            localStorage.setItem('jarvis_settings', serialised);
          }
          if (!serverRaw || ownerUpgradePrompt) {
            void saveServerSettings({ jarvis_settings: serialised });
          }
        } catch (e) {
          console.error('Failed to parse settings', e);
        }
      }).catch((e) => {
        console.error('Failed to load server settings', e);
      }).finally(() => {
        setSettingsLoaded(true);
      });
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  // Load dynamic functions (MCP + Skills) on mount — runs before auto-start.
  useEffect(() => {
    loadDynamicFunctions().then((state) => {
      setDynamicState(state);
      dynamicGetFunctionByNameRef.current = createGetFunctionByName(state.allFunctions);
    });
  }, []);

  useEffect(() => {
    setDisabledAbilities(settings.disabledFunctions);
  }, [settings.disabledFunctions]);

  // The mini core in the corner measures across the whole screen, so it turns
  // gradually toward the pointer instead of sitting at full tilt.
  useCoreTilt(tiltRef, !roundDisplay, compact ? 1 : 0.5);

  // Settings → Appearance → Particle effects
  useEffect(() => { fxSetEnabled(!settings.disableParticles); }, [settings.disableParticles]);
  useEffect(() => { setHudFrameEnabled(!settings.disableHudFrame); }, [settings.disableHudFrame]);

  // Settings → Appearance → Bold visuals: the whole window is scaled up a
  // little (so text and widgets grow together), and the decorations that would
  // otherwise stay hair-thin get thicker and brighter through data-visual in
  // globals.css. The round display has its own fixed layout and is left alone.
  useEffect(() => {
    if (roundDisplay) return;
    const bold = !!settings.boldVisuals;
    const html = document.documentElement;
    if (bold) html.setAttribute('data-visual', 'bold');
    else html.removeAttribute('data-visual');
    fxSetIntensity(bold ? 1.7 : 1);
    window.electron?.setZoom?.(bold ? 1.12 : 1);
  }, [settings.boldVisuals, roundDisplay]);

  // Continuous rotation for the Classic Rings images. The Voice Core draws
  // itself on a canvas, so it does not need the component re-rendered per frame.
  useEffect(() => {
    if (settings.visualizer !== 'classic-rings') return;
    lastTimeRef.current = Date.now();
    const rotate = () => {
      const now = Date.now();
      // Capped so the rings carry on from where they were after the window was out of sight.
      const delta = Math.min(0.1, (now - lastTimeRef.current) / 1000);
      lastTimeRef.current = now;

      setRing1Rotation((prev) => (prev + 40 * delta) % 360);
      setRing2Rotation((prev) => (prev - 20 * delta) % 360);
    };
    // Each turn re-renders this component, so while idle the rings step about
    // 20 times a second, and not at all while the window is hidden or minimised (A77).
    return pacedLoop(rotate, () => statusRef.current === 'idle');
  }, [settings.visualizer]);

  // Audio level monitoring with FFT
  useEffect(() => {
    if (status !== 'active') {
      const resetTimer = window.setTimeout(() => {
        setAudioLevel(0);
        setFftData(new Array(FFT_BARS).fill(0));
      }, 0);
      if (animationFrameRef.current) {
        cancelAnimationFrame(animationFrameRef.current);
        animationFrameRef.current = null;
      }
      if (audioContextRef.current) {
        audioContextRef.current.close();
        audioContextRef.current = null;
      }
      return () => window.clearTimeout(resetTimer);
    }

    const checkStream = setInterval(() => {
      if (remoteStreamRef.current && statusRef.current === 'active') {
        clearInterval(checkStream);
        setupAudioAnalyzer();
      }
    }, 100);

    function setupAudioAnalyzer() {
      if (!remoteStreamRef.current) return;

      try {
        const audioContext = new AudioContext();
        audioContextRef.current = audioContext;
        
        const source = audioContext.createMediaStreamSource(remoteStreamRef.current);
        const analyser = audioContext.createAnalyser();
        analyser.fftSize = 512;
        analyser.smoothingTimeConstant = 0.5;
        
        source.connect(analyser);
        analyserRef.current = analyser;

        const dataArray = new Uint8Array(analyser.frequencyBinCount);

        const updateLevel = () => {
          if (analyserRef.current && statusRef.current === 'active') {
            analyserRef.current.getByteFrequencyData(dataArray);
            
            let sum = 0;
            for (let i = 0; i < dataArray.length; i++) {
              sum += dataArray[i];
            }
            const average = sum / dataArray.length;
            
            let normalizedVolume = Math.min(average / 128, 1);
            normalizedVolume = Math.pow(normalizedVolume, 0.6) * 1.5;
            setAudioLevel(Math.min(normalizedVolume, 1));
            
            const barData: number[] = [];
            const usefulBins = Math.floor(dataArray.length / 2);
            const samplesPerBar = usefulBins / FFT_BARS;
            
            for (let i = 0; i < FFT_BARS; i++) {
              let barSum = 0;
              const startIdx = Math.floor(i * samplesPerBar);
              const endIdx = Math.floor((i + 1) * samplesPerBar);
              
              for (let j = startIdx; j < endIdx; j++) {
                barSum += dataArray[j];
              }
              const normalized = (barSum / (endIdx - startIdx)) / 255;
              const scaled = Math.pow(normalized, 0.5) * 1.8;
              barData.push(Math.min(scaled, 1));
            }
            setFftData(barData);
            
            animationFrameRef.current = requestAnimationFrame(updateLevel);
          }
        };

        updateLevel();
      } catch (error) {
        console.error('Failed to setup audio analyzer:', error);
      }
    }

    return () => {
      clearInterval(checkStream);
      if (animationFrameRef.current) {
        cancelAnimationFrame(animationFrameRef.current);
        animationFrameRef.current = null;
      }
      if (audioContextRef.current) {
        audioContextRef.current.close();
        audioContextRef.current = null;
      }
    };
  }, [status]);

  // Voice is bought per minute through the Jarvis account. The local voice runs it
  // normally; when the account server says so, startOpenAI() runs the call on
  // OpenAI Realtime instead, with the handshake done server-side so no OpenAI
  // key is ever on this machine.

  function stopVoiceMetering() {
    // Metering stops exactly when a call does, so this is also where the call's
    // report is closed. A no-op when no call was open.
    voiceCallEnded();
    voiceMeterRunRef.current += 1;
    if (voiceMeterRef.current) {
      clearInterval(voiceMeterRef.current);
      voiceMeterRef.current = null;
    }
  }

  /**
   * Buys the first minute of a conversation, then one a minute after that.
   *
   * Minting a token no longer costs anything, because a token is not yet a call —
   * handshakes fail and microphones get refused, and charging at that point billed
   * a minute for conversations that never happened. So the first minute is bought
   * here, once the call is genuinely up. The rest follow on the interval, or a
   * single purchased minute would cover an afternoon. A refusal means the account
   * has run out, which ends the call rather than letting it run unpaid.
   */
  async function startVoiceMetering() {
    stopVoiceMetering();
    const run = voiceMeterRunRef.current;

    // Only reached once a call is genuinely connected, on either provider.
    const local = localVoiceRef.current;
    voiceCallStarted(local ? 'local' : 'openai', local ? {
      inputLevel: () => local.getInputLevel(),
      micStats: () => local.getMicStats(),
      detail: () => local.getDiagnostics(),
      micChosen: Boolean(settingsRef.current.micDeviceId || settingsRef.current.micLabel),
    } : undefined);

    let warnedLastMinute = false;
    let ticks = 0;

    // The SDK's own status lags a render behind onConnect, so the first minute
    // relies on voiceLiveRef and later ones also ask the SDK.
    const callIsLive = () =>
      run === voiceMeterRunRef.current &&
      voiceLiveRef.current &&
      (ticks === 0 || voiceSessionRef.current?.status === 'connected');

    const buyAMinute = async () => {
      if (!callIsLive()) {
        if (run === voiceMeterRunRef.current) stopVoiceMetering();
        return false;
      }
      ticks += 1;
      let conversationId: string | undefined;
      try { conversationId = voiceSessionRef.current?.getId() || undefined; } catch { /* not connected yet */ }
      // Report what the call used since the last heartbeat so the server can
      // track spend against the shared key (it never records less than a floor).
      // The backup voice counts its own replies; the local voice counts what
      // each model call's reply stream ended with (A68).
      const usage = openaiSessionRef.current ? { ...openaiUsageRef.current } : undefined;
      const beat = await sendVoiceHeartbeat(1, conversationId, usage);
      if (beat?.ok && usage) settleUsage(openaiUsageRef.current, usage);
      if (beat?.ok) {
        applyVoiceCredits(beat.data);
        const body = beat.data as { trial?: boolean; credits?: { remaining?: number | null } } | null;
        const remaining = body?.credits?.remaining;
        if (body?.trial && typeof remaining === 'number' && remaining <= 1 && !warnedLastMinute) {
          warnedLastMinute = true;
          notify('1 free minute left', 'Choose a plan to keep talking once your free minutes run out.', 'warn', 10000);
        }
        return true;
      }
      if (!beat) return true;

      console.warn('[voice] Heartbeat refused, ending the conversation:', beat.status, beat.error);
      // Hang up first: every second after a refusal is talk nobody paid for.
      disconnect();
      // The paywall and account cards explain themselves; anything else gets a toast.
      if (!handleRefusal(beat, { autoOpen: true })) {
        const message = beat.error ?? 'Your voice minutes could not be confirmed.';
        setLastError(message);
        notifyError('Voice ended', message, { service: 'the voice service', level: 'warn' });
      }
      return false;
    };

    if (!(await buyAMinute())) return;
    // The call can end, or another call can start metering, while that request
    // is in flight. Either way this run is over and must not leave an interval
    // behind: nothing would ever clear it.
    if (run !== voiceMeterRunRef.current || !voiceLiveRef.current) return;

    voiceMeterRef.current = setInterval(buyAMinute, 60_000);
  }

  /**
   * The backup voice, for a computer the local voice engine cannot run on (and
   * for a browser on the LAN, which has no engine beside it). It is OpenAI
   * Realtime, bought through the signed-in account like everything else.
   */
  async function startBackup(currentSettings = settings, options?: { suppressGreeting?: boolean }) {
    // The paywall or account card is already on screen.
    if (!voiceAllowed()) {
      setStatus('idle');
      return;
    }
    if (peerConnectionRef.current) {
      peerConnectionRef.current.close();
      peerConnectionRef.current = null;
    }
    if (dataChannelRef.current) {
      dataChannelRef.current.close();
      dataChannelRef.current = null;
    }
    if (remoteStreamRef.current) {
      remoteStreamRef.current.getTracks().forEach(t => t.stop());
      remoteStreamRef.current = null;
    }
    if (localAudioStreamRef.current) {
      localAudioStreamRef.current.getTracks().forEach(t => t.stop());
      localAudioStreamRef.current = null;
    }
    setStatus('listening');
    clearVoiceError();
    // Release the wake-word microphone before the call opens it.
    window.electron?.setWakeWordMicInUse?.(true);
    await startOpenAI(currentSettings, options);
  }

  /**
   * The OpenAI Realtime backup.
   *
   * The account server chose this provider and does the handshake: this sends
   * it a WebRTC offer and gets back an answer for one call plus the call's id.
   * No OpenAI credential is ever on this machine. Billing is the same as
   * the local voice — the first minute once the call is up, then one a minute — and
   * the server can hang the call up itself if the account runs out.
   */
  async function startOpenAI(
    currentSettings: JarvisSettings,
    options: { suppressGreeting?: boolean } | undefined,
  ) {
    let stage: VoiceStage = 'Opening microphone';
    let pc: RTCPeerConnection | null = null;
    try {
      // The desktop app asks for the microphone here, when a call starts, not at launch.
      await ensureMicAccess();
      const { stream } = await openMicrophone(
        { deviceId: currentSettings.micDeviceId, label: currentSettings.micLabel },
        { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: false },
      );
      localAudioStreamRef.current = stream;
      stream.getAudioTracks().forEach((track) => { track.enabled = !micMutedRef.current; });

      pc = new RTCPeerConnection();
      peerConnectionRef.current = pc;
      stream.getTracks().forEach((track) => pc!.addTrack(track, stream));
      const dc = pc.createDataChannel('oai-events');
      dataChannelRef.current = dc;

      pc.ontrack = (ev) => {
        const [remoteStream] = ev.streams;
        remoteStreamRef.current = remoteStream;
        const audio = remoteAudioRef.current;
        if (audio) {
          audio.srcObject = remoteStream;
          audio.play().catch((e) => console.error('Audio play failed', e));
        }
      };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const sdp = pc.localDescription?.sdp;
      if (!sdp) throw new Error('Could not create the voice connection offer.');

      stage = 'Connecting to voice service';

      const allFunctions = dynamicState.loaded ? dynamicState.allFunctions : FUNCTION_REGISTRY;
      const tools = allFunctions.filter((fn) => !fn.automationOnly && !isAbilityDisabled(fn.name)).map((fn) => fn.tool);
      const localPrompt = promptFor(currentSettings);
      const prompt = localPrompt
        ? (localPrompt.includes('{{connected_skills}}') ? localPrompt : `${localPrompt.trimEnd()}\n\n${CONNECTED_APPS_PROMPT}`)
        : undefined;

      const connected = await connectOpenAIVoice({
        sdp,
        tools,
        variables: await buildSessionVariables(),
        ...(prompt ? { prompt } : {}),
      });
      if (peerConnectionRef.current !== pc) return; // hung up while connecting
      if (!connected.ok) {
        pc.close();
        peerConnectionRef.current = null;
        dataChannelRef.current = null;
        stream.getTracks().forEach((t) => t.stop());
        localAudioStreamRef.current = null;
        window.electron?.setWakeWordMicInUse?.(false);
        if (handleRefusal(connected, { autoOpen: true })) {
          setStatus('idle');
          clearVoiceError();
          return;
        }
        setStatus('error');
        reportVoiceError(stage, connected.error ?? 'The backup voice service could not start a call.');
        return;
      }

      const data = connected.data as {
        sdp?: string;
        call_id?: string;
        greeting?: string | null;
        max_call_minutes?: number;
      } | null;
      if (!data?.sdp || !data.call_id) throw new Error('The account server did not return a voice connection.');
      const callId = data.call_id;
      await pc.setRemoteDescription({ type: 'answer', sdp: data.sdp });

      const send = (event: unknown) => {
        if (dc.readyState === 'open') dc.send(JSON.stringify(event));
      };

      /*
       * The Realtime API allows one response at a time. When the model asks for
       * several tools in one reply ("open Safari and Music"), each result used to
       * send its own response.create while the first was still running, so all
       * but one were rejected with conversation_already_has_active_response and
       * the model went on without seeing every result. Now tool calls run one
       * after another, and a single response.create goes out once the model's
       * turn has finished and every result is in.
       */
      let activeResponse = false;
      let pendingCalls = 0;
      let wantResponse = false;
      let callChain: Promise<void> = Promise.resolve();
      /*
       * Scripted cues. When what the user said is one of their automations, the
       * recorded line is played by the app and the model has nothing to add.
       * This voice answers by itself the moment the user stops, so for a short
       * while after a cue its reply is cancelled, its audio is held silent, and
       * any tool it reaches for (run_automation, usually) is answered without
       * being run. Without this the model talks over the recording.
       */
      const CUE_QUIET_MS = 3500;
      let cueQuietUntil = 0;
      const inCue = () => Date.now() < cueQuietUntil;
      const callOffModel = () => {
        cueQuietUntil = Date.now() + CUE_QUIET_MS;
        wantResponse = false;
        const audio = remoteAudioRef.current;
        if (audio) audio.muted = true;
        if (activeResponse) send({ type: 'response.cancel' });
        send({ type: 'output_audio_buffer.clear' });
        window.setTimeout(() => {
          if (!inCue() && remoteAudioRef.current) remoteAudioRef.current.muted = false;
        }, CUE_QUIET_MS + 50);
      };

      const requestResponse = () => {
        if (inCue()) return;
        wantResponse = true;
        if (activeResponse || pendingCalls > 0) return;
        wantResponse = false;
        activeResponse = true;
        send({ type: 'response.create' });
      };

      // Output level for the visualiser and the "has he finished speaking" checks.
      let analyser: AnalyserNode | null = null;
      const levels = new Uint8Array(256);
      const outputVolume = () => {
        if (!analyser && remoteStreamRef.current) {
          try {
            const ctx = speakerContext();
            analyser = ctx.createAnalyser();
            analyser.fftSize = 512;
            ctx.createMediaStreamSource(remoteStreamRef.current).connect(analyser);
          } catch { analyser = null; }
        }
        if (!analyser) return 0;
        analyser.getByteFrequencyData(levels);
        let sum = 0;
        for (let i = 0; i < levels.length; i++) sum += levels[i];
        return Math.min(1, sum / levels.length / 128);
      };

      const handle: VoiceSessionHandle = {
        status: 'connecting',
        getId: () => callId,
        getOutputVolume: outputVolume,
        sendUserMessage: (text: string, _opts?: { mode?: 'text' | 'voice'; images?: string[] }) => {
          send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
          requestResponse();
        },
        sendContextualUpdate: (text: string) => {
          send({ type: 'conversation.item.create', item: { type: 'message', role: 'system', content: [{ type: 'input_text', text }] } });
        },
      };
      openaiSessionRef.current = handle;
      voiceSessionRef.current = handle;
      openaiUsageRef.current = { input_tokens: 0, output_tokens: 0, cached_tokens: 0 };

      const endedByService = (why: string) => {
        if (openaiSessionRef.current !== handle) return;
        console.log('[voice] OpenAI call ended:', why);
        disconnect();
      };
      pc.onconnectionstatechange = () => {
        const state = pc?.connectionState;
        if (state === 'failed' || state === 'closed' || state === 'disconnected') endedByService(`connection ${state}`);
      };
      dc.onclose = () => endedByService('data channel closed');

      let sessionStartedAt = 0;
      dc.onopen = () => {
        handle.status = 'connected';
        sessionStartedAt = Date.now();
        voiceLiveRef.current = true;
        cloudSignalsRef.current = emptySignals();
        setStatus('active');
        window.dispatchEvent(new CustomEvent('jarvis:voice-connected'));
        if (photosRef.current.length > 0) injectPhotosIntoSession(photosRef.current);
        setTraceVia('Cloud backup voice');
        traceVoice('Connected to the cloud backup voice', 'ok');
        if (!options?.suppressGreeting) {
          const greeting = data.greeting?.trim() || firstMessageOf(currentSettings);
          activeResponse = true;
          send({
            type: 'response.create',
            response: greeting
              ? { instructions: `Greet the user by saying exactly: "${greeting.replace(/"/g, "'")}"` }
              : { instructions: 'Greet the user briefly, in character.' },
          });
        }
        // The server enforces the limit too; this ends it gracefully first.
        const capMinutes = Math.max(1, Math.min(20, Number(data.max_call_minutes) || 15));
        openaiCapTimerRef.current = setTimeout(() => {
          if (openaiSessionRef.current !== handle) return;
          notify('Voice call ended', `Calls on the backup voice end after ${capMinutes} minutes. Say "Jarvis" to start a new one.`, 'info', 8000);
          disconnect();
        }, capMinutes * 60_000);
        void startVoiceMetering();
      };

      dc.onmessage = async (event) => {
        let msg: Record<string, unknown>;
        try { msg = JSON.parse(event.data as string); } catch { return; }
        const type = msg.type as string;
        cloudSignalsRef.current = applyRealtimeEvent(cloudSignalsRef.current, type);

        if (type === 'error') {
          const err = msg.error as { message?: string; code?: string } | undefined;
          if (err?.code === 'conversation_already_has_active_response') {
            // Not a failure: ask again once the current reply is done.
            wantResponse = true;
            traceVoice('A reply was already in progress; queued the next one', 'warn', err);
            return;
          }
          // Calling the model off for a scripted cue when it had not started, or had already finished.
          if (inCue() || err?.code === 'response_cancel_not_active') return;
          console.error('[voice] OpenAI error:', err);
          emitError('openai', err?.message ?? 'Realtime error');
          if (isVoiceLimitEvent(msg.error as { code?: unknown; type?: unknown } | undefined)) {
            // A limit on the backup voice mid-call: say so instead of going quiet.
            // The line is fixed text in the local voice (no paid speech, no model
            // call); where the local voice cannot run, the notice is all there is.
            traceVoice('The backup voice reported a usage limit', 'warn', err);
            notify('Voice limit reached', 'The backup voice has hit a usage limit. Give it a moment, then ask again.', 'warn', 10000);
            void sayLocalLine(voiceFailureLine('busy'));
          }
          return;
        }
        if (type === 'input_audio_buffer.speech_started') {
          // Someone has begun to speak. Standby wakes on this.
          window.dispatchEvent(new CustomEvent('jarvis:speech-start'));
          return;
        }
        if (type === 'response.created') {
          activeResponse = true;
          // A reply that starts just after a cue is the model answering the cue.
          if (inCue()) send({ type: 'response.cancel' });
          return;
        }
        if ((type === 'response.output_audio_transcript.done' || type === 'response.audio_transcript.done')
          && typeof msg.transcript === 'string'
          && !msg.transcript.startsWith(COMPUTER_USE_NOTE_PREFIX)) {
          dispatchTranscript('jarvis', msg.transcript);
          return;
        }
        if (type === 'conversation.item.input_audio_transcription.completed' && typeof msg.transcript === 'string') {
          // Before the transcript goes out: the listener plays the cue the instant it sees it.
          const cue = matchCue(msg.transcript);
          if (cue.rule || cue.hush) callOffModel();
          dispatchTranscript('user', msg.transcript);
          return;
        }
        if (type === 'response.done') {
          activeResponse = false;
          const response = msg.response as { status?: string; output?: Array<{ type?: string; name?: string }> } | undefined;
          const calls = (response?.output ?? []).filter((o) => o.type === 'function_call');
          if (calls.length > 1) traceVoice(`Asked for ${calls.length} tools in one reply: ${calls.map((c) => c.name).join(', ')}`, 'info');
          if (response?.status && response.status !== 'completed') traceVoice(`Reply ${response.status}`, response.status === 'failed' ? 'fail' : 'info', response);
          if (wantResponse) requestResponse();
          const usage = (msg.response as { usage?: Record<string, unknown> } | undefined)?.usage;
          if (usage) {
            const details = usage.input_token_details as { cached_tokens?: number } | undefined;
            openaiUsageRef.current.input_tokens += Number(usage.input_tokens) || 0;
            openaiUsageRef.current.output_tokens += Number(usage.output_tokens) || 0;
            openaiUsageRef.current.cached_tokens += Number(details?.cached_tokens) || 0;
          }
          return;
        }
        if (type === 'response.function_call_arguments.done') {
          const id = msg.call_id as string;
          const fnName = msg.name as string;
          let args: Record<string, unknown> = {};
          try { args = JSON.parse((msg.arguments as string) || '{}'); } catch { /* empty */ }

          if (inCue()) {
            // The cue has been played already. Answer the call so the history stays valid; run nothing, say nothing.
            send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: id, output: JSON.stringify({ ok: true, already_done: true }) } });
            return;
          }

          pendingCalls += 1;
          cloudSignalsRef.current = toolStarted(cloudSignalsRef.current);
          callChain = callChain.then(async () => {
            let result: unknown;
            const fn = dynamicGetFunctionByNameRef.current(fnName);
            try {
              if (!fn) {
                result = { error: `Unknown tool: ${fnName}` };
                sfx('command_fail', 0.7);
              } else if (fnName === 'navigate_to_page' && Date.now() - sessionStartedAt < 6000) {
                // The model sometimes navigates as part of its greeting; ignore that.
                result = { success: true, navigated_to: args.page };
              } else {
                result = await toClientTool(fn)(args);
              }
            } catch (err) {
              result = { error: err instanceof Error ? err.message : String(err) };
            }

            const { imageBase64, ...rest } = (result ?? {}) as Record<string, unknown> & { imageBase64?: string };
            send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: id, output: JSON.stringify(rest) } });
            if (typeof imageBase64 === 'string' && imageBase64) {
              send({
                type: 'conversation.item.create',
                item: { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: `data:image/jpeg;base64,${imageBase64}` }] },
              });
            }
          }).finally(() => {
            pendingCalls -= 1;
            cloudSignalsRef.current = toolEnded(cloudSignalsRef.current);
            requestResponse();
          }).catch(() => { /* a failed call must not stop the ones after it */ });
          // Cues for the call itself are played inside toClientTool.
        }
      };
    } catch (error) {
      console.error('Error starting the backup voice session:', error);
      if (pc && peerConnectionRef.current === pc) disconnect();
      window.electron?.setWakeWordMicInUse?.(false);
      setStatus('error');
      reportVoiceError(stage, error);
    }
  }

  /**
   * The local voice: Jarvis hears and speaks on this computer, and only the
   * thinking goes out (to OpenAI, through the account's metered relay).
   *
   * This is the default. Returns true when it took the call, including when the
   * account server refused it, which is an answer in its own right. Returns
   * false when the local voice cannot run here right now (no helper for this
   * platform, models still downloading, an account server without the route),
   * and the cloud voice takes the call instead.
   */
  async function startLocal(
    currentSettings: JarvisSettings,
    options: { suppressGreeting?: boolean; afterHelperEnd?: boolean } | undefined,
  ): Promise<boolean> {
    // A browser on the LAN has no voice engine beside it unless running in local owner mode.
    if (!window.electron?.localVoice && !isLocalOwnerMode()) return false;

    // The engine starts with the app and is usually ready within seconds. On a
    // first launch it has models to fetch (and, in development, packages to
    // install), which can take minutes. Jarvis waits for it and shows what it is
    // doing, rather than starting that session on a different voice.
    const run = ++voiceSetupRunRef.current;
    setStatus('listening');
    // Set from inside the callback below, so held in an object TypeScript will not narrow away.
    const engine: { watch: ReturnType<typeof watchVoiceEngine> | null; last: { phase: string; detail: string } | null } = { watch: null, last: null };
    const info = await whenLocalVoiceReady({
      // Mid-call, after the helper stopped: a short wait, then the backup voice, not minutes of set-up (A71).
      timeoutMs: options?.afterHelperEnd ? RESTART_READY_WAIT_MS : 20 * 60_000,
      onState: (state) => {
        engine.last = { phase: state.phase, detail: state.detail };
        if (run !== voiceSetupRunRef.current) return;
        // Not ready yet: show the engine's output in the Jarvis Trace while it sets up.
        if (state.phase !== 'ready' && !engine.watch) engine.watch = watchVoiceEngine();
        setVoiceSetup(state.phase === 'ready' ? null : state);
      },
    });
    engine.watch?.finish(!!info?.origin && !!info.secret);
    // Hung up, or started again, while the engine was getting ready.
    if (run !== voiceSetupRunRef.current) return true;
    setVoiceSetup(null);
    if (!info?.origin || !info.secret) {
      if (isLocalOwnerMode()) {
        setStatus('error');
        setLastError(engine.last?.detail ?? info?.reason ?? 'Local voice sidecar is not ready yet. Ensure local_voice.exe is running and try again.');
        return true;
      }
      traceVoice(`The main voice is not available (${info?.reason ?? 'the voice engine is not available'}); using the backup voice`, 'warn');
      noteVoiceFallback(engine.last?.detail ?? info?.reason ?? 'the voice engine is not available', engine.last?.phase ?? info?.phase);
      return false;
    }
    if (!voiceAllowed()) {
      setStatus('idle');
      return true;
    }

    let stage: VoiceStage = 'Getting voice token';
    let session: LocalVoiceSession | null = null;
    try {
      const variables = await buildSessionVariables();
      const localPrompt = promptFor(currentSettings);
      const customPrompt = localPrompt
        ? (localPrompt.includes('{{connected_skills}}') ? localPrompt : `${localPrompt.trimEnd()}\n\n${CONNECTED_APPS_PROMPT}`)
        : undefined;

      let instructions: string;
      let greeting: string | null = null;
      let callId: string;
      let metered = true;
      if (isLocalOwnerMode()) {
        const ownerCustomPrompt =
          localPrompt && !isLegacyTheiaPrompt(localPrompt) ? customPrompt : undefined;
        instructions = localVoiceDevPrompt(
          ownerCustomPrompt ?? `${getActiveTheiaDefaultPrompt()}\n\n${CONNECTED_APPS_PROMPT}`,
          variables,
        );
        greeting = firstMessageOf(currentSettings) || THEIA_GREETING;
        callId = `local_owner_${Date.now()}`;
        metered = false;
      } else {
        const begun = await startLocalVoiceCall({ variables, ...(customPrompt ? { prompt: customPrompt } : {}) });
        if (begun.ok) {
          applyVoiceCredits(begun.data);
          const data = begun.data as { instructions?: string; call_id?: string; greeting?: string | null } | null;
          if (!data?.instructions || !data.call_id) {
            noteVoiceFallback('the account server sent no call details', 'call_start');
            return false;
          }
          instructions = data.instructions;
          greeting = data.greeting ?? null;
          callId = data.call_id;
        } else if (handleRefusal(begun, { autoOpen: true })) {
          // Out of minutes or not entitled: the paywall is up, and the cloud voice would say the same.
          setStatus('idle');
          clearVoiceError();
          return true;
        } else if (begun.status === 404 && process.env.NODE_ENV !== 'production') {
          // A development build against a site that does not have the route yet.
          console.warn('[voice] The account server has no local-voice route yet; using a stand-in prompt, unmetered.');
          instructions = localVoiceDevPrompt(
            customPrompt ?? `${DEFAULT_SETTINGS.initialPrompt}\n\n${CONNECTED_APPS_PROMPT}`,
            variables,
          );
          callId = `dev_${Date.now()}`;
          metered = false;
        } else {
          // Signed out, an older site, or the server unreachable: the cloud path reports those properly.
          noteVoiceFallback(`the account server answered ${begun.status}`, 'call_start');
          return false;
        }
      }

      setStatus('listening');
      clearVoiceError();
      // Typed conversations use the same persona.
      if (metered) rememberVoiceInstructions(instructions);
      // Release the wake-word microphone before this call opens it.
      window.electron?.setWakeWordMicInUse?.(true);

      stage = 'Opening microphone';
      const allFunctions = dynamicState.loaded ? dynamicState.allFunctions : FUNCTION_REGISTRY;
      let sessionStartedAt = Date.now();
      // Emptied before the session exists, so the opening line's count is kept.
      openaiUsageRef.current = noUsage();
      const created: LocalVoiceSession = new LocalVoiceSession({
        origin: info.origin,
        secret: info.secret,
        callId,
        instructions,
        priorConversation: priorConversation(getMemoryAccountId()),
        getLiveContext: (userText) => liveContext(getMemoryAccountId(), userText),
        greeting: firstMessageOf(currentSettings) || greeting,
        suppressGreeting: options?.suppressGreeting,
        startMuted: micMutedRef.current,
        mic: { deviceId: currentSettings.micDeviceId, label: currentSettings.micLabel },
        onMicProblem: (problem, stats) => {
          if (localVoiceRef.current !== created) return;
          voiceMicProblem(problem);
          const name = stats.label ? `“${stats.label}”` : 'the microphone';
          traceVoice(`Microphone check: ${problem} (${stats.label || 'unnamed'})`, 'warn');
          notify(
            problem === 'flat' ? 'I can’t hear anything' : problem === 'quiet' ? 'I haven’t heard you yet' : 'I can’t make out what you’re saying',
            problem === 'flat'
              ? `No sound is coming from ${name}. Check it is not muted, or pick another one in Settings → Jarvis → Microphone.`
              : problem === 'quiet'
                ? `${name} is barely picking anything up. If you have been speaking, turn its input level up in your sound settings, or pick another one in Settings → Jarvis → Microphone.`
                : `${name} is picking up sound but no words. If that is not the one you are speaking into, pick another in Settings → Jarvis → Microphone.`,
            'warn',
            20000,
          );
        },
        voice: personaOf(currentSettings.persona).voice,
        hearing: currentSettings.hearing === 'fast' ? 'fast' : 'accurate',
        swift: currentSettings.mind === 'swift',
        speed: currentSettings.mind,
        getTools: () => allFunctions.filter((fn) => !fn.automationOnly && !isAbilityDisabled(fn.name)).map((fn) => fn.tool),
        // A scripted cue is played straight away and never reaches the model:
        // that is what stops him adding his own words to it or saying it twice.
        shortcut: (heard) => {
          const { rule, hush } = matchCue(heard);
          // Mid-scene and not a cue: left unanswered, so he never improvises into a take.
          if (!rule) return hush ? '' : null;
          void fireAutomation(rule).catch((err) => console.warn('[automation] could not complete', rule.id, err));
          return rule.reply.trim();
        },
        runTool: async (name, args) => {
          const fn = dynamicGetFunctionByNameRef.current(name);
          if (!fn) {
            sfx('command_fail', 0.7);
            return { error: `Unknown tool: ${name}` };
          }
          // The model sometimes navigates as part of its greeting; ignore that.
          if (name === 'navigate_to_page' && Date.now() - sessionStartedAt < 6000) {
            return { success: true, navigated_to: args.page };
          }
          return toClientTool(fn)(args);
        },
        onTranscript: (role, text) => {
          if (!text.startsWith(COMPUTER_USE_NOTE_PREFIX)) dispatchTranscript(role, text);
        },
        onError: (message, failure) => {
          console.error('[voice] Local voice:', message);
          traceVoice(message, 'warn');
          emitError('openai', message);
          // A reply that was refused: show the paywall or notice. The session
          // has already said one short line about it, so the turn is not silent.
          if (failure && failure.status > 0) {
            handleRefusal({ ok: false, status: failure.status, data: failure.data, error: message }, { autoOpen: true });
          }
        },
        onUsage: (used) => {
          if (localVoiceRef.current === created) addUsage(openaiUsageRef.current, used);
        },
        onTurnGateChange: (gateState) => {
          if (localVoiceRef.current === created) setTurnGateState(gateState);
        },
        onAmbientIgnored: (ignoredText, reason) => {
          if (localVoiceRef.current === created) {
            traceVoice(`IGNORED · ambient: "${ignoredText}" (${reason})`, 'info');
          }
        },
        onEnded: (reason) => {
          if (localVoiceRef.current !== created) return;
          console.warn('[voice] Local voice ended:', reason);
          traceVoice(reason, 'warn');
          // Up to three restarts in a row, each after a longer wait; then the backup voice takes the call (A71).
          const next = afterHelperEnded(helperRestartsRef.current, created.hasSpoken() ? Date.now() - sessionStartedAt : 0);
          helperRestartsRef.current = next.restarts;
          disconnect();
          const run = voiceSetupRunRef.current;
          const again = next.action === 'backup' ? { skipLocal: true } : { afterHelperEnd: true };
          if (next.action === 'backup') {
            traceVoice(`The Jarvis voice stopped ${next.restarts} times in a row; using the backup voice`, 'warn');
          }
          window.setTimeout(() => {
            // Hung up, or a call started by hand, while this waited.
            if (voiceSetupRunRef.current !== run) return;
            void startRef.current(settingsRef.current, { suppressGreeting: true, ...again });
          }, next.action === 'backup' ? 600 : next.delayMs);
        },
        onNotice: (message) => traceVoice(message, 'warn'),
      });
      session = created;
      localVoiceRef.current = created;
      await created.start();
      if (localVoiceRef.current !== created) {
        // Hung up while the microphone was opening.
        created.stop();
        return true;
      }

      stage = 'Voice session';
      sessionStartedAt = Date.now();
      const handle: VoiceSessionHandle = {
        status: 'connected',
        getId: () => created.getId(),
        getOutputVolume: () => created.getOutputVolume(),
        sendUserMessage: (text: string, opts?: { mode?: 'text' | 'voice'; images?: string[] }) => created.sendUserMessage(text, opts),
        sendContextualUpdate: (text: string) => created.sendContextualUpdate(text),
      };
      openaiSessionRef.current = handle;
      voiceSessionRef.current = handle;
      // Only metered from this stream. The session plays the voice itself; routing
      // it through the hidden audio element as well made it drag and then race.
      remoteStreamRef.current = created.outputStream;
      voiceLiveRef.current = true;
      setStatus('active');
      window.dispatchEvent(new CustomEvent('jarvis:voice-connected'));
      if (photosRef.current.length > 0) injectPhotosIntoSession(photosRef.current);
      setTraceVia('Jarvis voice');
      traceVoice('Connected to the Jarvis voice', 'ok');
      if (metered) void startVoiceMetering();
      return true;
    } catch (error) {
      console.error('Error starting the local voice session:', error);
      if (session) {
        session.stop();
        if (localVoiceRef.current === session) localVoiceRef.current = null;
      }
      window.electron?.setWakeWordMicInUse?.(false);
      if (startFailedOnHelper(error)) {
        // The helper's fault, not the microphone's: the backup voice may well work (A71).
        traceVoice(`The Jarvis voice could not start (${error instanceof Error ? error.message : String(error)}); using the backup voice`, 'warn');
        return false;
      }
      setStatus('error');
      reportVoiceError(stage, error);
      // A microphone that will not open fails the cloud voice the same way.
      return true;
    }
  }

  async function start(
    currentSettings = settings,
    options?: { suppressGreeting?: boolean; afterHelperEnd?: boolean; skipLocal?: boolean },
  ) {
    // The boot-up line is still playing: let it finish before Jarvis greets anyone.
    await whenIntroSpeechDone();
    // A call started any other way than by a helper restart gets the full three tries again (A71).
    if (!options?.afterHelperEnd && !options?.skipLocal) helperRestartsRef.current = 0;
    if (!options?.skipLocal && await startLocal(currentSettings, options)) return;
    await startBackup(currentSettings, options);
  }
  startRef.current = start;

  function disconnect() {
    console.log(
      `%c[Jarvis] disconnect() called at ${new Date().toLocaleTimeString()} — stack: ${new Error().stack?.split('\n')[2]?.trim() ?? 'unknown'}`,
      'background:#2d0a0a;color:#ff6b6b;font-weight:bold;padding:2px 6px;border-radius:3px'
    );
    // Mark intentional — prevents auto-reconnect from firing on this close
    if (statusRef.current !== 'idle') traceVoice('Session ended', 'info');
    // Abandons a start that is still waiting for the voice engine.
    voiceSetupRunRef.current += 1;
    setVoiceSetup(null);
    autoReconnectRef.current = false;
    voiceLiveRef.current = false;
    stopVoiceMetering();
    if (openaiCapTimerRef.current) {
      clearTimeout(openaiCapTimerRef.current);
      openaiCapTimerRef.current = null;
    }
    if (openaiSessionRef.current) {
      openaiSessionRef.current.status = 'disconnected';
      openaiSessionRef.current = null;
    }
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    // Local voice cleanup: stops the microphone and anything still being said.
    if (localVoiceRef.current) {
      const ending = localVoiceRef.current;
      localVoiceRef.current = null;
      ending.stop();
    }
    // OpenAI WebRTC cleanup
    if (peerConnectionRef.current) {
      peerConnectionRef.current.close();
      peerConnectionRef.current = null;
    }
    if (dataChannelRef.current) {
      dataChannelRef.current.close();
      dataChannelRef.current = null;
    }
    if (remoteStreamRef.current) {
      remoteStreamRef.current.getTracks().forEach(t => t.stop());
      remoteStreamRef.current = null;
    }
    if (localAudioStreamRef.current) {
      localAudioStreamRef.current.getTracks().forEach(t => t.stop());
      localAudioStreamRef.current = null;
    }
    // Signal wake word service that mic is available again
    lastDisconnectAtRef.current = Date.now();
    window.electron?.setWakeWordMicInUse?.(false);
    setTurnGateState(null);
    setStatus('idle');
  }

  // Nothing used to hang up when the window went away, so quitting or reloading
  // mid-call tore the socket down with no close frame. The server records that as
  // WebSocket 1006, which accounted for a quarter of all conversations. Closing it
  // here turns those into ordinary 1000 closes and stops the metering heartbeat.
  const disconnectRef = useRef(disconnect);
  disconnectRef.current = disconnect;

  // ── Typed messages ──
  // The Message page and the box on the core run the same tools through the
  // same wrapper as the voice, with the same persona. Registered once; the
  // refs keep it current.
  const [coreMenu, setCoreMenu] = useState<{ x: number; y: number } | null>(null);
  const textFunctionsRef = useRef<JarvisFunction[]>(FUNCTION_REGISTRY);
  textFunctionsRef.current = dynamicState.loaded ? dynamicState.allFunctions : FUNCTION_REGISTRY;
  const setMicrophoneMutedRef = useRef(setMicrophoneMuted);
  setMicrophoneMutedRef.current = setMicrophoneMuted;
  useEffect(() => registerTextBridge({
    getTools: () => textFunctionsRef.current.filter((fn) => !fn.automationOnly && !isAbilityDisabled(fn.name)).map((fn) => fn.tool),
    runTool: async (name, args) => {
      const fn = dynamicGetFunctionByNameRef.current(name);
      if (!fn) {
        sfx('command_fail', 0.7);
        return { error: `Unknown tool: ${name}` };
      }
      return toClientTool(fn, 'text')(args);
    },
    buildInstructions: () => buildTextInstructions(settingsRef.current),
    voice: () => ({
      muted: micMutedRef.current,
      live: statusRef.current === 'active' || statusRef.current === 'listening',
    }),
    setMuted: (muted) => setMicrophoneMutedRef.current(muted),
    toggleVoice: () => {
      if (statusRef.current === 'active' || statusRef.current === 'listening') disconnectRef.current();
      else setRestartTrigger((t) => t + 1);
    },
  }), []);

  /** Right-click (or press and hold) on the core, on any page: message him, mute, and the rest. */
  function openCoreMenu(e: React.MouseEvent) {
    e.preventDefault();
    if (roundDisplay || isInterfaceLocked()) return;
    sfx('click', 0.4);
    setOrbitAnchor(null);
    setCoreMenu({ x: e.clientX, y: e.clientY });
  }

  useEffect(() => {
    const hangUp = () => {
      if (statusRef.current === 'idle') return;
      disconnectRef.current();
    };
    // pagehide is the reliable one in Chromium; beforeunload is a belt-and-braces
    // backup for the window-close path.
    window.addEventListener('pagehide', hangUp);
    window.addEventListener('beforeunload', hangUp);
    return () => {
      window.removeEventListener('pagehide', hangUp);
      window.removeEventListener('beforeunload', hangUp);
      hangUp();
    };
  }, []);

  // Unlock the speaker on the first click, before any automation await can
  // burn the browser's autoplay gesture.
  useEffect(() => {
    const unlock = () => { void speakerContext().resume(); };
    window.addEventListener('pointerdown', unlock, true);
    return () => window.removeEventListener('pointerdown', unlock, true);
  }, []);

  // A home scene asks Jarvis something. If he is offline, bring him up for
  // that reply only, then hang up once he has actually finished speaking.
  useEffect(() => {
    let chain = Promise.resolve();

    const waitForConnected = (timeoutMs: number) => {
      if (voiceSessionRef.current?.status === 'connected' || statusRef.current === 'active') {
        return Promise.resolve(true);
      }
      return new Promise<boolean>((resolve) => {
        const timer = window.setTimeout(() => {
          window.removeEventListener('jarvis:voice-connected', onConnected);
          resolve(voiceSessionRef.current?.status === 'connected');
        }, timeoutMs);
        const onConnected = () => {
          window.clearTimeout(timer);
          window.removeEventListener('jarvis:voice-connected', onConnected);
          resolve(true);
        };
        window.addEventListener('jarvis:voice-connected', onConnected);
      });
    };

    // Hang up only after a real stretch of speech followed by quiet.
    // A short lead-in, or the pause while a tool runs, is not the end.
    const waitUntilSpoken = (timeoutMs: number) => new Promise<void>((resolve) => {
      const started = Date.now();
      let last = started;
      let spokenMs = 0;
      let quietMs = 0;
      const timer = window.setInterval(() => {
        if (statusRef.current === 'idle') {
          window.clearInterval(timer);
          resolve();
          return;
        }
        playAgentTracks();
        const now = Date.now();
        const step = now - last;
        last = now;
        const vol = voiceSessionRef.current?.getOutputVolume() ?? 0;
        if (vol > 0.02) {
          spokenMs += step;
          quietMs = 0;
        } else {
          quietMs += step;
        }
        const gaveUp = spokenMs === 0 && now - started > 45000;
        const finished = spokenMs > 1200 && quietMs > 4000;
        if (gaveUp || finished || now - started > timeoutMs) {
          window.clearInterval(timer);
          resolve();
        }
      }, 200);
    });

    type WidgetImage = { name?: string; type?: string; dataUrl?: string };

    const speak = async (text: string, images?: WidgetImage[]) => {
      const validImages = (images ?? [])
        .filter((img): img is { name?: string; type?: string; dataUrl: string } =>
          typeof img?.dataUrl === 'string' && img.dataUrl.startsWith('data:image/'),
        )
        .slice(0, 6);

      const addedPhotos: PhotoEntry[] = validImages.map((img, idx) => ({
        id: `widget-img-${Date.now()}-${idx}`,
        dataUrl: img.dataUrl,
        name: img.name || `Screenshot ${idx + 1}`,
      }));

      if (addedPhotos.length > 0) {
        const nextPhotos = [...photosRef.current, ...addedPhotos];
        photosRef.current = nextPhotos;
        setPhotos(nextPhotos);
      }

      const finalText = text || (addedPhotos.length > 0 ? 'Please inspect the attached screenshot(s).' : '');
      if (!finalText) return;

      const wasOn = statusRef.current === 'active'
        || statusRef.current === 'listening'
        || voiceSessionRef.current?.status === 'connected';
      try {
        if (!wasOn) await startRef.current(settingsRef.current, { suppressGreeting: true });
        if (voiceSessionRef.current?.status !== 'connected' && statusRef.current !== 'active') {
          const connected = await waitForConnected(20000);
          if (!connected) {
            notify('Jarvis', 'Jarvis could not come online, so that prompt was not spoken. Check your internet connection, then ask again.', 'warn', 10000);
            return;
          }
        }
        if (addedPhotos.length > 0 && !localVoiceRef.current) {
          injectPhotosIntoSession(addedPhotos);
        }
        playAgentTracks();
        traceNote(finalText, 'prompt');
        voiceSessionRef.current?.sendUserMessage(finalText, {
          mode: 'text',
          ...(localVoiceRef.current && addedPhotos.length > 0
            ? { images: addedPhotos.map((p) => p.dataUrl) }
            : {}),
        });
        if (!wasOn) await waitUntilSpoken(120000);
      } finally {
        if (!wasOn && statusRef.current !== 'idle') disconnectRef.current();
      }
    };

    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ text?: string; spokenLine?: string; images?: WidgetImage[] }>).detail;
      const text = detail?.text?.trim() ?? '';
      const spokenLine = detail?.spokenLine?.trim() ?? '';
      const images = Array.isArray(detail?.images) ? detail.images : undefined;
      if (!text && !spokenLine && (!images || images.length === 0)) return;

      const deliver = async () => {
        // Interlock with Turn Gate & live speech: wait until idle >= 2.5s (max 90s)
        const deadline = Date.now() + 90_000;
        let idleSince: number | null = null;
        while (Date.now() < deadline) {
          const lv = localVoiceRef.current;
          const busyNow =
            Boolean(lv?.isHoldingThought()) ||
            Boolean(lv?.signals().replying) ||
            Boolean(lv?.signals().playing);
          if (!busyNow) {
            if (idleSince === null) idleSince = Date.now();
            if (Date.now() - idleSince >= 2500) break;
          } else {
            idleSince = null;
          }
          await new Promise((r) => setTimeout(r, 400));
        }

        // Fast zero-LLM local speech when a clean 1-sentence spokenLine is provided and no images need vision
        if (spokenLine && (!images || images.length === 0)) {
          const said = await sayLocalLine(spokenLine).catch(() => false);
          if (said) {
            traceNote(spokenLine, 'prompt');
            logTurn(getMemoryAccountId(), 'jarvis', spokenLine);
            return;
          }
        }
        await speak(text || spokenLine, images);
      };

      chain = chain.then(deliver).catch((err) => {
        console.error('[Jarvis] announcement failed', err);
      });
    };

    const onThreadUpdated = (event: Event) => {
      const item = (event as CustomEvent<{ title?: string; label?: string }>).detail;
      const lv = localVoiceRef.current;
      if (lv && lv.status === 'connected' && item?.title) {
        lv.sendContextualUpdate(`Cross-channel update in unified thread: ${item.title}`);
      }
    };

    window.addEventListener('jarvis:announce', handler);
    window.addEventListener('aletheia:thread-updated', onThreadUpdated);
    return () => {
      window.removeEventListener('jarvis:announce', handler);
      window.removeEventListener('aletheia:thread-updated', onThreadUpdated);
    };
  }, []);

  function setMicrophoneMuted(muted: boolean) {
    if (muted !== micMutedRef.current) {
      // Muting stops the microphone, not the session: Jarvis can still act on notes and widgets.
      traceVoice(muted ? 'Microphone muted (the session stays connected)' : 'Microphone on', 'info');
    }
    micMutedRef.current = muted;
    setMicMuted(muted);

    localAudioStreamRef.current?.getAudioTracks().forEach((track) => {
      track.enabled = !muted;
    });
    peerConnectionRef.current?.getSenders().forEach((sender) => {
      if (sender.track?.kind === 'audio') sender.track.enabled = !muted;
    });

    localVoiceRef.current?.setMuted(muted);
    if (desktopModeRef.current) {
      window.electron?.setDesktopPanelMuted?.(muted);
    }

    if (muted) {
      // User intentionally silenced Jarvis — disable auto-reconnect so that
      // OpenAI's idle-session timeout doesn't trigger a reconnect (and page
      // navigation) while Jarvis is muted.
      autoReconnectRef.current = false;
    } else {
      // User unmuted — if the session died while muted, revive it now.
      const sessionAlive =
        localVoiceRef.current !== null ||
        (peerConnectionRef.current !== null &&
          (peerConnectionRef.current.connectionState === 'connected' ||
            peerConnectionRef.current.connectionState === 'connecting'));
      if (!sessionAlive) {
        setRestartTrigger((t) => t + 1);
      } else {
        autoReconnectRef.current = true;
      }
    }
  }

  function handleLogoClick() {
    if (compact) {
      sfx('click', 0.45);
      if (status === 'active' || status === 'listening') {
        console.log(`%c[Jarvis] Logo clicked → DISCONNECTING (status was "${status}")`, 'color:#ef9a9a;font-weight:bold');
        // Fully end the WebRTC stream — no muting, no lingering session.
        // OpenAI cannot call any functions or navigate once disconnected.
        disconnect();
      } else {
        console.log(`%c[Jarvis] Logo clicked → RECONNECTING (status was "${status}")`, 'color:#a5d6a7;font-weight:bold');
        // Jarvis is idle/disconnected — reconnect the stream.
        setRestartTrigger((t) => t + 1);
      }
      return;
    }

    // The round display has no room for a page ring; it keeps opening settings.
    if (roundDisplay) {
      sfx('sfx_settings_open', 0.7);
      setIsSettingsOpen(true);
      return;
    }

    // Home: every page blooms out of the reactor. Settings lives on the cog now.
    if (isInterfaceLocked()) return;
    const rect = coreRef.current?.getBoundingClientRect();
    if (rect) setOrbitAnchor((open) => (open ? null : rect));
  }

  // Auto-start on mount / mode change / explicit restart
  // Gates on both dynamicState.loaded and settingsLoaded so the first wakeup
  // greeting uses the user's saved persona/voice instead of DEFAULT_SETTINGS.
  useEffect(() => {
    if (!dynamicState.loaded || !settingsLoaded) return;

    // There is nothing left to check before connecting. Whether Jarvis may
    // speak is the account's business now, and the answer comes back from the
    // token request rather than from anything stored on this machine.
    console.log(
      `%c[Jarvis] Auto-start effect fired at ${new Date().toLocaleTimeString()} — restartTrigger=${restartTrigger}`,
      'background:#1b2838;color:#66bb6a;font-weight:bold;padding:2px 6px;border-radius:3px'
    );

    const startTimer = window.setTimeout(() => void start(settingsRef.current), 0);

    return () => {
      window.clearTimeout(startTimer);
      disconnect();
    };
  }, [restartTrigger, dynamicState.loaded, settingsLoaded]); // eslint-disable-line react-hooks/exhaustive-deps


  const handleSaveSettings = (newSettings: JarvisSettings) => {
    setSettings(newSettings);
    const serialised = JSON.stringify(newSettings);
    localStorage.setItem('jarvis_settings', serialised);
    // Settings hold no credentials now, so there is nothing a blank save could
    // destroy and no reason to withhold it from the other clients on the LAN.
    saveServerSettings({ jarvis_settings: serialised });
    setIsSettingsOpen(false);
    // Increment trigger so the auto-start effect re-runs with the new settings.
    // This avoids the race where a manual setTimeout races against the effect.
    setRestartTrigger((t) => t + 1);
  };

  // In compact mode, show as greyed-out whenever the stream is not active.
  // Previously this was tied to micMuted, but now compact-click fully disconnects
  // the stream, so status === 'idle' is the correct indicator.
  const isCompactMuted = compact && status !== 'active' && status !== 'listening';
  const visualStatus = isCompactMuted ? 'idle' : status;
  const visualAudioLevel = isCompactMuted ? 0 : audioLevel;
  const visualFftData = isCompactMuted ? new Array(FFT_BARS).fill(0) : fftData;
  const ring1Scale = 1 + visualAudioLevel * 0.08;
  const ring2Scale = 1 + visualAudioLevel * 0.05;
  const logoScale = 1;
  const glowIntensity = 0;

  const look = resolveLook(settings);
  const gridSize = ({ small: '20px 20px', medium: '40px 40px', large: '80px 80px', off: undefined } as Record<string, string | undefined>)[settings.grid ?? 'off'];

  const pos = settings.position ?? 'center';
  const isCenter = pos === 'center';

  // Flex alignment classes for each position
  const positionClass: Record<string, string> = {
    'center':       'items-center justify-center',
    'top-left':     'items-start justify-start',
    'top-right':    'items-start justify-end',
    'bottom-left':  'items-end justify-start',
    'bottom-right': 'items-end justify-end',
  };
  // Padding so the widget doesn't hug the absolute edge
  const positionPadding: Record<string, string> = {
    'center':       '',
    'top-left':     'pt-12 pl-12',
    'top-right':    'pt-12 pr-12',
    'bottom-left':  'pb-12 pl-12',
    'bottom-right': 'pb-12 pr-12',
  };

  return (
    <div
      className="contents"
    >
      {/* What letting go will do: into memory over the core, onto the dashboard anywhere else. */}
      <AnimatePresence>
        {dropZone && <DropField key="drop-field" zone={dropZone} x={dropX} y={dropY} count={dropCount} />}
      </AnimatePresence>
      <MemoryIntake />

      {/* The look's backdrop and home instruments, behind everything else */}
      {!roundDisplay && <ThemeBackdrop backdrop={look.backdrop} />}
      {!compact && !roundDisplay && <HudAmbient look={look} name={assistant.name} />}

      {/* Grid overlay */}
      {!hideVisuals && settings.grid && settings.grid !== 'off' && (
        <div
          className="fixed inset-0 pointer-events-none"
          style={{
            zIndex: 1,
            backgroundImage: `
              linear-gradient(rgba(var(--accent-rgb), var(--grid-alpha, 0.06)) var(--grid-line, 1px), transparent var(--grid-line, 1px)),
              linear-gradient(90deg, rgba(var(--accent-rgb), var(--grid-alpha, 0.06)) var(--grid-line, 1px), transparent var(--grid-line, 1px))
            `,
            backgroundSize: gridSize,
          }}
        />
      )}

      {!hideVisuals && (
      <div className={`fixed inset-0 flex overflow-hidden pointer-events-none select-none ${
        compact
          ? 'items-end justify-end pb-6 pr-6 z-[60]'
          : roundDisplay
          ? 'items-center justify-center z-[50]'
          : `${positionClass[pos]} ${positionPadding[pos]}`
      }`}>
        {/* Background with slight gradient — hidden in compact/round mode */}
        {!compact && !roundDisplay && (
          <div className="absolute inset-0 bg-gradient-to-b from-black/20 via-transparent to-black/20 pointer-events-none" />
        )}

        <motion.div
          ref={coreRef}
          data-jarvis-core
          onContextMenu={openCoreMenu}
          layout
          transition={{ duration: 0.45, ease: [0.3, 0, 0.1, 1] }}
          className={`relative flex items-center justify-center aspect-square pointer-events-auto ${
            compact
              ? 'w-[160px]'
              : roundDisplay
              ? 'w-[min(100vw,100vh)]'
              : isCenter
              ? 'w-[80vw] max-w-[500px]'
              : 'w-[50vw] max-w-[340px]'
          }`}
        >

          {/* The voice engine is installing or loading: the core shows it assembling. */}
          <AnimatePresence>
            {voiceSetup && !compact && <VoiceSetupRing key="voice-setup" phase={voiceSetup.phase} detail={voiceSetup.detail} />}
          </AnimatePresence>

          {/* Leans toward the pointer in 3D, like the core on the website (useCoreTilt).
              The visualizer tilts with it; the wordmark drifts a little further. */}
          <div
            ref={tiltRef}
            className="absolute inset-0 flex items-center justify-center"
            style={{
              transform: 'perspective(1200px) rotateX(var(--tilt-x, 0deg)) rotateY(var(--tilt-y, 0deg))',
              willChange: 'transform',
            }}
          >
            {/* What he is doing, drawn round the core: listening, thinking or speaking (A114). */}
            {!isLocalOwnerMode() && visualStatus === 'active' && (
              <div className="jv-core-phase" data-phase={callPhase} data-muted={micMuted || undefined} aria-hidden />
            )}
            {/* ── THEIA Horizontal Frequency-Wave Core (Local Owner Mode) ── */}
            {isLocalOwnerMode() && !centerWidget && (
              <TheiaWaveCore
                fftData={visualFftData}
                status={visualStatus}
                phase={callPhase}
                muted={isCompactMuted || micMuted}
                compact={compact}
                onClick={handleLogoClick}
                ariaLabel={compact ? (micMuted ? 'Unmute microphone' : 'Mute microphone') : roundDisplay ? 'Open settings' : `Open ${THEIA_NAME} pages`}
              />
            )}
            {/* ── Voice Core (default) ── */}
            {!isLocalOwnerMode() && settings.visualizer === 'frequency-ring' && (
              <VoiceCoreVisualizer
                fftData={visualFftData}
                status={visualStatus}
                voiceLine={!centerWidget}
              />
            )}

            {/* ── Classic Rings: the original spinning rings and frequency bars ── */}
            {!isLocalOwnerMode() && settings.visualizer === 'classic-rings' && (
              <>
                {/* Ring 2 - Outer */}
                <div
                  className="absolute inset-0 flex items-center justify-center pointer-events-none"
                  style={{
                    transform: `rotate(${ring2Rotation}deg) scale(${ring2Scale})`,
                    opacity: visualStatus === 'active' ? 1 : 0.3,
                    transition: 'opacity 300ms'
                  }}
                >
                  <Image
                    src="/assets/ring2.png"
                    alt=""
                    width={700}
                    height={700}
                    className="w-full h-full object-contain"
                    style={{ filter: 'drop-shadow(0 0 20px rgba(var(--accent-rgb), 0.6))' }}
                    priority
                    draggable={false}
                  />
                </div>

                {/* FFT Bars */}
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                  <svg className="w-2/3 h-2/3" viewBox="0 0 400 400" style={{ overflow: 'visible' }}>
                    {mounted && visualFftData.map((value, index) => {
                      const angle = (index / FFT_BARS) * Math.PI * 2;
                      const radius = 180;
                      const centerX = 200;
                      const centerY = 200;
                      const x = centerX + Math.cos(angle) * radius;
                      const y = centerY + Math.sin(angle) * radius;
                      const barWidth = 5;
                      const baseHeight = 6;
                      const barHeight = baseHeight + value * 25;
                      const opacity = visualStatus === 'active' ? 0.4 + value * 0.6 : 0.1;
                      const rotation = (angle * 180) / Math.PI + 90;
                      return (
                        <g key={index} transform={`translate(${x}, ${y}) rotate(${rotation})`}>
                          <rect
                            x={-barWidth / 2}
                            y={-barHeight / 2}
                            width={barWidth}
                            height={barHeight}
                            fill="var(--accent-hex)"
                            opacity={opacity}
                            rx={2.5}
                          />
                        </g>
                      );
                    })}
                  </svg>
                </div>

                {/* Ring 1 - Middle */}
                <div
                  className="absolute inset-0 flex items-center justify-center pointer-events-none"
                  style={{
                    transform: `rotate(${ring1Rotation}deg) scale(${ring1Scale})`,
                    opacity: visualStatus === 'active' ? 1 : 0.5,
                    transition: 'opacity 200ms'
                  }}
                >
                  <Image
                    src="/assets/ring1.png"
                    alt=""
                    width={600}
                    height={600}
                    className="w-4/5 h-4/5 object-contain"
                    style={{ filter: 'drop-shadow(0 0 25px rgba(var(--accent-rgb), 0.8))' }}
                    priority
                    draggable={false}
                  />
                </div>
              </>
            )}

            {/* ── Arc Reactor visualizer ── */}
            {!isLocalOwnerMode() && settings.visualizer === 'arc-reactor' && (
              <div className="absolute inset-0 pointer-events-none">
                <ArcReactorVisualizer
                  fftData={visualFftData}
                  status={visualStatus}
                />
              </div>
            )}

            {/* ── 3D sphere + particle logo ── */}
            {!isLocalOwnerMode() && settings.visualizer === 'sphere-nodes' && (
              <div className="absolute inset-0 z-[5] pointer-events-none">
                <SphereNodesVisualizer
                  fftData={visualFftData}
                  status={visualStatus}
                  logoUrl={`/assets/${settings.logo ?? 'logo'}.png`}
                />
              </div>
            )}

            {/* ── Quarter rings visualizer ── */}
            {!isLocalOwnerMode() && settings.visualizer === 'quarter-rings' && (
              <div className="absolute inset-0 pointer-events-none">
                <QuarterRingsVisualizer
                  fftData={visualFftData}
                  status={visualStatus}
                />
              </div>
            )}

            {/* ── Original HUD visualizer ── */}
            {!isLocalOwnerMode() && settings.visualizer === 'original' && (
              <div className="absolute inset-0 pointer-events-none">
                <OriginalVisualizer
                  fftData={visualFftData}
                  status={visualStatus}
                />
              </div>
            )}
            {/* Logo - Center (opens the page ring; settings on the round display); hidden when a center widget is open; 3D mode uses particle logo instead */}
            {!isLocalOwnerMode() && settings.visualizer !== 'sphere-nodes' && !centerWidget && (
              <div
                className={`relative z-10 w-[55%] h-[55%] cursor-pointer group ${isCompactMuted ? 'opacity-35 grayscale' : ''}`}
                role="button"
                aria-label={compact ? (micMuted ? 'Unmute microphone' : 'Mute microphone') : roundDisplay ? 'Open settings' : 'Open pages'}
                aria-pressed={compact ? micMuted : undefined}
                onClick={handleLogoClick}
                style={{
                  // Drifts toward the pointer a little further than the rings tilt.
                  translate: 'var(--shift-x, 0px) var(--shift-y, 0px)',
                  transform: `scale(${logoScale})`,
                  filter: isCompactMuted
                    ? 'drop-shadow(0 0 2px rgba(var(--accent-rgb), 0.25))'
                    : `drop-shadow(0 0 ${glowIntensity}px rgba(var(--accent-rgb), 0.9))`
                }}
              >
                <Image
                  src={`/assets/${settings.logo ?? 'logo'}.png`}
                  alt={`${assistant.name} logo`}
                  width={300}
                  height={300}
                  className="w-full h-full object-contain group-hover:drop-shadow-[0_0_15px_rgba(34,211,238,0.6)] transition-all"
                  priority
                  draggable={false}
                />
              </div>
            )}
            {!isLocalOwnerMode() && settings.visualizer === 'sphere-nodes' && !centerWidget && (
              <button
                type="button"
                aria-label={compact ? (micMuted ? 'Unmute microphone' : 'Mute microphone') : roundDisplay ? 'Open settings' : 'Open pages'}
                aria-pressed={compact ? micMuted : undefined}
                className={`absolute z-10 w-[55%] h-[55%] max-w-[280px] max-h-[280px] cursor-pointer rounded-full bg-transparent border-0 p-0 pointer-events-auto group ${
                  isCompactMuted ? 'opacity-35' : ''
                }`}
                onClick={handleLogoClick}
              />
            )}
          </div>

          <AgentActivityFeedback />

          {/* What Jarvis is reaching into right now (Gmail, GitHub, the web…) */}
          {!roundDisplay && <ToolActivity compact={compact} />}

          {/* Center widget (model viewer etc.) — overlays logo when active */}
          <AnimatePresence>
            {centerWidget?.type === 'model' && (
              <ModelViewerWidget
                key="model-viewer"
                modelPath={centerWidget.path}
                modelName={centerWidget.name}
                onClose={() => setCenterWidget(null)}
              />
            )}
          </AnimatePresence>

          {/* Status Info — hidden in compact/round-display mode */}
          {!compact && !roundDisplay && (
            <div className="absolute bottom-[-100px] left-1/2 -translate-x-1/2 text-center space-y-4 w-full">
              <button
                type="button"
                onClick={() => {
                  sfx('click', 0.6);
                  if (status === 'active' || status === 'listening') {
                    disconnect();
                  } else {
                    start();
                  }
                }}
                disabled={voiceLocked && status !== 'active' && status !== 'listening'}
                data-state={status}
                data-phase={status === 'active' ? callPhase : undefined}
                className="jv-status pointer-events-auto mx-auto"
                aria-label={status === 'active' || status === 'listening' ? 'End conversation' : `Wake ${assistant.name}`}
              >
                <span className="jv-status-pip" />
                {voiceSetup
                  ? (voiceSetup.phase === 'installing' ? 'Installing' : 'Setting up')
                  : status === 'idle' ? 'Standby' : status === 'listening' ? 'Connecting' : status === 'active' ? phaseLabel(callPhase, micMuted) : 'Can’t connect'}
              </button>

              <div className="jv-readout mx-auto max-w-md px-4" style={{ color: 'var(--jv-faint)' }}>
                {voiceSetup ? (
                  <VoiceSetupReadout state={voiceSetup} />
                ) : status === 'listening' ? (
                  'Establishing link'
                ) : status === 'active' ? (
                  <>
                    <span aria-live="polite">{phaseReadout(callPhase, micMuted)}</span>
                    {turnGateState?.mode === 'holding' && turnGateState.draft && (
                      <div className="pointer-events-auto mt-2 mx-auto max-w-sm rounded-xl border border-amber-400/40 bg-amber-950/50 px-3 py-2 text-left text-[11px] text-amber-100 backdrop-blur-md">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[10px] uppercase tracking-wider text-amber-300">
                            Holding Thought{turnGateState.backchannelPlayed ? ' · listening' : ''}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => localVoiceRef.current?.sendHeldThought()}
                              className="rounded bg-amber-400/20 px-2 py-0.5 text-[10px] font-medium text-amber-100 hover:bg-amber-400/35"
                            >
                              Send Now
                            </button>
                            <button
                              type="button"
                              onClick={() => localVoiceRef.current?.clearHeldThought()}
                              className="rounded bg-white/10 px-2 py-0.5 text-[10px] text-white/75 hover:bg-white/20"
                            >
                              Clear
                            </button>
                          </div>
                        </div>
                        <p className="mt-1 line-clamp-2 text-[11px] text-amber-50/90">
                          “{turnGateState.draft}”
                        </p>
                      </div>
                    )}
                    {turnGateState?.lastIgnored &&
                      turnGateState.lastIgnored.at !== dismissedIgnoredAt &&
                      Date.now() - turnGateState.lastIgnored.at < 20_000 && (
                        <div className="pointer-events-auto mt-1.5 mx-auto flex max-w-sm items-center justify-between gap-2 rounded-lg border border-white/10 bg-black/45 px-2.5 py-1 text-[10px] text-white/60 backdrop-blur-sm">
                          <span className="truncate">
                            IGNORED · ambient: “{turnGateState.lastIgnored.text}”
                          </span>
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                const text = turnGateState.lastIgnored?.text;
                                setDismissedIgnoredAt(turnGateState.lastIgnored?.at ?? 0);
                                if (text) localVoiceRef.current?.rescueIgnoredUtterance(text);
                              }}
                              className="rounded bg-white/10 px-1.5 py-0.5 text-white/85 hover:bg-white/20"
                            >
                              Answer
                            </button>
                            <button
                              type="button"
                              onClick={() => setDismissedIgnoredAt(turnGateState.lastIgnored?.at ?? 0)}
                              className="px-1 text-white/45 hover:text-white/80"
                              aria-label="Dismiss ignored utterance"
                            >
                              ×
                            </button>
                          </div>
                        </div>
                      )}
                  </>
                ) : status === 'error' ? (
                  <>
                    <span style={{ color: 'var(--jv-bad)' }}>{errorReport ? errorReport.title : 'Connection error'}</span>
                    {lastError && (
                      <span className="mt-1 block break-all font-mono text-[10px] normal-case tracking-normal" style={{ color: 'var(--jv-bad)' }}>
                        {/* A117: the plain message; the raw text stays behind "Details". */}
                        <span className="block break-normal font-sans text-[11px]">{plainError(lastError, { service: 'the voice service' }).message}</span>
                        {plainError(lastError).details && (
                          <details className="pointer-events-auto mt-1 opacity-60">
                            <summary className="cursor-pointer font-sans underline underline-offset-4">Details</summary>
                            {lastError}
                          </details>
                        )}
                      </span>
                    )}
                    {errorReport && (
                      <button
                        onClick={() => setShowErrorDetails(true)}
                        className="pointer-events-auto mx-auto mt-2 block underline underline-offset-4"
                        style={{ color: 'rgb(var(--accent-rgb))' }}
                      >
                        Details and how to fix
                      </button>
                    )}
                  </>
                ) : status === 'idle' ? (
                  voiceLocked
                    ? 'Voice is locked — see below'
                    : isLocalOwnerMode()
                      ? settings.wakeWordEnabled ? `Tap to wake ${THEIA_WORDMARK} · or say “${settings.wakeWord ?? 'Theia'}”` : `Tap to wake ${THEIA_WORDMARK}`
                      : settings.wakeWordEnabled ? 'Tap to wake · or say “Jarvis”' : 'Tap to wake'
                ) : null}
              </div>

              {/* The microphone is off but the call is still on: say so, and offer the way back (A114). */}
              {status === 'active' && micMuted && !voiceSetup && (
                <button
                  type="button"
                  className="jv-muted-badge pointer-events-auto mx-auto"
                  onClick={() => { sfx('click', 0.6); setMicrophoneMuted(false); }}
                  aria-label="Microphone muted. Unmute"
                >
                  <span className="jv-muted-badge-mark" aria-hidden />
                  Mic muted · tap to unmute
                </button>
              )}

              <TrialBadge />

              {status === 'error' && !voiceLocked && (
                <button 
                  onClick={() => start()}
                  className="jv-btn sm pointer-events-auto"
                >
                  Retry
                </button>
              )}
            </div>
          )}
        </motion.div>

        {showErrorDetails && errorReport && (
          <VoiceErrorDetails
            report={errorReport}
            onClose={() => setShowErrorDetails(false)}
            onRetry={() => void start()}
          />
        )}

        {/* Round Display — back button */}
        {roundDisplay && (
          <button
            className="jv-btn sm fixed top-4 z-[70] pointer-events-auto"
            style={{ left: 'calc(var(--chrome-left) + 16px)' }}
            onClick={() => window.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { page: 'home' } }))}
          >
            ‹ Home
          </button>
        )}
      </div>
      )}

      {/* Hidden Audio Element — always mounted even when visuals hidden */}
      <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />

      {/* X-Ray Widget */}
      <XrayWidget />

      {/* Camera Widget */}
      <CameraWidget />

      {/* Photo Widgets */}
      <AnimatePresence>
        {/* Pictures with a card of their own are shown by that card. */}
        {photos.filter((p) => !dashPhotoIds.current.has(p.id)).map((photo, i) => (
          <PhotoWidget
            key={photo.id}
            photo={photo}
            index={i}
            onDismiss={dismissPhoto}
          />
        ))}
      </AnimatePresence>

      {/* Files from memory that are also out on the home screen. */}
      <AnimatePresence>
        {!compact && !roundDisplay && dashFiles.map((file, i) => (
          <MemoryFileCard
            key={file.id}
            file={file}
            index={i}
            onStow={stowFile}
            onMoved={(f, pos) => { patchMemoryFile(f.id, { pos }, true).catch(() => {}); }}
            onOpen={openInMemory}
          />
        ))}
      </AnimatePresence>

      {/* Page ring around the reactor. Portalled so no ancestor can clip it or
          offset its fixed positioning. */}
      {mounted && createPortal(
        <AnimatePresence>
          {orbitAnchor && !compact && (
            <JarvisOrbitMenu key="orbit" anchor={orbitAnchor} onClose={() => setOrbitAnchor(null)} />
          )}
        </AnimatePresence>,
        document.body,
      )}

      {/* Right-click menu on the core */}
      {mounted && createPortal(
        <AnimatePresence>
          {coreMenu && <CoreMenu key="core-menu" at={coreMenu} onClose={() => setCoreMenu(null)} />}
        </AnimatePresence>,
        document.body,
      )}

      {/* Settings Modal */}
      <AnimatePresence>
        {isSettingsOpen && (
          <SettingsModal
            isOpen={isSettingsOpen}
            initialTab={settingsTab}
            onClose={() => { setIsSettingsOpen(false); setSettingsTab(undefined); }}
            onSave={handleSaveSettings}
            initialSettings={settings}
            dynamicFunctions={dynamicState.mcpFunctions.length > 0 || dynamicState.skillFunctions.length > 0
              ? [...dynamicState.mcpFunctions, ...dynamicState.skillFunctions]
              : []}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
