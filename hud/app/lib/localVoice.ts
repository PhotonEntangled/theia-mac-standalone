/**
 * A voice conversation run on this computer.
 *
 * The cloud voice services hear, think and speak in one connection. Here those
 * are separate parts, and this file is what joins them into a conversation:
 *
 *   microphone → helper (voice detector, speech-to-text) → "heard" text
 *   "heard" text → a streamed chat completion, with Jarvis's tools → sentences
 *   sentences → helper (Pocket TTS, the Jarvis voice) → audio → speakers
 *
 * The helper is the Python process the main process starts (electron/local-voice.ts).
 * The thinking goes through /api/voice/chat, which is billed to the signed-in
 * account like any other AI call.
 *
 * Turn-taking:
 *   - A pause ends the person's turn; the helper sends what was heard.
 *   - If they start talking while Jarvis is thinking or speaking, the helper
 *     sends "interrupt": the reply stops, and the history keeps only what was
 *     actually said aloud.
 *   - If they talk again before Jarvis has said or done anything, the two
 *     halves are joined into one message rather than answered separately.
 */

import { openMicrophone } from './microphone';

export interface LocalVoiceInfo {
  available: boolean;
  starting?: boolean;
  origin?: string;
  secret?: string;
  reason?: string;
  /** installing | starting | loading | ready | unavailable. Older builds of the main process omit it. */
  phase?: 'installing' | 'starting' | 'loading' | 'ready' | 'unavailable';
  detail?: string;
}

/** A tool in the shape the function registry already keeps (the Realtime shape). */
export interface VoiceTool {
  type: 'function';
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | ContentPart[] }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

/** What the microphone did during a call. No audio and no words, only counts and levels. */
export interface MicStats {
  /** What the system calls the microphone that opened. Shown to the person; never sent anywhere. */
  label: string;
  /** The chosen microphone was missing and the system default was used. */
  fallback: boolean;
  /** Loudest moment so far, 0 to 1. */
  peak: number;
  /** Times the voice detector thought someone started talking. */
  speechStarts: number;
  /** Of those, how many it dismissed as noise. */
  speechIgnored: number;
  /** Speech that produced no words. */
  nothingHeard: number;
  /** Speech that produced words. */
  heard: number;
  /** Stretches of speech joined to the one after them, because the person had only paused. */
  speechJoined: number;
  /** The longest anything said waited to be turned into words, in milliseconds. */
  slowestHearingMs: number;
  /** Problems the voice helper reported. */
  engineErrors: number;
}

/**
 * flat: no sound is arriving at all. quiet: a little sound, far below a voice, and nothing
 * that sounded like speech. unclear: sound arrives, but no words come out of it.
 */
export type MicProblem = 'flat' | 'quiet' | 'unclear';

/** A microphone that is plugged in and alive is never this quiet for this long. */
const FLAT_PEAK = 0.003;
const FLAT_AFTER_MS = 8_000;
/**
 * Every call that heard its person peaked above 0.16; the ones that never did sat near 0.01.
 * Someone who is simply not talking yet looks the same, so this one is worded as a question.
 */
const QUIET_PEAK = 0.03;
const QUIET_AFTER_MS = 12_000;
/** This many stretches of speech with no words between them. */
const UNCLEAR_AFTER = 3;
/** This many stretches of speech still waiting to become words, with none heard yet. */
const UNHEARD_AFTER = 4;

export interface LocalVoiceOptions {
  origin: string;
  secret: string;
  /** Identifies this call to the account server for per-minute billing. */
  callId: string;
  /** The system prompt, placeholders already filled in. */
  instructions: string;
  /** Spoken as the opening line. Leave out to have Jarvis greet in his own words. */
  greeting?: string | null;
  suppressGreeting?: boolean;
  startMuted?: boolean;
  /** The microphone chosen in Settings. Left out, the system default is used. */
  mic?: { deviceId?: string | null; label?: string | null } | null;
  /** The microphone looks wrong (see MicProblem). At most once per kind, per call. */
  onMicProblem?: (problem: MicProblem, stats: MicStats) => void;
  /** Which prepared voice to speak with: a persona's `voice` from app/lib/theme.ts. Jarvis's when missing. */
  voice?: string;
  /** Settings → Voice → Speed. 'fast' hears with a smaller model: quicker on a slow computer, less exact. */
  hearing?: 'accurate' | 'fast';
  /** Settings → Voice → Speed. True asks for quicker replies that reason less. */
  swift?: boolean;
  speed?: 'auto' | 'swift' | 'value' | 'reasoning';
  /** The earlier conversation, carried over from previous sessions. */
  priorConversation?: string | null;
  /**
   * Built fresh for every reply and attached to the end of the request (what
   * is on screen, matching memories). Not kept in the history.
   */
  getLiveContext?: (userText: string) => Promise<string>;
  /** Read fresh for every reply, so tools that load later are included. */
  getTools: () => VoiceTool[];
  runTool: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  /**
   * Checked before anything is sent to the model. When what was heard is one of
   * the user's scripted cues, this plays it and returns the line that was
   * spoken ('' when it is silent); the model is not asked at all, so it cannot
   * add words of its own or say the line a second time. Null means carry on.
   */
  shortcut?: (heard: string) => string | null;
  onTranscript: (role: 'user' | 'jarvis', text: string) => void;
  /**
   * Something went wrong mid-conversation. The session carries on. `failure`
   * is given when it was a reply that failed, so the caller can show a paywall
   * or notice; the session has already said a short line about it by then.
   */
  onError: (message: string, failure?: VoiceFailure) => void;
  /** The session cannot continue (the helper went away). */
  onEnded: (reason: string) => void;
  /** Something worth a line in the Trace that is not an error (A71: the helper is listening by loudness alone). */
  onNotice?: (message: string) => void;
  /**
   * The token counts one model call ended with, for the metering heartbeat
   * (A68). Counts only. Not called when the reply carried no usage.
   */
  onUsage?: (usage: VoiceUsage) => void;
  /** Fires whenever the JEV turn-gate buffer enters, updates, or clears a held thought. */
  onTurnGateChange?: (state: VoiceTurnGateState) => void;
  /** Fires when ambient/background speech is filtered out before entering chat history. */
  onAmbientIgnored?: (text: string, reason: string) => void;
  turnGateEnabled?: boolean;
  turnGateBackchannelEnabled?: boolean;
  turnGateBackchannelMs?: number;
}

interface Reply {
  id: number;
  abort: AbortController;
  cancelled: boolean;
  /** Every sentence handed to the voice, across all rounds of this reply. */
  sentences: string[];
  /** Index in `sentences` where the current round's text starts. */
  roundFirst: number;
  /** Where this round's assistant message sits in the history, once it is complete. */
  assistantIndex: number | null;
  /** Where the user's message sits, when this reply answers one. */
  userIndex: number | null;
  fromSpeech: boolean;
  toolsRan: boolean;
  /** Stage times for a reply that answers speech, until its first audio plays. */
  timing: TurnInProgress | null;
}

interface Scheduled {
  reply: number;
  i: number;
  start: number;
}

import { ensureMicAccess } from './micPermission';
import { turnFirstAudio, turnFirstText, turnHeard, type TurnInProgress } from './voiceLatency';
import { voiceTurnTimed } from './telemetry';
import { readUsage, type VoiceUsage } from './voiceUsage';
import { VoiceReplyError, toVoiceFailure, voiceFailureKind, voiceFailureLine, type VoiceFailure } from './voiceFailure';
import { HelperHealth, LocalVoiceHelperError, detectorNotice, type HelperPath } from './voiceSwitch';
import { replyFormNotice, shrinkFinishedResults } from './voiceHistory';
import { outOfRounds, outOfRoundsLine } from './roundBudget';
import {
  isProviderStreamFault,
  isUnfulfilledActionClaim,
  parseToolArgumentsSafe,
  shouldPreserveToolResults,
} from './voiceGuard';
import {
  VoiceTurnBuffer,
  evaluateTurnGate,
  hasExplicitWakeWord,
  isFlushCommand,
  isScratchCommand,
  type VoiceTurnGateState,
} from './voiceTurnGate';

const MAX_TOOL_RESULT_CHARS = 24_000;
const KEEP_MESSAGES = 60;
const KEEP_IMAGES = 4;

// ───────────────────────────── sentence cutting ─────────────────────────────

const ABBREVIATIONS = new Set(['mr', 'mrs', 'ms', 'dr', 'st', 'vs', 'etc', 'e.g', 'i.e', 'no']);
const CLAUSE_BREAK = /[,;:—–]\s+/g;

/** Turns streamed text into speakable pieces, as early as is sensible. */
class Splitter {
  private buf = '';
  private first = true;

  feed(text: string): string[] {
    this.buf += text;
    const out: string[] = [];
    for (;;) {
      let cut: number | null = null;
      const ends = /[.!?…]+["')\]]*\s+/g;
      let match: RegExpExecArray | null;
      while ((match = ends.exec(this.buf))) {
        const words = this.buf.slice(0, match.index).split(/\s+/);
        const last = (words[words.length - 1] ?? '').toLowerCase().replace(/\.+$/, '');
        const initial = last.length === 1 && /[a-z]/.test(last) && last !== 'i';
        if (ABBREVIATIONS.has(last) || initial) continue;
        cut = match.index + match[0].length;
        break;
      }
      if (cut === null) {
        // No sentence end yet. Start speaking sooner on a long opening clause, and
        // never let one piece grow so long that it stalls the voice.
        const limit = this.first ? 70 : 240;
        if (this.buf.length > limit) {
          let lastBreak = -1;
          CLAUSE_BREAK.lastIndex = 0;
          let clause: RegExpExecArray | null;
          while ((clause = CLAUSE_BREAK.exec(this.buf))) {
            const end = clause.index + clause[0].length;
            if (end >= 30) lastBreak = end;
          }
          if (lastBreak > 0) cut = lastBreak;
          else if (this.buf.length > 240) {
            const space = this.buf.lastIndexOf(' ', 240);
            if (space > 0) cut = space + 1;
          }
        }
      }
      if (cut === null) return out;
      const piece = this.buf.slice(0, cut).trim();
      this.buf = this.buf.slice(cut);
      this.first = false;
      if (piece) out.push(piece);
    }
  }

  flush(): string[] {
    const piece = this.buf.trim();
    this.buf = '';
    return piece ? [piece] : [];
  }
}

/** What the voice should actually say: no markup, no stray whitespace. */
function speakable(text: string): string {
  return text.replace(/[*_#`>|]+/g, '').replace(/\s+/g, ' ').trim();
}

// ─────────────────────────────── the session ───────────────────────────────

/** Asks the helper whether its models are loaded. Never throws. */
export async function probeLocalVoice(
  info: LocalVoiceInfo,
): Promise<{ ready: boolean; loading?: boolean; detail: string }> {
  if (!info.available || !info.origin || !info.secret) {
    return { ready: false, detail: info.reason ?? 'The local voice helper is not running.' };
  }
  try {
    const res = await fetch(`${info.origin}/status`, {
      headers: { Authorization: `Bearer ${info.secret}` },
      cache: 'no-store',
    });
    if (!res.ok) return { ready: false, detail: `The local voice helper answered ${res.status}.` };
    const body = (await res.json()) as {
      ready?: boolean;
      failed?: boolean;
      voice?: { detail?: string; state?: string };
      ears?: { detail?: string; state?: string };
    };
    if (body.ready) return { ready: true, detail: 'ready' };
    const waiting = body.voice?.state !== 'ready' ? body.voice : body.ears;
    return { ready: false, loading: !body.failed, detail: waiting?.detail ?? 'The local voice is still loading.' };
  } catch {
    return { ready: false, detail: 'The local voice helper did not answer.' };
  }
}

export class LocalVoiceSession {
  status: 'connecting' | 'connected' | 'disconnected' = 'connecting';
  /**
   * A copy of Jarvis's voice, for metering. The session plays the voice itself,
   * straight to the speakers. Do not play this stream as well: an audio element
   * fed a live stream stretches and squeezes it to keep in step (slow at the
   * start of a sentence, fast at the end), and it would be heard twice.
   */
  outputStream: MediaStream | null = null;

  private readonly options: LocalVoiceOptions;
  private readonly auth: Record<string, string>;
  private messages: ChatMessage[] = [];
  /** Context that arrived mid-reply. Added at the next point where the history allows it. */
  private pending: ChatMessage[] = [];
  private reply: Reply | null = null;
  /** The last reply that finished thinking; it may still be coming out of the speakers. */
  private lastReply: Reply | null = null;
  private replyCount = 0;
  private chain: Promise<void> = Promise.resolve();
  private carry = '';
  private muted = false;
  private stopped = false;

  private ctx: AudioContext | null = null;
  private micStream: MediaStream | null = null;
  private analyser: AnalyserNode | null = null;
  private levels = new Uint8Array(256);
  private outGain: GainNode | null = null;
  private sources: AudioBufferSourceNode[] = [];
  private schedule: Scheduled[] = [];
  private nextStart = 0;
  private playingUntil = 0;
  private outbox: Int16Array[] = [];
  private sending = false;
  private eventsAbort: AbortController | null = null;
  private speakChain: Promise<void> = Promise.resolve();
  private pendingSentences = new Set<string>();
  private liveNote = '';
  private mic: MicStats = { label: '', fallback: false, peak: 0, speechStarts: 0, speechIgnored: 0, nothingHeard: 0, heard: 0, engineErrors: 0, speechJoined: 0, slowestHearingMs: 0 };
  /** Loudest moment while Jarvis was quiet: his own voice in the room does not count as the person. */
  private listeningPeak = 0;
  /** Loudest sample since the level was last read, 0 to 1. */
  private recentPeak = 0;
  /** Time spent listening with the microphone on, for the flat-microphone check. */
  private listenedMs = 0;
  /** Numbers that say why a call heard nothing. Counts, levels and switches only: no audio, no words, no names. */
  private diag = {
    startedAt: Date.now(), frames: 0, levelSum: 0, clipped: 0, firstSpeechMs: -1, firstHeardMs: -1,
    trackMuted: false, trackEnded: false, deviceChanges: 0, micPostsFailed: 0, eventStreamDrops: 0,
    sampleRate: 0, echo: null as boolean | null, noise: null as boolean | null, gain: null as boolean | null,
    detector: '', contextState: '', hearing: 'accurate',
  };
  private onDeviceChange = () => { this.diag.deviceChanges += 1; };
  private micWarned = new Set<MicProblem>();
  /** `/mic` and `/speak` requests that failed in a row (A71). */
  private health = new HelperHealth();
  private ended = false;
  private detectorReported = false;
  /** The request form the last answer said it was sent in, "lean" or "plain …" (A72). */
  private replyForm: string | null = null;
  private spoke = false;
  private readonly turnBuffer: VoiceTurnBuffer;

  constructor(options: LocalVoiceOptions) {
    this.options = options;
    this.auth = { Authorization: `Bearer ${options.secret}` };
    this.muted = Boolean(options.startMuted);
    this.messages.push({ role: 'system', content: options.instructions });
    if (options.priorConversation) this.messages.push({ role: 'system', content: options.priorConversation });
    this.turnBuffer = new VoiceTurnBuffer({
      backchannelEnabled: options.turnGateBackchannelEnabled ?? true,
      backchannelMs: options.turnGateBackchannelMs,
      onChange: (state) => this.options.onTurnGateChange?.(state),
      onBackchannel: () => {
        if (this.status === 'connected' && !this.busy()) {
          void this.post('/play-cue', {});
        }
      },
    });
  }

  // ── the handle the rest of Jarvis uses ──

  getId(): string {
    return this.options.callId;
  }

  /** What the microphone has done so far in this call. */
  getMicStats(): MicStats {
    return { ...this.mic };
  }

  /** What the microphone and the listener did, for the report sent when the call ends. */
  getDiagnostics(): Record<string, number | boolean | string> {
    const d = this.diag;
    const m = this.mic;
    const out: Record<string, number | boolean | string> = {
      listening_peak: Math.round(this.listeningPeak * 1000) / 1000,
      noise_floor: d.frames ? Math.round((d.levelSum / d.frames) * 10000) / 10000 : 0,
      clipped_pct: d.frames ? Math.round((d.clipped / d.frames) * 1000) / 10 : 0,
      listened_secs: Math.round(this.listenedMs / 1000),
      first_speech_secs: d.firstSpeechMs < 0 ? -1 : Math.round(d.firstSpeechMs / 1000),
      first_heard_secs: d.firstHeardMs < 0 ? -1 : Math.round(d.firstHeardMs / 1000),
      // Speech that was still on its way to becoming words when the call ended.
      unresolved: Math.max(0, m.speechStarts - m.speechIgnored - m.speechJoined - m.nothingHeard - m.heard),
      track_muted: d.trackMuted,
      track_ended: d.trackEnded,
      device_changes: d.deviceChanges,
      mic_posts_failed: d.micPostsFailed,
      sample_rate: d.sampleRate,
      started_muted: Boolean(this.options.startMuted),
    };
    if (d.echo !== null) out.echo_cancel = d.echo;
    if (d.noise !== null) out.noise_suppress = d.noise;
    if (d.gain !== null) out.auto_gain = d.gain;
    if (d.detector) out.detector = d.detector.slice(0, 40);
    // Which speed choices this call ran with, so their effect on the timings can be seen.
    out.hearing = d.hearing;
    out.mind = this.options.swift ? 'swift' : 'reasoning';
    if (d.contextState) out.audio_context = d.contextState;
    return out;
  }

  /** 0–1, the loudest the microphone has been since this was last asked. */
  getInputLevel(): number {
    const level = this.recentPeak;
    this.recentPeak = 0;
    return level;
  }

  private warnMic(problem: MicProblem): void {
    if (this.micWarned.has(problem) || this.stopped) return;
    this.micWarned.add(problem);
    try { this.options.onMicProblem?.(problem, this.getMicStats()); } catch { /* a notice must not end the call */ }
  }

  /** 0–1, how loud Jarvis is right now. */
  getOutputVolume(): number {
    if (!this.analyser || !this.isPlaying()) return 0;
    this.analyser.getByteFrequencyData(this.levels);
    let sum = 0;
    for (let i = 0; i < this.levels.length; i++) sum += this.levels[i];
    return Math.min(1, sum / this.levels.length / 128);
  }

  /** Something for Jarvis to answer that was not spoken: a prompt, a tool's outcome. */
  sendUserMessage(text: string, opts?: { mode?: 'text' | 'voice'; images?: string[] }): void {
    const trimmed = text.trim();
    const images = (opts?.images ?? []).filter((u) => typeof u === 'string' && u.startsWith('data:image/'));
    if ((!trimmed && images.length === 0) || this.status === 'disconnected') return;
    const content: ChatMessage['content'] =
      images.length > 0
        ? [
            { type: 'text', text: trimmed || 'Please inspect the attached image(s).' },
            ...images.map((url): ContentPart => ({ type: 'image_url', image_url: { url } })),
          ]
        : trimmed;
    this.enqueue({ role: 'user', content }, false, null, opts?.mode ?? 'voice');
  }

  /** Something Jarvis should know but not answer. */
  sendContextualUpdate(text: string): void {
    const trimmed = text.trim();
    if (!trimmed || this.status === 'disconnected') return;
    this.pending.push({ role: 'system', content: trimmed });
  }

  /** Context from the person that carries images (photos dropped on the HUD). */
  addUserContext(text: string, imageDataUrls: string[] = []): void {
    if (this.status === 'disconnected') return;
    this.pending.push({
      role: 'user',
      content: [
        { type: 'text', text },
        ...imageDataUrls.map((url): ContentPart => ({ type: 'image_url', image_url: { url } })),
      ],
    });
  }

  /** What he is doing right now, for the screen (A114). Reads state only; nothing is sent. */
  signals(): { playing: boolean; replying: boolean } {
    return { playing: this.isPlaying(), replying: this.reply !== null };
  }

  /** Whether the JEV turn-gate is currently holding an unfinished user thought. */
  isHoldingThought(): boolean {
    return this.turnBuffer.isHolding();
  }

  /** Sends any held thought immediately to the assistant. */
  sendHeldThought(): void {
    const combined = this.turnBuffer.flushWith('');
    if (combined) this.submitHeardText(combined, null);
  }

  /** Discards any held thought without sending it. */
  clearHeldThought(): void {
    this.turnBuffer.clear();
  }

  /** Rescues a previously ignored ambient utterance and sends it as a real turn. */
  rescueIgnoredUtterance(text: string): void {
    const clean = text.trim();
    if (clean) this.submitHeardText(clean, null);
  }

  /** Whether the helper has voiced anything in this call: a call that never spoke was not a working one (A71). */
  hasSpoken(): boolean {
    return this.spoke;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.micStream?.getAudioTracks().forEach((track) => { track.enabled = !muted; });
    if (muted) this.outbox = [];
    void this.post('/settings', { muted });
  }

  // ── starting and stopping ──

  async start(): Promise<void> {
    // The desktop app asks for the microphone here, when a call starts, not at launch.
    await ensureMicAccess();
    if (this.stopped) return;
    const opened = await openMicrophone(this.options.mic, {
      channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true,
    });
    this.micStream = opened.stream;
    this.mic.label = opened.label;
    this.mic.fallback = opened.fallback;
    if (this.stopped) {
      // Hung up while the permission prompt was showing.
      this.micStream.getTracks().forEach((track) => track.stop());
      this.micStream = null;
      return;
    }
    this.micStream.getAudioTracks().forEach((track) => { track.enabled = !this.muted; });
    try {
      const track = this.micStream.getAudioTracks()[0];
      if (track) {
        const set = track.getSettings();
        this.diag.sampleRate = set.sampleRate ?? 0;
        this.diag.echo = set.echoCancellation ?? null;
        this.diag.noise = set.noiseSuppression ?? null;
        this.diag.gain = set.autoGainControl ?? null;
        // Muted here means the system is withholding sound (a hardware switch, a privacy setting).
        this.diag.trackMuted = track.muted;
        track.addEventListener('mute', () => { this.diag.trackMuted = true; });
        track.addEventListener('ended', () => { if (!this.stopped) this.diag.trackEnded = true; });
      }
      navigator.mediaDevices.addEventListener('devicechange', this.onDeviceChange);
    } catch { /* diagnostics only */ }

    const ctx = new AudioContext();
    this.ctx = ctx;
    void ctx.resume();
    await ctx.audioWorklet.addModule('/voice-tap.js');
    if (this.stopped) return;

    const tap = new AudioWorkletNode(ctx, 'voice-tap', { numberOfOutputs: 1, outputChannelCount: [1] });
    const silent = ctx.createGain();
    silent.gain.value = 0;                 // keeps the tap running without playing the microphone back
    ctx.createMediaStreamSource(this.micStream).connect(tap);
    tap.connect(silent);
    silent.connect(ctx.destination);
    tap.port.onmessage = (event: MessageEvent<Int16Array>) => {
      if (this.muted || this.status === 'disconnected') return;
      const frame = event.data;
      let loudest = 0;
      for (let i = 0; i < frame.length; i += 4) {
        const v = frame[i] < 0 ? -frame[i] : frame[i];
        if (v > loudest) loudest = v;
      }
      const level = loudest / 32768;
      if (level > this.mic.peak) this.mic.peak = level;
      if (level > this.recentPeak) this.recentPeak = level;
      // Only time when Jarvis is quiet counts: echo cancelling flattens the
      // microphone while he talks, and that is not a broken microphone.
      if (this.status === 'connected' && !this.busy()) {
        this.listenedMs += (frame.length / 16000) * 1000;
        if (level > this.listeningPeak) this.listeningPeak = level;
        this.diag.frames += 1;
        this.diag.levelSum += level;
        if (level >= 0.98) this.diag.clipped += 1;
        if (this.diag.frames === 1) this.diag.contextState = ctx.state;
        if (this.mic.heard === 0) {
          if (this.listenedMs >= FLAT_AFTER_MS && this.mic.peak < FLAT_PEAK) this.warnMic('flat');
          else if (this.listenedMs >= QUIET_AFTER_MS && this.listeningPeak < QUIET_PEAK && this.mic.speechStarts === 0) this.warnMic('quiet');
        }
      }
      this.outbox.push(frame);
      void this.pump();
    };

    this.outGain = ctx.createGain();
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 512;
    const relay = ctx.createMediaStreamDestination();
    this.outGain.connect(ctx.destination);
    this.outGain.connect(this.analyser);
    this.outGain.connect(relay);
    this.outputStream = relay.stream;

    // A helper that refuses or does not answer here cannot hold a call: say so, and the backup voice is tried (A71).
    await this.post('/stop', {}, true);
    // The persona's own voice when it is installed; the helper keeps the Jarvis voice when it is not.
    await this.post('/settings', { muted: this.muted, busy: false, voice: this.options.voice ?? 'jarvis' }, true);
    if (this.stopped) return;
    // Not waited for: the helper keeps hearing with what it has until the other recogniser is ready.
    void this.chooseHearing();
    void this.listen();
    this.status = 'connected';

    if (this.options.suppressGreeting) return;
    const greeting = this.options.greeting?.trim();
    if (greeting) {
      // A fixed opening line is spoken as written; there is nothing to think about.
      const reply = this.newReply(false);
      this.lastReply = reply;
      this.messages.push({ role: 'assistant', content: greeting });
      reply.assistantIndex = this.messages.length - 1;   // so an interruption trims this line, not adds one
      this.options.onTranscript('jarvis', greeting);
      const splitter = new Splitter();
      for (const piece of [...splitter.feed(`${greeting} `), ...splitter.flush()]) this.say(reply, piece);
    } else {
      this.pending.push({ role: 'system', content: 'The conversation has just started. Greet the user briefly, in character.' });
      this.enqueue(null, false);
    }
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.status = 'disconnected';
    this.turnBuffer.destroy();
    this.interrupt(false);
    this.eventsAbort?.abort();
    try { navigator.mediaDevices.removeEventListener('devicechange', this.onDeviceChange); } catch { /* nothing to undo */ }
    this.micStream?.getTracks().forEach((track) => track.stop());
    this.micStream = null;
    this.outbox = [];
    void this.post('/settings', { busy: false });
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
  }

  // ── talking to the helper ──

  /** Asks the helper for the accurate or the fast recogniser, and notes which one it is really using. */
  private async chooseHearing(): Promise<void> {
    try {
      const res = await fetch(`${this.options.origin}/settings`, {
        method: 'POST',
        headers: { ...this.auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ hearing: this.options.hearing ?? 'accurate' }),
      });
      const now = (await res.json().catch(() => null)) as { hearing?: unknown } | null;
      // A helper from before this setting answers without the field: it hears the accurate way.
      this.diag.hearing = now?.hearing === 'fast' ? 'fast' : 'accurate';
    } catch {
      // The helper has gone away; the event stream deals with that.
    }
  }

  private async post(path: string, body: unknown, must = false): Promise<void> {
    let status = 0;
    let ok = false;
    try {
      const res = await fetch(`${this.options.origin}${path}`, {
        method: 'POST',
        headers: { ...this.auth, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      status = res.status;
      ok = res.ok;
    } catch {
      // The event stream notices a helper that has gone away; `noteHelper` one that stays up but stops answering.
    }
    if (must && !ok && !this.stopped) {
      throw new LocalVoiceHelperError(
        status > 0 ? `The local voice helper answered ${status} to ${path}.` : `The local voice helper did not answer ${path}.`,
      );
    }
    if (path === '/speak') this.noteHelper('/speak', ok, status);
  }

  /** Repeated `/mic` or `/speak` failures mean the helper has stopped, even with its event stream still open (A71). */
  private noteHelper(path: HelperPath, ok: boolean, status: number): void {
    if (this.status !== 'connected') return;
    const reason = this.health.note(path, ok, status);
    if (reason) this.end(reason);
  }

  /** Tells the caller, once, that this session cannot continue. */
  private end(reason: string): void {
    if (this.ended || this.status !== 'connected') return;
    this.ended = true;
    this.options.onEnded(reason);
  }

  private busy(): boolean {
    return this.reply !== null || this.pendingSentences.size > 0 || this.isPlaying();
  }

  /** Sends whatever microphone audio has piled up, one request at a time, in order. */
  private async pump(): Promise<void> {
    if (this.sending) return;
    this.sending = true;
    while (this.outbox.length > 0 && this.status === 'connected' && !this.muted) {
      const parts = this.outbox.splice(0);
      const all = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const part of parts) {
        all.set(part, at);
        at += part.length;
      }
      let status = 0;
      let ok = false;
      try {
        const res = await fetch(`${this.options.origin}/mic`, {
          method: 'POST',
          headers: { ...this.auth, 'Content-Type': 'application/octet-stream', 'X-Busy': this.busy() ? '1' : '0' },
          body: all.buffer,
        });
        status = res.status;
        ok = res.ok;
      } catch {
        // A dropped fraction of a second, unless it keeps happening.
        this.diag.micPostsFailed += 1;
      }
      this.noteHelper('/mic', ok, status);
    }
    this.sending = false;
  }

  private async listen(): Promise<void> {
    const abort = new AbortController();
    this.eventsAbort = abort;
    try {
      const res = await fetch(`${this.options.origin}/events`, { headers: this.auth, signal: abort.signal });
      if (!res.ok || !res.body) throw new Error(`events ${res.status}`);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffered = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffered += decoder.decode(value, { stream: true });
        let newline: number;
        while ((newline = buffered.indexOf('\n')) >= 0) {
          const line = buffered.slice(0, newline);
          buffered = buffered.slice(newline + 1);
          if (!line) continue;
          try {
            this.handle(JSON.parse(line) as Record<string, unknown>);
          } catch (err) {
            console.error('[local-voice] Could not handle an event:', err);
          }
        }
      }
    } catch {
      // Falls through to the same ending as a stream that closed.
    }
    if (!abort.signal.aborted) this.end('The local voice helper stopped.');
  }

  private handle(event: Record<string, unknown>): void {
    switch (event.type) {
      case 'interrupt':
        this.interrupt(true);
        return;
      case 'speech_start':
        // Someone has begun to speak. Standby wakes on this.
        window.dispatchEvent(new CustomEvent('jarvis:speech-start'));
        return;
      case 'heard': {
        let text = String(event.text ?? '').trim();
        if (!text) return;
        this.mic.heard += 1;
        if (this.diag.firstHeardMs < 0) this.diag.firstHeardMs = Date.now() - this.diag.startedAt;
        const took = (Number(event.stt_ms) || 0) + (Number(event.queued_ms) || 0);
        if (took > this.mic.slowestHearingMs) this.mic.slowestHearingMs = Math.round(took);
        if (this.carry) {
          text = `${this.carry} ${text}`;
          this.carry = '';
        }
        if (this.options.turnGateEnabled === false) {
          this.submitHeardText(text, event);
          return;
        }
        void this.routeHeardThroughTurnGate(text, event);
        return;
      }
      case 'cue_audio': {
        if (this.busy()) return;
        this.play(-1, 0, String(event.pcm ?? ''), Number(event.sr) || 24000);
        return;
      }
      case 'audio': {
        const id = Number(event.reply);
        const live = this.reply?.id === id || (this.lastReply?.id === id && !this.lastReply.cancelled);
        if (!live) return;
        this.spoke = true;
        const startsIn = this.play(id, Number(event.i), String(event.pcm ?? ''), Number(event.sr) || 24000);
        const turn = (this.reply?.id === id ? this.reply : this.lastReply)?.timing;
        if (turn && !turn.done && startsIn !== null) {
          // Recorded on this computer and counted into the call's medians. Numbers only.
          const timing = turnFirstAudio(turn, event, performance.now(), startsIn * 1000);
          if (timing) {
            window.electron?.voiceTurnTiming?.({ ...timing });
            voiceTurnTimed(timing);
          }
        }
        return;
      }
      case 'sentence_done': {
        this.pendingSentences.delete(`${Number(event.reply)}:${Number(event.i)}`);
        return;
      }
      case 'speech_start': {
        this.mic.speechStarts += 1;
        if (this.diag.firstSpeechMs < 0) this.diag.firstSpeechMs = Date.now() - this.diag.startedAt;
        // Speech keeps arriving and none of it has become words: say so instead of sitting silent.
        const waiting = this.mic.speechStarts - this.mic.speechIgnored - this.mic.speechJoined - this.mic.nothingHeard;
        if (this.mic.heard === 0 && waiting > UNHEARD_AFTER) this.warnMic('unclear');
        return;
      }
      case 'speech_joined':
        this.mic.speechJoined += 1;
        return;
      case 'speech_ignored':
        this.mic.speechIgnored += 1;
        return;
      case 'nothing_heard':
        this.mic.nothingHeard += 1;
        if (this.mic.heard === 0 && this.mic.nothingHeard >= UNCLEAR_AFTER) this.warnMic('unclear');
        return;
      case 'error':
        this.mic.engineErrors += 1;
        this.options.onError(String(event.message ?? 'The local voice reported a problem.'));
        return;
      case 'status': {
        if (typeof event.detector === 'string') this.diag.detector = event.detector;
        if (event.failed) {
          this.end('The local voice could not load its models.');
          return;
        }
        const notice = this.detectorReported ? null : detectorNotice(event);
        if (notice) {
          this.detectorReported = true;
          this.options.onNotice?.(notice);
        }
        return;
      }
      default:
        return;
    }
  }

  private async routeHeardThroughTurnGate(text: string, event: Record<string, unknown>): Promise<void> {
    if (this.turnBuffer.isHolding()) {
      if (isScratchCommand(text)) {
        this.turnBuffer.clear();
        return;
      }
      if (isFlushCommand(text)) {
        const combined = this.turnBuffer.flushWith('');
        if (combined) this.submitHeardText(combined, event);
        return;
      }
    }

    const recentTurns = this.messages
      .filter((m): m is { role: 'user' | 'assistant'; content: string } =>
        (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string',
      )
      .slice(-3)
      .map((m) => ({ role: m.role, text: m.content }));

    const rmsNum = Number(event.rms_db);
    const speechNum = Number(event.speech_ms);
    const simNum = Number(event.speaker_similarity);
    const pauseNum = Number(event.waited_ms);

    const outcome = await evaluateTurnGate({
      transcript: text,
      pendingDraft: this.turnBuffer.getDraft() || undefined,
      recentTurns,
      pauseMs: Number.isFinite(pauseNum) && pauseNum > 0 ? pauseNum : undefined,
      rmsDb: Number.isFinite(rmsNum) ? rmsNum : undefined,
      speechMs: Number.isFinite(speechNum) && speechNum > 0 ? speechNum : undefined,
      speakerSimilarity: Number.isFinite(simNum) ? simNum : undefined,
      explicitWakeWord: hasExplicitWakeWord(text),
    });

    if (this.stopped || this.status !== 'connected') return;

    if (outcome.decision === 'ignore_ambient') {
      this.turnBuffer.recordIgnored(text, outcome.reason);
      this.options.onAmbientIgnored?.(text, outcome.reason);
      return;
    }
    if (outcome.decision === 'hold_thought') {
      this.turnBuffer.appendHold(text, false);
      return;
    }
    if (outcome.decision === 'backchannel_wait') {
      this.turnBuffer.appendHold(text, true);
      return;
    }
    const combined = this.turnBuffer.flushWith(text);
    if (combined) this.submitHeardText(combined, event);
  }

  private submitHeardText(text: string, event: Record<string, unknown> | null): void {
    this.options.onTranscript('user', text);
    // Anything still running is over: the person has said something new.
    this.interrupt(false);
    const scripted = this.options.shortcut?.(text) ?? null;
    if (scripted !== null) {
      // Kept in the history so he knows what was said, without a reply of his own.
      this.pending.push(
        { role: 'user', content: text },
        { role: 'assistant', content: scripted || '(Done, without speaking.)' },
      );
      return;
    }
    this.enqueue(
      { role: 'user', content: text },
      true,
      event ? turnHeard(event, performance.now()) : null,
    );
  }

  // ── playback ──

  private isPlaying(): boolean {
    return this.ctx !== null && this.ctx.currentTime < this.playingUntil;
  }

  /** Schedules one piece of audio. Returns how many seconds from now it starts, or null if nothing was played. */
  private play(reply: number, index: number, pcm: string, sampleRate: number): number | null {
    const ctx = this.ctx;
    if (!ctx || !this.outGain || !pcm) return null;
    const raw = atob(pcm);
    const count = raw.length / 2;
    const buffer = ctx.createBuffer(1, count, sampleRate);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < count; i++) {
      let sample = raw.charCodeAt(i * 2) | (raw.charCodeAt(i * 2 + 1) << 8);
      if (sample >= 32768) sample -= 65536;
      channel[i] = sample / 32768;
    }
    const at = Math.max(ctx.currentTime + 0.03, this.nextStart);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.outGain);
    source.start(at);
    source.onended = () => {
      const position = this.sources.indexOf(source);
      if (position >= 0) this.sources.splice(position, 1);
    };
    this.sources.push(source);
    this.schedule.push({ reply, i: index, start: at });
    if (this.schedule.length > 400) this.schedule.splice(0, 200);
    this.nextStart = this.playingUntil = at + buffer.duration;
    return at - ctx.currentTime;
  }

  private silence(): void {
    this.pendingSentences.clear();
    for (const source of this.sources) {
      try { source.stop(); } catch { /* not started, or already finished */ }
    }
    this.sources = [];
    this.schedule = [];
    this.nextStart = 0;
    this.playingUntil = 0;
  }

  /** The last sentence of this reply that has started coming out of the speakers, or -1. */
  private spokenIndex(reply: number): number {
    if (!this.ctx) return -1;
    const now = this.ctx.currentTime;
    let index = -1;
    for (const entry of this.schedule) {
      if (entry.reply === reply && entry.start <= now && entry.i > index) index = entry.i;
    }
    return index;
  }

  // ── replies ──

  private newReply(fromSpeech: boolean): Reply {
    this.replyCount += 1;
    return {
      id: this.replyCount,
      abort: new AbortController(),
      cancelled: false,
      sentences: [],
      roundFirst: 0,
      assistantIndex: null,
      userIndex: null,
      fromSpeech,
      toolsRan: false,
      timing: null,
    };
  }

  private say(reply: Reply, sentence: string): void {
    const text = speakable(sentence);
    if (!text || reply.cancelled) return;
    const index = reply.sentences.push(text) - 1;
    const key = `${reply.id}:${index}`;
    this.pendingSentences.add(key);
    // In order: the helper voices sentences in the order they arrive.
    this.speakChain = this.speakChain.then(async () => {
      if (reply.cancelled) {
        this.pendingSentences.delete(key);
        return;
      }
      await this.post('/speak', { reply: reply.id, i: index, text });
    });
  }

  /** Replies run one after another. Speech cuts the line by interrupting first. */
  private enqueue(
    message: ChatMessage | null,
    fromSpeech: boolean,
    timing: TurnInProgress | null = null,
    mode: 'text' | 'voice' = 'voice',
  ): void {
    this.chain = this.chain
      .then(() => (this.status === 'connected' ? this.run(message, fromSpeech, timing, mode) : undefined))
      .catch((err) => {
        console.error('[local-voice] A reply failed:', err);
      });
  }

  /** Adds queued context at a point where the history is in a valid order. */
  private flushPending(): void {
    if (this.pending.length === 0) return;
    this.messages.push(...this.pending);
    this.pending = [];
  }

  /**
   * Drops the oldest part of a long conversation. Only called between replies,
   * because a reply in progress remembers positions in the history.
   */
  private trimHistory(): void {
    const [system, ...rest] = this.messages;
    if (rest.length <= KEEP_MESSAGES * 2) return;
    let start = rest.length - KEEP_MESSAGES;
    // Never start on a tool result or a reply: both need what came before them.
    while (start < rest.length && rest[start].role !== 'user') start += 1;
    if (start < rest.length) this.messages = [system, ...rest.slice(start)];
  }

  private async run(
    message: ChatMessage | null,
    fromSpeech: boolean,
    timing: TurnInProgress | null = null,
    mode: 'text' | 'voice' = 'voice',
  ): Promise<void> {
    this.trimHistory();
    const reply = this.newReply(fromSpeech);
    reply.timing = timing;
    this.reply = reply;
    this.flushPending();
    if (message) {
      this.messages.push(message);
      reply.userIndex = this.messages.length - 1;
    }
    let answered = false;
    let lastFinishReason: string | null = null;
    let recoveryNudges = 0;
    let speedOverride: 'reasoning' | 'fallback' | undefined = undefined;
    try {
      // What is on screen and what he remembers about this, for this reply only.
      this.liveNote = '';
      if (this.options.getLiveContext) {
        const said = message && message.role === 'user'
          ? (typeof message.content === 'string' ? message.content : message.content.map((p) => (p.type === 'text' ? p.text : '')).join(' '))
          : '';
        try {
          this.liveNote = await this.options.getLiveContext(said);
        } catch {
          this.liveNote = '';
        }
        if (reply.cancelled) return;
      }

      for (let round = 0; ; round++) {
        if (outOfRounds(round)) {
          const line = outOfRoundsLine();
          this.say(reply, line);
          this.options.onTranscript('jarvis', line);
          break;
        }
        reply.roundFirst = reply.sentences.length;
        reply.assistantIndex = null;
        this.flushPending();

        const { text, toolCalls, finishReason, model, tier, jevChoice } = await this.think(reply, { mode, speedOverride });
        lastFinishReason = finishReason;
        if (reply.cancelled) return;

        if (round === 0 && (jevChoice || tier === 'deep' || tier === 'value')) {
          this.options.onNotice?.(
            jevChoice ? `Routed via JEV (${jevChoice}) -> ${model ?? tier ?? 'auto'}` : `Routed to ${tier} (${model ?? 'auto'})`,
          );
        }

        if (toolCalls.length === 0 && isProviderStreamFault(finishReason, text, 0)) {
          this.options.onNotice?.(
            `Upstream stream fault on ${model ?? 'model'} (finish_reason=${finishReason ?? 'empty'}) — ${recoveryNudges < 1 ? 'retrying once on fallback model (xiaomi/mimo-v2.6-pro) with tool results preserved' : 'stopping after fallback'}.`,
          );
          if (recoveryNudges < 1) {
            recoveryNudges += 1;
            speedOverride = 'fallback';
            continue;
          }
          const line = 'The upstream model dropped the stream twice — tool results are preserved; try again or switch model tier.';
          this.say(reply, line);
          this.options.onTranscript('jarvis', line);
          answered = false;
          break;
        }

        this.messages.push({
          role: 'assistant',
          content: text || null,
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        });
        reply.assistantIndex = this.messages.length - 1;
        if (text) {
          if (typeof window !== 'undefined') window.electron?.startupMark?.('first-reply');
          this.options.onTranscript('jarvis', text);
        }
        if (toolCalls.length === 0) {
          if (finishReason === 'length') {
            this.options.onNotice?.(
              `Reply hit output token cap on ${model ?? 'model'} (finish_reason=length) before finishing; ${recoveryNudges < 1 ? 'retrying on deep tier with tool results preserved' : 'stopping to avoid loop'}.`,
            );
            if (recoveryNudges < 1) {
              recoveryNudges += 1;
              speedOverride = 'reasoning';
              this.messages.push({
                role: 'system',
                content:
                  'Your previous reply was truncated at the output token limit before completing any tool call. Execute the required tool call immediately without narrating, or keep the written output concise.',
              });
              continue;
            }
            answered = false;
            break;
          }
          if (isUnfulfilledActionClaim(text) && recoveryNudges < 1 && (reply.toolsRan || mode === 'text')) {
            this.options.onNotice?.('Model narrated an action without calling a tool — nudging once to execute or report a blocker.');
            recoveryNudges += 1;
            speedOverride = 'reasoning';
            this.messages.push({
              role: 'system',
              content:
                'You claimed in text that you are performing an action, but you emitted zero tool calls. Invoke the required tool now, or state plainly what is blocking you.',
            });
            continue;
          }
          answered = !shouldPreserveToolResults(lastFinishReason);
          break;
        }

        // Every call must get an answer in the history, even if the person cuts in
        // halfway: the API rejects a tool call that has no result.
        reply.toolsRan = true;
        const images: string[] = [];
        for (const call of toolCalls) {
          let result: unknown;
          if (reply.cancelled) {
            result = { error: 'Not run: the user interrupted.' };
          } else {
            const parsedArgs = parseToolArgumentsSafe(call.function.arguments || '{}');
            if (!parsedArgs.ok) {
              this.options.onNotice?.(`Tool ${call.function.name} had invalid/truncated JSON arguments — returning parse error for retry.`);
              result = { error: parsedArgs.error };
            } else {
              try {
                result = await this.options.runTool(call.function.name, parsedArgs.args);
              } catch (err) {
                result = { error: err instanceof Error ? err.message : String(err) };
              }
            }
          }
          const { imageBase64, ...rest } = (result && typeof result === 'object' && !Array.isArray(result)
            ? result
            : { result }) as Record<string, unknown> & { imageBase64?: unknown };
          if (typeof imageBase64 === 'string' && imageBase64) images.push(`data:image/jpeg;base64,${imageBase64}`);
          let content = JSON.stringify(rest);
          if (content.length > MAX_TOOL_RESULT_CHARS) {
            content = `${content.slice(0, MAX_TOOL_RESULT_CHARS)}… [result cut short: ${content.length} characters in total]`;
          }
          this.messages.push({ role: 'tool', tool_call_id: call.id, content });
        }
        if (images.length > 0) {
          this.messages.push({
            role: 'user',
            content: [
              { type: 'text', text: 'Image returned by the tool above.' },
              ...images.map((url): ContentPart => ({ type: 'image_url', image_url: { url } })),
            ],
          });
        }
        if (reply.cancelled) return;
      }
    } catch (err) {
      if (!reply.cancelled) {
        const failure = toVoiceFailure(err);
        // Never silence: one fixed line in the local voice, with no model call.
        // It is shown as his words but kept out of the history sent to the model.
        const line = voiceFailureLine(voiceFailureKind(failure));
        this.say(reply, line);
        this.options.onTranscript('jarvis', line);
        this.options.onError(failure.message, failure);
      }
    } finally {
      // Answered in full: he has read every tool result and said what he found, so
      // the long ones need not be sent whole with every later request (A72). A reply
      // that was cut off or failed keeps them: he may not have read them yet.
      if (answered && !reply.cancelled) shrinkFinishedResults(this.messages);
      if (this.reply === reply) {
        this.reply = null;
        this.lastReply = reply;
      }
    }
  }

  /** One streamed completion. Speaks sentences as they complete; returns the whole turn. */
  private async think(
    reply: Reply,
    opts?: { mode?: 'text' | 'voice'; speedOverride?: 'auto' | 'swift' | 'value' | 'reasoning' | 'fallback' },
  ): Promise<{
    text: string;
    toolCalls: ToolCall[];
    finishReason: string | null;
    model: string | null;
    tier: string | null;
    jevChoice: string | null;
  }> {
    const tools = this.options.getTools().map((tool) => ({
      type: 'function' as const,
      function: { name: tool.name, description: tool.description, parameters: tool.parameters },
    }));
    const speed = opts?.speedOverride ?? (this.options.speed ? this.options.speed : this.options.swift ? 'swift' : undefined);
    let res: Response;
    try {
      res = await fetch('/api/voice/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: this.wire(),
          tools,
          ...(opts?.mode === 'text' ? { mode: 'text' } : {}),
          ...(speed ? { speed } : {}),
        }),
        signal: reply.abort.signal,
      });
    } catch (err) {
      if (reply.cancelled) return { text: '', toolCalls: [], finishReason: null, model: null, tier: null, jevChoice: null };
      // Nothing came back: the app's own server could not be reached.
      throw new VoiceReplyError(err instanceof Error ? err.message : String(err), 0);
    }
    if (!res.ok || !res.body) {
      const detail = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      const told = detail && typeof detail.error === 'string' ? detail.error : null;
      throw new VoiceReplyError(told ?? `Jarvis could not think of a reply (HTTP ${res.status}).`, res.status, detail);
    }
    const model = res.headers.get('X-Aletheia-Model');
    const tier = res.headers.get('X-Aletheia-Tier');
    const jevChoice = res.headers.get('X-Aletheia-Jev-Choice');
    // One Trace line when replies leave the cheaper lean form, and when they return (A72).
    const form = res.headers.get('X-Jarvis-Reply-Form');
    const formNotice = replyFormNotice(this.replyForm, form);
    if (form) this.replyForm = form;
    if (formNotice) this.options.onNotice?.(formNotice);

    const splitter = new Splitter();
    const calls: ToolCall[] = [];
    let text = '';
    let finishReason: string | null = null;

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffered = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffered += decoder.decode(value, { stream: true });
        let newline: number;
        while ((newline = buffered.indexOf('\n')) >= 0) {
          const line = buffered.slice(0, newline).trim();
          buffered = buffered.slice(newline + 1);
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (!data || data === '[DONE]') continue;
          let chunk: {
            choices?: Array<{
              finish_reason?: string | null;
              delta?: {
                content?: string | null;
                tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }>;
              };
            }>;
            error?: { message?: string };
            usage?: unknown;
          };
          try { chunk = JSON.parse(data); } catch { continue; }
          // Before the error check: a reply that failed part-way was still counted.
          if (chunk.usage) {
            const used = readUsage(chunk.usage);
            if (used) this.options.onUsage?.(used);
          }
          if (chunk.error?.message) throw new VoiceReplyError(chunk.error.message, 200);
          const choice = chunk.choices?.[0];
          if (typeof choice?.finish_reason === 'string' && choice.finish_reason.trim()) {
            finishReason = choice.finish_reason.trim();
          }
          const delta = choice?.delta;
          if (!delta) continue;
          if (delta.content) {
            if (reply.timing) turnFirstText(reply.timing, performance.now());
            text += delta.content;
            for (const piece of splitter.feed(delta.content)) this.say(reply, piece);
          }
          for (const part of delta.tool_calls ?? []) {
            const slot = part.index ?? 0;
            const call = (calls[slot] ??= { id: '', type: 'function', function: { name: '', arguments: '' } });
            if (part.id) call.id = part.id;
            if (part.function?.name) call.function.name += part.function.name;
            if (part.function?.arguments) call.function.arguments += part.function.arguments;
          }
        }
      }
    } catch (err) {
      if (reply.cancelled) return { text: '', toolCalls: [], finishReason: null, model, tier, jevChoice };
      if (err instanceof VoiceReplyError) throw err;
      // The reply stopped arriving part-way through.
      throw new VoiceReplyError(err instanceof Error ? err.message : String(err), 0);
    }
    for (const piece of splitter.flush()) this.say(reply, piece);
    return {
      text: text.trim(),
      toolCalls: calls.filter((call) => call && call.id && call.function.name),
      finishReason,
      model,
      tier,
      jevChoice,
    };
  }

  /**
   * Stops Jarvis now and makes the history match what was actually said aloud.
   * `byVoice` is true when the person talked over him.
   */
  private interrupt(byVoice: boolean): void {
    const reply = this.reply ?? (this.isPlaying() ? this.lastReply : null);
    if (!reply || reply.cancelled) {
      this.silence();
      return;
    }
    reply.cancelled = true;
    reply.abort.abort();
    const spoken = this.spokenIndex(reply.id);
    this.silence();
    void this.post('/stop', {});

    const said = reply.sentences.slice(reply.roundFirst, spoken + 1).join(' ').trim();
    const unfinished = spoken < reply.sentences.length - 1;
    if (reply.assistantIndex !== null) {
      // The words were complete but he was cut off while still saying them.
      const message = this.messages[reply.assistantIndex];
      if (message?.role === 'assistant' && unfinished && typeof message.content === 'string') {
        message.content = said ? `${said} …` : message.tool_calls ? null : '…';
      }
    } else if (said) {
      this.messages.push({ role: 'assistant', content: `${said} …` });
      this.options.onTranscript('jarvis', said);
    } else if (
      byVoice && reply.fromSpeech && !reply.toolsRan && spoken < 0 &&
      reply.userIndex !== null && reply.userIndex === this.messages.length - 1
    ) {
      // He had not said or done anything yet: the person simply kept talking.
      // Take their first half back out and join it to what they say next.
      const mine = this.messages.pop();
      if (mine?.role === 'user' && typeof mine.content === 'string') this.carry = mine.content;
    }
    if (this.reply === reply) this.reply = null;
    this.lastReply = reply;
  }

  /** The history as it is sent: with only the newest images still attached. */
  private wire(): ChatMessage[] {
    const [system, ...kept] = this.messages;

    let images = 0;
    const out: ChatMessage[] = [];
    for (let i = kept.length - 1; i >= 0; i--) {
      const message = kept[i];
      if (message.role === 'user' && Array.isArray(message.content)) {
        const hasImage = message.content.some((part) => part.type === 'image_url');
        if (hasImage && ++images > KEEP_IMAGES) {
          const text = message.content
            .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
            .map((part) => part.text)
            .join(' ');
          out.unshift({ role: 'user', content: `${text} [an earlier image, no longer attached]` });
          continue;
        }
      }
      out.unshift(message);
    }
    // The live note goes last so everything before it stays cached.
    return this.liveNote ? [system, ...out, { role: 'system', content: this.liveNote }] : [system, ...out];
  }
}
