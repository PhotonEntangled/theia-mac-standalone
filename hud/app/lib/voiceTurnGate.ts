export type VoiceTurnDecision =
  | 'ignore_ambient'
  | 'hold_thought'
  | 'backchannel_wait'
  | 'respond_now';

export interface VoiceTurnInput {
  transcript: string;
  pendingDraft?: string;
  recentTurns?: Array<{ role: 'user' | 'assistant'; text: string }>;
  pauseMs?: number;
  rmsDb?: number;
  speechMs?: number;
  speakerSimilarity?: number;
  explicitWakeWord?: boolean;
}

export interface VoiceTurnOutcome {
  decision: VoiceTurnDecision;
  confidence: number;
  reason: string;
  source: 'fast_path' | 'jev' | 'fallback';
}

export interface VoiceTurnGateState {
  mode: 'idle' | 'holding';
  draft: string;
  updatedAt: number;
  backchannelPlayed: boolean;
  lastIgnored?: { text: string; reason: string; at: number } | null;
}

const HANDOFF_RE =
  /\b(go ahead|over to you|what do you think|answer that|send it|your turn)\b[.!?]*$/i;
const SCRATCH_RE = /^(?:actually\s+)?(?:scratch that|never\s*mind|cancel that|forget it)[.!?]*$/i;
const TRAILING_HOLD_RE =
  /\b(and|but|so|because|or|um+|uh+|er+|like|actually|basically|wait|hold on|hang on|let me think|give me a sec(?:ond)?|one sec)\s*[,.…]*$/i;
const EXPLICIT_WAIT_RE =
  /\b(give me a (?:sec(?:ond)?|minute|moment)|let me think|hold on a (?:sec(?:ond)?|moment)|bear with me)\b/i;
const WAKE_RE = /^(?:hey\s+)?(?:theia|jarvis)\b/i;

export const THOUGHT_TTL_MS = 180_000;
export const DEFAULT_BACKCHANNEL_MS = 10_000;
export const JEV_TURN_TIMEOUT_MS = 1200;

export function hasExplicitWakeWord(transcript: string): boolean {
  return WAKE_RE.test(transcript.trim());
}

export function isScratchCommand(transcript: string): boolean {
  return SCRATCH_RE.test(transcript.trim());
}

export function isFlushCommand(transcript: string): boolean {
  const t = transcript.trim();
  return /^(?:go ahead|send it|answer that|over to you|done)[.!?]*$/i.test(t);
}

/**
 * 0 ms deterministic fast-path before hitting remote JEV.
 * Returns null when the utterance is ambiguous and needs JEV semantic judgment.
 */
export function evaluateLocalFastPath(input: VoiceTurnInput): VoiceTurnOutcome | null {
  const text = input.transcript.trim();
  if (!text) {
    return { decision: 'ignore_ambient', confidence: 1, reason: 'Empty transcript', source: 'fast_path' };
  }
  const wake = input.explicitWakeWord ?? hasExplicitWakeWord(text);
  const words = text.split(/\s+/).filter(Boolean);

  if (HANDOFF_RE.test(text)) {
    return { decision: 'respond_now', confidence: 0.96, reason: 'Explicit handoff cue', source: 'fast_path' };
  }
  if (EXPLICIT_WAIT_RE.test(text)) {
    return { decision: 'backchannel_wait', confidence: 0.94, reason: 'Explicit pause request', source: 'fast_path' };
  }
  if (TRAILING_HOLD_RE.test(text)) {
    return { decision: 'hold_thought', confidence: 0.92, reason: 'Trailing conjunction or filler', source: 'fast_path' };
  }
  if (!wake && typeof input.rmsDb === 'number' && input.rmsDb < -42 && words.length <= 6) {
    return { decision: 'ignore_ambient', confidence: 0.9, reason: 'Low-level ambient speech', source: 'fast_path' };
  }
  if (wake && words.length >= 4 && /[.?!]$/.test(text)) {
    return { decision: 'respond_now', confidence: 0.95, reason: 'Wake-prefixed complete utterance', source: 'fast_path' };
  }
  if (!wake && words.length <= 2 && !/[?]$/.test(text)) {
    return { decision: 'hold_thought', confidence: 0.85, reason: 'Short incomplete fragment', source: 'fast_path' };
  }
  return null;
}

export async function evaluateTurnGate(
  input: VoiceTurnInput,
  fetcher: typeof fetch = fetch,
): Promise<VoiceTurnOutcome> {
  const fast = evaluateLocalFastPath(input);
  if (fast) return fast;

  const fallbackDecision: VoiceTurnDecision = TRAILING_HOLD_RE.test(input.transcript.trim())
    ? 'hold_thought'
    : 'respond_now';

  try {
    const res = await fetcher('/api/aletheia/turn-gate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...input,
        explicitWakeWord: input.explicitWakeWord ?? hasExplicitWakeWord(input.transcript),
      }),
      signal: AbortSignal.timeout(JEV_TURN_TIMEOUT_MS),
    });
    if (!res.ok) {
      return { decision: fallbackDecision, confidence: 0.5, reason: `HTTP ${res.status} fallback`, source: 'fallback' };
    }
    const data = (await res.json()) as {
      ok?: boolean;
      fallback?: boolean;
      decision?: VoiceTurnDecision;
      confidence?: number;
      reason?: string;
    };
    if (!data.ok || !data.decision) {
      return { decision: fallbackDecision, confidence: 0.5, reason: 'Remote gate fallback', source: 'fallback' };
    }
    return {
      decision: data.decision,
      confidence: typeof data.confidence === 'number' ? data.confidence : 0.8,
      reason: typeof data.reason === 'string' ? data.reason : 'JEV turn gate',
      source: data.fallback ? 'fallback' : 'jev',
    };
  } catch {
    return { decision: fallbackDecision, confidence: 0.5, reason: 'Turn gate timeout fail-open', source: 'fallback' };
  }
}

export interface VoiceTurnBufferOptions {
  ttlMs?: number;
  backchannelMs?: number;
  backchannelEnabled?: boolean;
  onChange?: (state: VoiceTurnGateState) => void;
  onBackchannel?: () => void;
}

/**
 * Accumulates mid-thought fragments for up to 3 minutes, triggers at most one
 * gentle backchannel cue after a long pause, and stitches the full thought on send.
 */
export class VoiceTurnBuffer {
  private readonly ttlMs: number;
  private backchannelMs: number;
  private backchannelEnabled: boolean;
  private readonly onChange?: (state: VoiceTurnGateState) => void;
  private readonly onBackchannel?: () => void;

  private draft = '';
  private updatedAt = 0;
  private backchannelPlayed = false;
  private lastIgnored: VoiceTurnGateState['lastIgnored'] = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(opts: VoiceTurnBufferOptions = {}) {
    this.ttlMs = opts.ttlMs ?? THOUGHT_TTL_MS;
    this.backchannelMs = opts.backchannelMs ?? DEFAULT_BACKCHANNEL_MS;
    this.backchannelEnabled = opts.backchannelEnabled ?? true;
    this.onChange = opts.onChange;
    this.onBackchannel = opts.onBackchannel;
  }

  setBackchannelConfig(enabled: boolean, delayMs?: number): void {
    this.backchannelEnabled = enabled;
    if (typeof delayMs === 'number' && delayMs >= 3000) this.backchannelMs = delayMs;
  }

  isHolding(): boolean {
    this.expireIfNeeded();
    return this.draft.length > 0;
  }

  getDraft(): string {
    this.expireIfNeeded();
    return this.draft;
  }

  getState(): VoiceTurnGateState {
    this.expireIfNeeded();
    return {
      mode: this.draft ? 'holding' : 'idle',
      draft: this.draft,
      updatedAt: this.updatedAt,
      backchannelPlayed: this.backchannelPlayed,
      lastIgnored: this.lastIgnored,
    };
  }

  appendHold(fragment: string, playImmediateCue = false): void {
    const clean = fragment.trim();
    if (!clean) return;
    this.expireIfNeeded();
    this.draft = this.draft ? `${this.draft} ${clean}` : clean;
    this.updatedAt = Date.now();
    if (playImmediateCue && !this.backchannelPlayed && this.backchannelEnabled) {
      this.backchannelPlayed = true;
      this.onBackchannel?.();
    }
    this.armTimer();
    this.emit();
  }

  flushWith(finalFragment = ''): string {
    this.expireIfNeeded();
    const clean = finalFragment.trim();
    const combined = [this.draft, clean].filter(Boolean).join(' ').trim();
    this.clear(false);
    return combined;
  }

  recordIgnored(text: string, reason: string): void {
    this.lastIgnored = { text: text.trim(), reason, at: Date.now() };
    this.emit();
  }

  clear(emitChange = true): void {
    this.clearTimer();
    this.draft = '';
    this.updatedAt = 0;
    this.backchannelPlayed = false;
    if (emitChange) this.emit();
  }

  destroy(): void {
    this.clearTimer();
  }

  private expireIfNeeded(): void {
    if (this.draft && this.updatedAt > 0 && Date.now() - this.updatedAt > this.ttlMs) {
      this.clear(false);
    }
  }

  private armTimer(): void {
    this.clearTimer();
    if (!this.backchannelEnabled || this.backchannelPlayed || !this.draft) return;
    this.timer = setTimeout(() => {
      if (!this.draft || this.backchannelPlayed || !this.backchannelEnabled) return;
      this.backchannelPlayed = true;
      this.onBackchannel?.();
      this.emit();
    }, this.backchannelMs);
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private emit(): void {
    this.onChange?.(this.getState());
  }
}
