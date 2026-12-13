import dns from 'dns';

export type SpeakerMode = 'jarvis' | 'speaker';

export interface SpeakerRecord {
  id: string;
  name: string;
  /** mDNS hostname without ".local", e.g. jarvis-speaker-a1b2c3. */
  host: string;
  /** Last known address; used when mDNS does not resolve. */
  ip: string;
  token: string;
  enabled: boolean;
  volume: number;
  addedAt: string;
  /** "jarvis" answers on its own; "speaker" plays what `follow` plays. */
  mode: SpeakerMode;
  /** "computer", or the id of the speaker this one mirrors. */
  follow: string;
}

const RECONNECT_MIN_MS = 2_000;
const RECONNECT_MAX_MS = 20_000;
const HEARTBEAT_MS = 5_000;
const STALE_MS = 16_000;
/** About a second of audio; beyond that a slow link drops chunks rather than lagging. */
const MAX_BUFFERED_BYTES = 32_000;

/** One WebSocket to one speaker, reconnecting for as long as it is paired. */
export class SpeakerLink {
  ws: WebSocket | null = null;
  online = false;
  rssi: number | null = null;
  firmware: string | null = null;
  lastSeen: number | null = null;
  micAvailable = false;
  micOn = false;
  listening = false;
  private retryMs = RECONNECT_MIN_MS;
  private retryTimer: NodeJS.Timeout | null = null;
  private heartbeat: NodeJS.Timeout | null = null;
  private closed = false;

  constructor(
    public record: SpeakerRecord,
    private readonly onChange: (link: SpeakerLink, info?: Record<string, unknown>) => void,
    private readonly onMic: (link: SpeakerLink, pcm: Buffer) => void,
  ) {
    void this.connect();
  }

  private async resolveAddress(): Promise<string> {
    try {
      const result = await Promise.race([
        dns.promises.lookup(`${this.record.host}.local`, { family: 4 }),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 2500)),
      ]);
      return result.address;
    } catch {
      return this.record.ip;
    }
  }

  private async connect() {
    if (this.closed) return;
    const address = await this.resolveAddress();
    if (this.closed || !address) {
      this.scheduleReconnect();
      return;
    }
    let ws: WebSocket;
    try {
      ws = new WebSocket(`ws://${address}/ws?token=${encodeURIComponent(this.record.token)}`);
    } catch {
      this.scheduleReconnect();
      return;
    }
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.onopen = () => {
      this.retryMs = RECONNECT_MIN_MS;
      this.send({ type: 'hello' });
      if (this.heartbeat) clearInterval(this.heartbeat);
      this.heartbeat = setInterval(() => {
        if (this.lastSeen && Date.now() - this.lastSeen > STALE_MS) {
          ws.close();
          return;
        }
        this.send({ type: 'ping' });
      }, HEARTBEAT_MS);
    };
    ws.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) {
        this.lastSeen = Date.now();
        this.onMic(this, Buffer.from(event.data));
        return;
      }
      if (typeof event.data !== 'string') return;
      let info: Record<string, unknown>;
      try {
        info = JSON.parse(event.data);
      } catch {
        return;
      }
      this.lastSeen = Date.now();
      this.online = true;
      if (typeof info.rssi === 'number') this.rssi = info.rssi;
      if (typeof info.fw === 'string') this.firmware = info.fw;
      if (typeof info.mic === 'boolean') this.micAvailable = info.mic;
      if (typeof info.micOn === 'boolean') this.micOn = info.micOn;
      if (typeof info.listening === 'boolean') this.listening = info.listening;
      if (info.type === 'wake') this.listening = true;
      this.onChange(this, info);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.heartbeat) clearInterval(this.heartbeat);
      this.heartbeat = null;
      const wasOnline = this.online;
      this.online = false;
      this.rssi = null;
      this.listening = false;
      if (wasOnline) this.onChange(this);
      this.scheduleReconnect();
    };
    ws.onerror = () => {
      // onclose follows and handles the retry.
    };
  }

  private scheduleReconnect() {
    if (this.closed || this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.connect();
    }, this.retryMs);
    this.retryMs = Math.min(this.retryMs * 2, RECONNECT_MAX_MS);
  }

  /** Reconnects now, e.g. after the speaker was re-provisioned with a new token. */
  reconnect() {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.retryMs = RECONNECT_MIN_MS;
    if (this.ws) this.ws.close();
    else void this.connect();
  }

  send(message: Record<string, unknown>): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(message));
    return true;
  }

  sendAudio(chunk: Uint8Array) {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > MAX_BUFFERED_BYTES) return;
    ws.send(chunk);
  }

  close() {
    this.closed = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.ws?.close();
    this.ws = null;
  }
}
