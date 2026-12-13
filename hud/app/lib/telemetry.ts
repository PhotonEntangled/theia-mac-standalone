/**
 * What gets used, and how voice calls go.
 *
 * Two kinds of record leave this file, both sent to the account server through
 * the main process:
 *
 *   feature events  a page opened, a widget shown, an ability run. The name
 *                   comes from this app's own code. Nothing a person said or
 *                   typed, no arguments, no results. An ability that fails
 *                   also sends how long it took, the kind of failure, and its
 *                   error message with anything that could be personal taken
 *                   out (see scrub). An error in the app itself is sent the
 *                   same way, once per distinct error.
 *   voice reports   one per call that ended or failed to start: how far it
 *                   got, whether the user was ever heard, how loud the
 *                   microphone got, and what the voice detector made of it.
 *                   Device names are never sent, only a broad kind (built in,
 *                   Bluetooth, webcam...).
 *
 * Everything here is best effort. It never throws, never blocks the thing it
 * is describing, and does nothing outside the desktop app (a phone or
 * projector tab has no account channel to send through).
 */

import type { VoiceStage } from './voiceDiagnostics';
import { onError as onAppError } from './errorBus';
import { micKind, type MicKind } from './microphone';
import { callMedians, TIMING_FIELDS, type TurnTiming } from './voiceLatency';
import { isLocalOwnerMode } from './access';

export type FeatureKind = 'app' | 'page' | 'widget' | 'tool' | 'error';

interface FeatureEvent {
  kind: FeatureKind;
  name: string;
  ok?: boolean;
  /** A broad class of failure: timeout, network, not_found... */
  error_code?: string;
  /** The error message, scrubbed. */
  error_text?: string;
  duration_ms?: number;
  at: string;
}

/** What a voice session can tell a report about its microphone. */
export interface VoiceProbe {
  /** 0 to 1, asked a few times a second. */
  inputLevel?: () => number | null | undefined;
  /** Read once, when the call ends. */
  micStats?: () => {
    label: string;
    fallback: boolean;
    peak: number;
    speechStarts: number;
    speechIgnored: number;
    nothingHeard: number;
    engineErrors: number;
    heard?: number;
    speechJoined?: number;
    slowestHearingMs?: number;
  } | null;
  /** True when a microphone was chosen in Settings rather than left on the system default. */
  micChosen?: boolean;
  /** Read once, when the call ends: counts, levels and switches that say why nothing was heard. */
  detail?: () => VoiceDetail | null;
}

/** Extra facts on a voice report. Numbers, switches and short scrubbed words; never audio, speech or device names. */
export type VoiceDetail = Record<string, number | boolean | string>;

interface VoiceReport {
  detail?: VoiceDetail;
  outcome: 'ok' | 'silent' | 'error';
  stage?: string;
  error_name?: string;
  error_message?: string;
  provider?: 'local' | 'openai';
  duration_secs?: number;
  user_messages?: number;
  agent_messages?: number;
  peak_input_level?: number;
  mic_permission?: string;
  mic_count?: number;
  mic_kind?: MicKind;
  /** A microphone was chosen in Settings, rather than left on the system default. */
  mic_chosen?: boolean;
  /** The chosen microphone was missing and the system default was used. */
  mic_fallback?: boolean;
  speech_starts?: number;
  speech_ignored?: number;
  nothing_heard?: number;
  engine_errors?: number;
  /** The app told the person their microphone looked wrong: flat or unclear. */
  mic_problem?: 'flat' | 'quiet' | 'unclear';
  /** Stretches of speech that became words, that were joined to the next one, and the longest wait for words. */
  speech_heard?: number;
  speech_joined?: number;
  slowest_hearing_ms?: number;
  /** A67: medians over the call's timed turns, in ms. Present only when a turn was timed. */
  turns_timed?: number;
  waited_ms?: number;
  stt_ms?: number;
  first_text_ms?: number;
  first_audio_ms?: number;
  gen_ms?: number;
  audio_ms?: number;
  at: string;
}

const NAME = /^[A-Za-z0-9_.:@/-]{1,80}$/;
/** Sent on this cadence, and sooner when the window is hidden or closed. */
const FLUSH_MS = 30_000;
/** A machine offline for a day must not grow this without bound. */
const MAX_QUEUED = 400;
/** The same page or widget twice in a row within this window is one use. */
const REPEAT_MS = 2_000;

/** Distinct app errors reported per run of the app. One broken render can log thousands. */
const MAX_APP_ERRORS = 25;
/** The same voice failure is reported once, then not again for this long. */
const VOICE_REPEAT_MS = 10 * 60_000;

let events: FeatureEvent[] = [];
let voice: VoiceReport[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let sending = false;
let listening = false;
let lastKey = '';
let lastAt = 0;

/**
 * Takes out of an error message anything that could be someone's own words or
 * whereabouts: quoted text, email addresses, links, file paths, long numbers
 * and ids. What is left is the shape of the failure ("Could not find <text>",
 * "HTTP 502 from <url>"), which is all a bug report needs.
 */
export function scrub(message: string, max = 160): string {
  return message
    .split('\n')[0]
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '<email>')
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>)]+/gi, '<url>')
    .replace(/"[^"]*"|“[^”]*”|`[^`]*`|'[^']{2,}'/g, '<text>')
    // Folder and file names can hold spaces, so a path runs on to the next comma, bracket or colon.
    .replace(/(?:[A-Za-z]:|~)?(?:[\\/][^\\/:*?"<>|,;()]+){2,}/g, '<path>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f-]{20,}\b/gi, '<id>')
    .replace(/\b[A-Za-z0-9_-]{24,}\b/g, '<id>')
    .replace(/\b\d{5,}\b/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

const CODES: Array<[string, RegExp]> = [
  ['limit', /rate limit|quota|too many|limit reached|out of (tokens|credits|minutes)|insufficient/i],
  ['timeout', /timed? ?out|timeout|etimedout|took too long/i],
  ['network', /network|fetch failed|failed to fetch|econn|enotfound|offline|socket|dns/i],
  ['not_connected', /not connected|not signed in|sign in|log ?in|connect .{0,40} first|unauthori[sz]ed|forbidden|api key|token (is )?(invalid|expired)|\b40[13]\b/i],
  ['server', /\b5\d\d\b|server error|bad gateway|unavailable/i],
  ['not_found', /not found|no such|unknown|could ?n.t find|could not find|no (results|match|device|player|app|active)|nothing (is )?(playing|found|to)|came back empty|does not exist|\b404\b/i],
  ['denied', /permission|denied|not allowed|declined|locked|disabled|blocked/i],
  ['unsupported', /not installed|not available|unsupported|not supported|only (on|works)/i],
  ['bad_input', /invalid|missing|required|must be|expected|malformed|\b400\b|\b422\b/i],
  ['stopped', /abort|cancel|stopped|interrupted/i],
];

/** The broad class an error message falls into. */
export function errorCode(message: string): string {
  for (const [code, pattern] of CODES) if (pattern.test(message)) return code;
  return 'other';
}

/**
 * A95: first-run milestones. The first run plays before sign-in, and a batch
 * sent while signed out is answered 401 and dropped. These few are kept
 * instead, in memory and in local storage (name and time only), and go out
 * with the first batch after sign-in, on this launch or a later one.
 */
const MILESTONE = /^firstrun\.[A-Za-z0-9_.:-]{1,60}$/;
const HELD_KEY = 'jarvis_firstrun_events';
const MAX_HELD = 60;
const held = new WeakSet<FeatureEvent>();
let restored = false;

function saveHeld() {
  try {
    const keep = events.filter((e) => held.has(e)).slice(-MAX_HELD);
    if (keep.length) localStorage.setItem(HELD_KEY, JSON.stringify(keep));
    else localStorage.removeItem(HELD_KEY);
  } catch {
    // No storage: the milestones live as long as this window does.
  }
}

/** Puts back milestones a previous launch could not send. Once per window. */
function restoreHeld() {
  if (restored) return;
  restored = true;
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(HELD_KEY) ?? '[]');
    if (!Array.isArray(saved)) return;
    const back: FeatureEvent[] = [];
    for (const item of saved.slice(-MAX_HELD)) {
      const e = item as Partial<FeatureEvent> | null;
      if (!e || typeof e.name !== 'string' || !MILESTONE.test(e.name)) continue;
      if (typeof e.at !== 'string' || Number.isNaN(Date.parse(e.at))) continue;
      const event: FeatureEvent = { kind: 'app', name: e.name, ...(typeof e.ok === 'boolean' ? { ok: e.ok } : {}), at: e.at };
      held.add(event);
      back.push(event);
    }
    events = [...back, ...events];
  } catch {
    // Unreadable: nothing is put back.
  }
}

function withoutLatency(report: VoiceReport): VoiceReport {
  if (report.turns_timed === undefined) return report;
  const rest: VoiceReport = { ...report };
  delete rest.turns_timed;
  for (const field of TIMING_FIELDS) delete rest[field];
  return rest;
}

function sender() {
  if (typeof window === 'undefined' || isLocalOwnerMode()) return undefined;
  return window.electron?.cloud?.telemetry;
}

function schedule() {
  if (timer || typeof window === 'undefined') return;
  timer = setTimeout(() => {
    timer = null;
    void flush();
  }, FLUSH_MS);
}

async function flush() {
  const send = sender();
  if (!send || sending || (!events.length && !voice.length)) return;

  sending = true;
  let signedOut = false;
  const batch = { events: events.slice(0, 200), voice: voice.slice(0, 20) };
  try {
    const result = await send(batch);
    // Signed out (401) or a server that does not know this route yet (404):
    // nothing to gain from holding on to the batch. Anything else is treated
    // as a passing network problem and tried again later.
    if (result?.ok || result?.status === 401 || result?.status === 404) {
      // A95: signed out, the first-run milestones wait for the sign-in.
      signedOut = result?.status === 401;
      const waiting = signedOut ? batch.events.filter((e) => held.has(e)) : [];
      events = [...waiting, ...events.slice(batch.events.length)];
      voice = voice.slice(batch.voice.length);
      saveHeld();
    } else if (result?.status === 400 || result?.status === 422) {
      // A server that does not accept the latency numbers yet must not hold up
      // everything else: they are taken off and the batch goes again without them.
      voice = voice.map(withoutLatency);
    }
  } catch {
    // Kept for the next attempt.
  } finally {
    sending = false;
    // Signed out, nothing is asked again on a timer: the next thing recorded
    // (the sign-in step, a page, the next launch) starts the clock again.
    if ((events.length || voice.length) && !signedOut) schedule();
  }
}

function listen() {
  if (listening || typeof window === 'undefined') return;
  listening = true;

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flush();
  });
  window.addEventListener('pagehide', () => void flush());

  // Widgets are opened from dozens of places, all through this one event.
  window.addEventListener('jarvis:hud', (e) => {
    // The panel's name travels as `widget`, the field the HUD itself reads.
    const detail = (e as CustomEvent<{ command?: unknown; widget?: unknown }>).detail;
    if (detail?.command === 'open' && typeof detail.widget === 'string') {
      trackFeature('widget', detail.widget);
    }
  });

  // Errors in the app itself: uncaught ones, and what the code logs as errors.
  const reported = new Set<string>();
  onAppError((entry) => {
    try {
      if (entry.level !== 'error' || entry.source === 'function' || entry.source === 'shell') return;
      if (reported.size >= MAX_APP_ERRORS) return;
      const text = scrub(entry.message);
      if (!text || reported.has(text)) return;
      reported.add(text);
      const name = entry.source === 'uncaught' ? 'uncaught' : entry.source === 'openai' ? 'voice' : 'console';
      events.push({ kind: 'error', name, ok: false, error_code: errorCode(text), error_text: text, at: new Date().toISOString() });
      schedule();
    } catch {
      // See trackFeature.
    }
  });

  // The transcript is how a call knows whether anyone was heard.
  window.addEventListener('jarvis:transcript', (e) => {
    if (!call) return;
    const role = (e as CustomEvent<{ role?: unknown }>).detail?.role;
    if (role === 'user') call.userMessages += 1;
    else if (role === 'jarvis') call.agentMessages += 1;
  });
}

/** Records one use of a feature. Safe to call from anywhere, any number of times. */
export function trackFeature(kind: FeatureKind, name: string, ok?: boolean) {
  try {
    if (!sender() || typeof name !== 'string' || !NAME.test(name)) return;
    listen();
    restoreHeld();

    const now = Date.now();
    const key = `${kind}:${name}`;
    // A re-render or a double dispatch is not a second visit. Abilities are
    // exempt: running the same one twice is two runs.
    if (kind !== 'tool' && key === lastKey && now - lastAt < REPEAT_MS) return;
    lastKey = key;
    lastAt = now;

    events.push({ kind, name, ...(typeof ok === 'boolean' ? { ok } : {}), at: new Date(now).toISOString() });
    if (events.length > MAX_QUEUED) events = events.slice(-MAX_QUEUED);
    schedule();
  } catch {
    // Telemetry must never be the reason something else fails.
  }
}

/**
 * Records one run of an ability: whether it worked, how long it took and, when
 * it failed, what kind of failure it was.
 */
export function trackTool(name: string, ok: boolean, detail: { error?: string; ms?: number } = {}) {
  try {
    if (!sender() || typeof name !== 'string' || !NAME.test(name)) return;
    listen();
    const event: FeatureEvent = { kind: 'tool', name, ok, at: new Date().toISOString() };
    if (typeof detail.ms === 'number' && Number.isFinite(detail.ms) && detail.ms >= 0) event.duration_ms = Math.round(detail.ms);
    if (!ok && detail.error) {
      event.error_code = errorCode(detail.error);
      event.error_text = scrub(detail.error);
    }
    events.push(event);
    if (events.length > MAX_QUEUED) events = events.slice(-MAX_QUEUED);
    schedule();
  } catch {
    // See trackFeature.
  }
}

/**
 * A95: one first-run milestone. `name` is a fixed word from this app's code
 * ("firstrun.reached.account"); anything else is refused. Unlike trackFeature
 * it is kept through a signed-out answer (see `held`). Callers decide how
 * often a milestone may be recorded: see firstRunMilestones.ts.
 */
export function trackMilestone(name: string, ok?: boolean) {
  try {
    if (!sender() || typeof name !== 'string' || !MILESTONE.test(name)) return;
    listen();
    restoreHeld();

    const event: FeatureEvent = { kind: 'app', name, ...(typeof ok === 'boolean' ? { ok } : {}), at: new Date().toISOString() };
    held.add(event);
    events.push(event);
    if (events.length > MAX_QUEUED) events = events.slice(-MAX_QUEUED);
    saveHeld();
    schedule();
  } catch {
    // Telemetry must never be the reason something else fails.
  }
}

/** A95: set to "pending" when a first run starts on this machine (firstRunMilestones.ts). */
export const FIRST_CALL_KEY = 'jarvis_firstrun_first_call';

/**
 * The first voice call after a first run, once. A machine that was set up
 * before this existed never has the key, so its calls are not "first" calls.
 */
function firstCallAfterFirstRun() {
  try {
    if (localStorage.getItem(FIRST_CALL_KEY) !== 'pending') return;
    localStorage.setItem(FIRST_CALL_KEY, 'done');
    trackMilestone('firstrun.first-call');
  } catch {
    // No storage: not recorded.
  }
}

// ---------------------------------------------------------------- voice ----

interface OpenCall {
  provider: 'local' | 'openai';
  startedAt: number;
  userMessages: number;
  agentMessages: number;
  /** Null until the SDK has answered at least once. */
  peak: number | null;
  sampler: ReturnType<typeof setInterval> | null;
  probe: VoiceProbe | null;
  micProblem: 'flat' | 'quiet' | 'unclear' | null;
  /** A67: stage times of each turn that reached audio. Numbers only. */
  turns: TurnTiming[];
}

/** One turn's stage times, counted into the open call's medians. Does nothing outside a call. */
export function voiceTurnTimed(timing: TurnTiming) {
  if (call && call.turns.length < 500) call.turns.push(timing);
}

let call: OpenCall | null = null;
let lastFailure = { key: '', at: 0 };

/** Why the built-in voice last could not take a call. The error that follows is reported from the backup path, which does not know. */
let lastFallback: { reason: string; phase: string; at: number } | null = null;

export function noteVoiceFallback(reason: string | null | undefined, phase?: string | null) {
  try {
    lastFallback = { reason: scrub(reason || 'unknown', 200), phase: (phase || '').slice(0, 20), at: Date.now() };
  } catch {
    // See trackFeature.
  }
}

/** What this computer looks like to the voice code, attached to every voice report. */
function machineDetail(): VoiceDetail {
  const out: VoiceDetail = {};
  try {
    if (navigator.hardwareConcurrency) out.cores = navigator.hardwareConcurrency;
    const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
    if (typeof memory === 'number') out.memory_gb = memory;
    out.online = navigator.onLine;
    out.window_hidden = document.visibilityState === 'hidden';
  } catch {
    // Left out rather than guessed.
  }
  return out;
}

async function micState(): Promise<{ mic_permission?: string; mic_count?: number; detail?: VoiceDetail }> {
  const state: { mic_permission?: string; mic_count?: number; detail?: VoiceDetail } = {};
  try {
    const status = await navigator.permissions.query({ name: 'microphone' as PermissionName });
    state.mic_permission = status.state;
  } catch {
    state.mic_permission = 'unknown';
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const inputs = devices.filter((d) => d.kind === 'audioinput');
    state.mic_count = inputs.length;
    // Labels are blank when the system is hiding microphones from the app; no speakers at all points at the sound service.
    state.detail = {
      speakers: devices.filter((d) => d.kind === 'audiooutput').length,
      mic_labels_hidden: inputs.length > 0 && inputs.every((d) => !d.label),
      mic_kinds: [...new Set(inputs.filter((d) => d.deviceId !== 'default' && d.deviceId !== 'communications').map((d) => micKind(d.label)))].sort().join(',').slice(0, 80),
    };
  } catch {
    // Left out rather than guessed.
  }
  return state;
}

function queueVoice(report: VoiceReport) {
  voice.push(report);
  if (voice.length > 50) voice = voice.slice(-50);
  // A failed call is the moment someone is most likely to quit the app, so
  // this goes out now rather than on the timer.
  void flush();
}

/**
 * A call is up. `inputLevel` is asked a few times a second for the microphone
 * level the voice SDK sees (0 to 1); a call that ends silent with a level that
 * never left zero had a microphone problem, not a quiet user.
 */
export function voiceCallStarted(provider: 'local' | 'openai', probe?: VoiceProbe) {
  const inputLevel = probe?.inputLevel;
  try {
    if (!sender()) return;
    listen();
    voiceCallEnded();
    firstCallAfterFirstRun();

    const opened: OpenCall = {
      provider,
      startedAt: Date.now(),
      userMessages: 0,
      agentMessages: 0,
      peak: null,
      sampler: null,
      probe: probe ?? null,
      micProblem: null,
      turns: [],
    };
    if (inputLevel) {
      opened.sampler = setInterval(() => {
        try {
          const level = inputLevel();
          if (typeof level === 'number' && Number.isFinite(level)) {
            opened.peak = Math.max(opened.peak ?? 0, Math.min(1, Math.max(0, level)));
          }
        } catch {
          // The session can be torn down between ticks.
        }
      }, 400);
    }
    call = opened;
  } catch {
    // See trackFeature.
  }
}

/** The app has just told the person their microphone looks wrong. Goes out with the call's report. */
export function voiceMicProblem(problem: 'flat' | 'quiet' | 'unclear') {
  if (call && !call.micProblem) call.micProblem = problem;
}

/** What the session knew about the microphone, in the form a report carries. */
function micReport(ended: OpenCall): Partial<VoiceReport> {
  const out: Partial<VoiceReport> = {};
  try {
    const stats = ended.probe?.micStats?.();
    if (stats) {
      out.mic_kind = micKind(stats.label);
      out.mic_chosen = Boolean(ended.probe?.micChosen);
      out.mic_fallback = stats.fallback;
      out.speech_starts = stats.speechStarts;
      if (typeof stats.heard === 'number') out.speech_heard = stats.heard;
      if (typeof stats.speechJoined === 'number') out.speech_joined = stats.speechJoined;
      if (typeof stats.slowestHearingMs === 'number') out.slowest_hearing_ms = stats.slowestHearingMs;
      out.speech_ignored = stats.speechIgnored;
      out.nothing_heard = stats.nothingHeard;
      out.engine_errors = stats.engineErrors;
      if (ended.peak === null || stats.peak > ended.peak) out.peak_input_level = Math.min(1, Math.max(0, stats.peak));
    }
  } catch {
    // The session is gone; the rest of the report still goes.
  }
  if (ended.micProblem) out.mic_problem = ended.micProblem;
  return out;
}

/** The call is over, however it ended. Does nothing if no call was open. */
export function voiceCallEnded() {
  try {
    const ended = call;
    if (!ended) return;
    call = null;
    if (ended.sampler) clearInterval(ended.sampler);

    const at = new Date().toISOString();
    const base: VoiceReport = {
      outcome: ended.userMessages > 0 ? 'ok' : 'silent',
      provider: ended.provider,
      duration_secs: Math.round((Date.now() - ended.startedAt) / 1000),
      user_messages: ended.userMessages,
      agent_messages: ended.agentMessages,
      ...(ended.peak === null ? {} : { peak_input_level: ended.peak }),
      ...micReport(ended),
      ...(callMedians(ended.turns) ?? {}),
      at,
    };
    let detail: VoiceDetail = machineDetail();
    try {
      detail = { ...detail, ...(ended.probe?.detail?.() ?? {}) };
    } catch {
      // The session is gone; the rest of the report still goes.
    }
    void micState().then(
      (mic) => queueVoice({ ...base, ...mic, detail: { ...detail, ...mic.detail } }),
      () => queueVoice({ ...base, detail }),
    );
  } catch {
    // See trackFeature.
  }
}

/** A call that could not start, or broke: the same moment the user sees an error card. */
export function reportVoiceFailure(stage: VoiceStage, error: unknown) {
  try {
    if (!sender()) return;
    listen();

    let name = 'Error';
    let message = '';
    if (error instanceof Error) {
      name = error.name || 'Error';
      message = error.message;
    } else if (typeof error === 'string') {
      message = error;
    } else {
      try {
        message = JSON.stringify(error) ?? '';
      } catch {
        message = String(error);
      }
    }

    // A wake word that cannot open the microphone says so again and again.
    const key = `${stage}|${name}|${message.replace(/\d+/g, '')}`;
    const now = Date.now();
    if (key === lastFailure.key && now - lastFailure.at < VOICE_REPEAT_MS) return;
    lastFailure = { key, at: now };

    const base: VoiceReport = {
      outcome: 'error',
      stage,
      error_name: name.slice(0, 60),
      error_message: message.slice(0, 300),
      ...(call ? { provider: call.provider } : {}),
      at: new Date().toISOString(),
    };
    const detail: VoiceDetail = machineDetail();
    if (lastFallback && now - lastFallback.at < 120_000) {
      detail.builtin_voice = lastFallback.reason;
      if (lastFallback.phase) detail.builtin_voice_phase = lastFallback.phase;
    }
    if (call) detail.during_call_secs = Math.round((now - call.startedAt) / 1000);
    void micState().then(
      (mic) => queueVoice({ ...base, ...mic, detail: { ...detail, ...mic.detail } }),
      () => queueVoice({ ...base, detail }),
    );
  } catch {
    // See trackFeature.
  }
}
