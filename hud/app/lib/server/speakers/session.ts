import { cloudFetch } from './account';
import { memoryAccountId, runSpeakerTool, type ToolContext } from './tools';

/**
 * One conversation with the Jarvis agent, held by the server for a speaker.
 *
 * RETIRED FOR NOW. This held the call over a third-party voice service's
 * WebSocket API. That service is no longer used anywhere in Jarvis, so
 * `conversationUrl()` returns nothing and every speaker conversation ends as
 * 'unavailable' before any connection is made. Speakers still play what the
 * desktop sends them. To bring conversations back, serve them from the voice
 * engine on this computer and return its address from `conversationUrl()`.
 */

/** Where a speaker conversation would connect. Nothing serves these today. */
async function conversationUrl(): Promise<string | null> {
  return null;
}

const SPEAKER_RATE = 16_000;
/** Ends a conversation nobody is using. */
const IDLE_MS = 25_000;
/** The firmware stops streaming its mics after ten minutes. */
const MAX_MS = 10 * 60_000;
const HEARTBEAT_MS = 60_000;
/** Six seconds of speech said before the call finished connecting. */
const PENDING_MAX_BYTES = SPEAKER_RATE * 2 * 6;

export type EndReason = 'done' | 'idle' | 'error' | 'signed-out' | 'out-of-minutes' | 'unavailable';

export interface SessionEvents {
  /** 16 kHz, 16-bit mono PCM of the agent speaking. */
  onAudio: (pcm: Buffer) => void;
  /** The user talked over the agent: drop whatever is queued. */
  onInterrupt: () => void;
  onEnd: (reason: EndReason, detail?: string) => void;
  chime: (speakerId: string) => void;
}

function rateOf(format: unknown): number {
  const match = typeof format === 'string' ? /^pcm_(\d+)$/.exec(format) : null;
  return match ? parseInt(match[1], 10) : SPEAKER_RATE;
}

/** Linear resampling of 16-bit mono PCM. Good enough for speech. */
function resample(pcm: Buffer, from: number, to: number): Buffer {
  if (from === to) return pcm;
  const input = new Int16Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.byteLength / 2));
  const length = Math.floor((input.length * to) / from);
  const output = new Int16Array(length);
  const step = from / to;
  for (let i = 0; i < length; i++) {
    const pos = i * step;
    const index = Math.floor(pos);
    const next = Math.min(index + 1, input.length - 1);
    output[i] = Math.round(input[index] + (input[next] - input[index]) * (pos - index));
  }
  return Buffer.from(output.buffer);
}

async function sessionVariables(): Promise<Record<string, string>> {
  const accountId = memoryAccountId();
  let memory = '(nothing remembered yet)';
  try {
    const res = await fetch(
      `http://127.0.0.1:${process.env.PORT || 3000}/api/memory?accountId=${encodeURIComponent(accountId)}&limit=30`,
      { cache: 'no-store' },
    );
    if (res.ok) {
      const data = (await res.json()) as { digest?: string };
      if (data.digest?.trim()) memory = data.digest.trim();
    }
  } catch {
    // A missing memory store must never block the voice session.
  }
  return {
    jarvis_account: accountId,
    jarvis_memory: memory,
    // Automations play scripted lines and drive the app's screen, so a speaker
    // conversation offers none.
    jarvis_automations: '(none saved — never call run_automation)',
    jarvis_local_time: new Date().toLocaleString(),
  };
}

export class VoiceSession {
  private ws: WebSocket | null = null;
  private inputRate = SPEAKER_RATE;
  private outputRate = SPEAKER_RATE;
  private ready = false;
  private ended = false;
  private lastActivity = Date.now();
  private readonly startedAt = Date.now();
  private watchdog: NodeJS.Timeout | null = null;
  private meter: NodeJS.Timeout | null = null;
  private conversationId: string | null = null;
  /** What the user said while the call was still connecting. */
  private pending: Buffer[] = [];
  private pendingBytes = 0;

  constructor(
    readonly speakerId: string,
    private readonly events: SessionEvents,
  ) {}

  async start() {
    const signedUrl = await conversationUrl();
    if (this.ended) return;
    if (typeof signedUrl !== 'string') {
      this.end('unavailable', 'Talking to Jarvis through a speaker is not available in this version. Speak to Jarvis at the computer; speakers still play his voice.');
      return;
    }

    const variables = await sessionVariables();
    if (this.ended) return;

    const ws = new WebSocket(signedUrl);
    this.ws = ws;
    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'conversation_initiation_client_data', dynamic_variables: variables }));
    };
    ws.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      try {
        void this.handle(JSON.parse(event.data) as Record<string, unknown>);
      } catch {
        // Ignore anything that is not JSON.
      }
    };
    ws.onclose = (event) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.end(this.ready ? 'done' : 'error', event.reason || undefined);
    };
    ws.onerror = () => {
      // onclose follows.
    };

    this.watchdog = setInterval(() => {
      const now = Date.now();
      if (now - this.lastActivity > IDLE_MS) this.end('idle');
      else if (now - this.startedAt > MAX_MS) this.end('done');
    }, 1000);
  }

  private send(message: Record<string, unknown>) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message));
  }

  private async charge(minutes: number) {
    const res = await cloudFetch('/api/desktop/voice/heartbeat', {
      minutes,
      ...(this.conversationId ? { conversation_id: this.conversationId } : {}),
    });
    if (res.status === 402) this.end('out-of-minutes', res.error);
    else if (res.status === 401) this.end('signed-out', res.error);
  }

  private async handle(message: Record<string, unknown>) {
    switch (message.type) {
      case 'conversation_initiation_metadata': {
        const meta = message.conversation_initiation_metadata_event as Record<string, unknown> | undefined;
        this.inputRate = rateOf(meta?.user_input_audio_format);
        this.outputRate = rateOf(meta?.agent_output_audio_format);
        if (typeof meta?.conversation_id === 'string') this.conversationId = meta.conversation_id;
        this.ready = true;
        this.lastActivity = Date.now();
        this.flushPending();
        // Same billing as the app: the first minute once the call is up, then one a minute.
        void this.charge(1);
        this.meter = setInterval(() => void this.charge(1), HEARTBEAT_MS);
        break;
      }
      case 'audio': {
        const audio = message.audio_event as { audio_base_64?: string } | undefined;
        if (!audio?.audio_base_64) break;
        this.lastActivity = Date.now();
        this.events.onAudio(resample(Buffer.from(audio.audio_base_64, 'base64'), this.outputRate, SPEAKER_RATE));
        break;
      }
      case 'interruption':
        this.events.onInterrupt();
        break;
      case 'user_transcript':
      case 'agent_response':
        this.lastActivity = Date.now();
        break;
      case 'ping': {
        const ping = message.ping_event as { event_id?: number } | undefined;
        this.send({ type: 'pong', event_id: ping?.event_id });
        break;
      }
      case 'client_tool_call': {
        const call = message.client_tool_call as {
          tool_name: string;
          tool_call_id: string;
          parameters?: Record<string, unknown>;
          expects_response?: boolean;
        };
        this.lastActivity = Date.now();
        const ctx: ToolContext = {
          speakerId: this.speakerId,
          chime: this.events.chime,
          endSession: () => this.end('done'),
        };
        const { result, isError } = await runSpeakerTool(call.tool_name, call.parameters ?? {}, ctx);
        this.lastActivity = Date.now();
        if (call.expects_response === false) break;
        this.send({
          type: 'client_tool_result',
          tool_call_id: call.tool_call_id,
          result: typeof result === 'string' ? result : JSON.stringify(result),
          is_error: isError,
        });
        break;
      }
    }
  }

  /** 16 kHz, 16-bit mono PCM from the speaker's mics. */
  pushMic(pcm: Buffer) {
    if (!this.ready) {
      this.pending.push(pcm);
      this.pendingBytes += pcm.byteLength;
      while (this.pendingBytes > PENDING_MAX_BYTES) this.pendingBytes -= this.pending.shift()!.byteLength;
      return;
    }
    this.send({ user_audio_chunk: resample(pcm, SPEAKER_RATE, this.inputRate).toString('base64') });
  }

  private flushPending() {
    const held = Buffer.concat(this.pending);
    this.pending = [];
    this.pendingBytes = 0;
    if (held.byteLength) this.pushMic(held);
  }

  end(reason: EndReason = 'done', detail?: string) {
    if (this.ended) return;
    this.ended = true;
    if (this.watchdog) clearInterval(this.watchdog);
    if (this.meter) clearInterval(this.meter);
    const ws = this.ws;
    this.ws = null;
    ws?.close();
    this.events.onEnd(reason, detail);
  }
}
