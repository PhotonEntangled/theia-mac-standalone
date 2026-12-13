export const CALL_POLL_MS = 40;
const END_SILENCE_MS = 1200;
const MAX_TURN_MS = 45_000;
const MIN_VOICE_MS = 120;
const BARGE_IN_MS = 200;

/** Call-local energy detector; time is monotonic. No samples are retained here. */
export class LiveCallVad {
  private noise = 0.003;
  private bargeSince: number | null = null;
  private startedAt: number | null = null;
  private lastVoiceAt = 0;
  private voicedMs = 0;

  reset() {
    this.bargeSince = null;
    this.startedAt = null;
    this.lastVoiceAt = 0;
    this.voicedMs = 0;
  }

  sample(rms: number, now: number, mode: 'listening' | 'speaking'):
    'start' | 'send' | 'discard' | 'barge-start' | 'barge-cancel' | 'interrupt' | null {
    if (mode === 'speaking') {
      if (rms < Math.max(0.048, this.noise * 5)) {
        const wasBarging = this.bargeSince !== null;
        this.bargeSince = null;
        return wasBarging ? 'barge-cancel' : null;
      }
      if (this.bargeSince === null) {
        this.bargeSince = now;
        return 'barge-start';
      }
      if (now - this.bargeSince < BARGE_IN_MS) return null;
      this.reset();
      this.startedAt = this.lastVoiceAt = now;
      this.voicedMs = MIN_VOICE_MS;
      return 'interrupt';
    }

    if (this.bargeSince !== null) {
      this.bargeSince = null;
      return 'barge-cancel';
    }
    if (this.startedAt === null) {
      if (rms < Math.max(0.011, this.noise * 3)) {
        this.noise += (rms - this.noise) * 0.04;
        return null;
      }
      this.startedAt = this.lastVoiceAt = now;
      this.voicedMs = CALL_POLL_MS;
      return 'start';
    }

    if (rms >= Math.max(0.0075, this.noise * 2)) {
      this.lastVoiceAt = now;
      this.voicedMs += CALL_POLL_MS;
    }
    if (now - this.lastVoiceAt < END_SILENCE_MS && now - this.startedAt < MAX_TURN_MS) return null;
    const decision = this.voicedMs >= MIN_VOICE_MS ? 'send' : 'discard';
    this.reset();
    return decision;
  }
}
