import { EventEmitter } from 'events';
import path from 'path';
import { readJsonFile, writeJsonAtomic } from '../jsonFile';
import { accountStatus, type ServerAccountStatus } from './account';
import { SpeakerLink, type SpeakerMode, type SpeakerRecord } from './link';
import { VoiceSession, type EndReason } from './session';

/**
 * Jarvis Speakers, run by the local server so they keep working while the
 * desktop app is closed.
 *
 * Each speaker is either its own Jarvis (it listens for the wake word and the
 * server holds the conversation) or an extra speaker that plays whatever the
 * computer or another speaker is saying.
 *
 * Only one conversation answers a wake word. Whoever hears "Jarvis" first gets
 * it; any other device that heard the same "Jarvis" moments later plays that
 * conversation instead of starting a second one with a different reply.
 */

/** A wake word heard this soon after another is the same "Jarvis". */
const SAME_WAKE_MS = 2_000;
/** The app reports every few seconds while it is in a conversation. */
const COMPUTER_STALE_MS = 15_000;
/** Speech is sent this far ahead of real time; the speaker buffers three seconds. */
const PACE_LEAD_MS = 600;
const PACE_TICK_MS = 40;
const BYTES_PER_MS = 32;

export interface SpeakerStatus {
  id: string;
  name: string;
  host: string;
  ip: string;
  enabled: boolean;
  volume: number;
  addedAt: string;
  mode: SpeakerMode;
  follow: string;
  online: boolean;
  rssi: number | null;
  firmware: string | null;
  lastSeen: number | null;
  /** The speaker has mics and the wake word model (firmware 1.1+). */
  micAvailable: boolean;
  micOn: boolean;
  /** Its mics are streaming a conversation right now. */
  listening: boolean;
  /** It is playing the computer's Jarvis right now. */
  hearsComputer: boolean;
}

export interface HubSnapshot {
  speakers: SpeakerStatus[];
  account: ServerAccountStatus;
  /** Why the last speaker conversation could not start, if it failed. */
  lastError: string | null;
}

/** Releases queued speech at real time so a burst from the agent is not dropped. */
class Pacer {
  private queue: Buffer[] = [];
  private sentUntil = 0;
  private timer: NodeJS.Timeout;

  constructor(private readonly deliver: (chunk: Buffer) => void) {
    this.timer = setInterval(() => this.tick(), PACE_TICK_MS);
  }

  push(chunk: Buffer) {
    this.queue.push(chunk);
    this.tick();
  }

  clear() {
    this.queue = [];
  }

  private tick() {
    const now = Date.now();
    if (this.sentUntil < now) this.sentUntil = now;
    while (this.queue.length && this.sentUntil - now < PACE_LEAD_MS) {
      const chunk = this.queue.shift()!;
      this.deliver(chunk);
      this.sentUntil += chunk.byteLength / BYTES_PER_MS;
    }
  }

  stop() {
    clearInterval(this.timer);
    this.queue = [];
  }
}

interface ServerConversation {
  session: VoiceSession;
  holder: string;
  startedAt: number;
  /** Other speakers that heard the same "Jarvis". */
  joined: Set<string>;
  pacer: Pacer;
}

interface ComputerConversation {
  startedAt: number;
  lastBeat: number;
  joined: Set<string>;
}

const storeFile = () => path.join(process.env.JARVIS_DATA_DIR || process.cwd(), 'jarvis-speakers.json');

function normalize(input: Partial<SpeakerRecord>, existing?: SpeakerRecord): SpeakerRecord {
  return {
    id: String(input.id ?? existing?.id),
    name: String(input.name || existing?.name || 'Jarvis Speaker').slice(0, 47),
    host: String(input.host ?? existing?.host ?? ''),
    ip: String(input.ip ?? existing?.ip ?? ''),
    token: String(input.token ?? existing?.token ?? ''),
    enabled: typeof input.enabled === 'boolean' ? input.enabled : existing?.enabled ?? true,
    volume: typeof input.volume === 'number' ? input.volume : existing?.volume ?? 70,
    addedAt: input.addedAt ?? existing?.addedAt ?? new Date().toISOString(),
    mode: input.mode === 'jarvis' || input.mode === 'speaker' ? input.mode : existing?.mode ?? 'speaker',
    follow: typeof input.follow === 'string' && input.follow ? input.follow : existing?.follow ?? 'computer',
  };
}

export class SpeakerHub {
  private links = new Map<string, SpeakerLink>();
  private emitter = new EventEmitter();
  private conversation: ServerConversation | null = null;
  private computer: ComputerConversation | null = null;
  private lastError: string | null = null;
  private broadcastTimer: NodeJS.Timeout | null = null;

  constructor() {
    this.emitter.setMaxListeners(100);
    for (const record of this.load()) this.attach(normalize(record));
    setInterval(() => {
      if (this.computer && Date.now() - this.computer.lastBeat > COMPUTER_STALE_MS) this.computerEnded();
    }, 5_000).unref();
  }

  /* ── Store ─────────────────────────────────────────────────────── */

  /**
   * Set when jarvis-speakers.json exists but could not be read. Saving is then
   * refused, so the paired speakers still in that file are not replaced by
   * whatever is paired during this run.
   */
  private storeDamaged = false;

  private load(): Partial<SpeakerRecord>[] {
    try {
      return readJsonFile<Partial<SpeakerRecord>[]>(storeFile(), [], Array.isArray);
    } catch (err) {
      this.storeDamaged = true;
      this.lastError = 'The saved speakers file is damaged. Speaker changes will not be kept until it is repaired or removed.';
      console.error('[Speakers]', err instanceof Error ? err.message : err);
      return [];
    }
  }

  private save() {
    if (this.storeDamaged) {
      console.error('[Speakers] Not saving: jarvis-speakers.json is damaged and was left untouched.');
      return;
    }
    const records = [...this.links.values()].map((l) => l.record);
    try {
      writeJsonAtomic(storeFile(), records, { mode: 0o600 });
    } catch (err) {
      console.error('[Speakers] Could not save jarvis-speakers.json:', err);
    }
  }

  private attach(record: SpeakerRecord) {
    this.links.get(record.id)?.close();
    this.links.set(
      record.id,
      new SpeakerLink(record, (link, info) => this.onChange(link, info), (link, pcm) => this.onMic(link, pcm)),
    );
  }

  /* ── Status ────────────────────────────────────────────────────── */

  /** Speakers set to mirror `root`, directly or through another speaker. */
  private followers(root: string, into = new Set<string>()): Set<string> {
    for (const link of this.links.values()) {
      const { id, mode, follow, enabled } = link.record;
      if (mode !== 'speaker' || follow !== root || !enabled || into.has(id)) continue;
      into.add(id);
      this.followers(id, into);
    }
    return into;
  }

  private computerAudience(): Set<string> {
    const audience = this.followers('computer');
    for (const id of this.computer?.joined ?? []) {
      audience.add(id);
      this.followers(id, audience);
    }
    return audience;
  }

  private conversationAudience(): Set<string> {
    const c = this.conversation;
    if (!c) return new Set();
    const audience = new Set([c.holder]);
    this.followers(c.holder, audience);
    for (const id of c.joined) {
      audience.add(id);
      this.followers(id, audience);
    }
    return audience;
  }

  private statusOf(link: SpeakerLink, hearsComputer: Set<string>): SpeakerStatus {
    const { id, name, host, ip, enabled, volume, addedAt, mode, follow } = link.record;
    return {
      id, name, host, ip, enabled, volume, addedAt, mode, follow,
      online: link.online,
      rssi: link.rssi,
      firmware: link.firmware,
      lastSeen: link.lastSeen,
      micAvailable: link.micAvailable,
      micOn: link.micOn,
      listening: link.listening || this.conversation?.holder === link.record.id,
      hearsComputer: hearsComputer.has(link.record.id) && link.online,
    };
  }

  snapshot(): HubSnapshot {
    const hears = this.computerAudience();
    return {
      speakers: [...this.links.values()].map((l) => this.statusOf(l, hears)),
      account: accountStatus(),
      lastError: this.lastError,
    };
  }

  subscribe(listener: (snapshot: HubSnapshot) => void): () => void {
    this.emitter.on('change', listener);
    return () => this.emitter.off('change', listener);
  }

  /** Coalesces bursts of changes (status pings from several speakers) into one push. */
  broadcast() {
    if (this.broadcastTimer) return;
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTimer = null;
      this.emitter.emit('change', this.snapshot());
    }, 50);
  }

  /* ── Speaker events ────────────────────────────────────────────── */

  private onChange(link: SpeakerLink, info?: Record<string, unknown>) {
    if (typeof info?.ip === 'string' && info.ip && info.ip !== link.record.ip) {
      link.record.ip = info.ip;
      this.save();
    }
    // The mic setting lives on the speaker. Keep it in line with the role here,
    // so an extra speaker never wakes up on its own.
    if (info && typeof info.micOn === 'boolean' && link.micAvailable) {
      const wanted = link.record.mode === 'jarvis';
      if (info.micOn !== wanted && link.send({ type: 'mic', value: wanted })) link.micOn = wanted;
    }
    if (info?.type === 'wake') this.onWake(link);
    if (!link.online && this.conversation?.holder === link.record.id) this.conversation.session.end('done');
    this.broadcast();
  }

  private onMic(link: SpeakerLink, pcm: Buffer) {
    if (this.conversation?.holder === link.record.id) this.conversation.session.pushMic(pcm);
  }

  private release(link: SpeakerLink | undefined) {
    if (!link) return;
    link.send({ type: 'listen' });
    link.listening = false;
  }

  private onWake(link: SpeakerLink) {
    const now = Date.now();
    const id = link.record.id;

    if (link.record.mode !== 'jarvis' || !link.record.enabled) {
      this.release(link);
      return;
    }
    // Heard the "Jarvis" that started a conversation a moment ago: play that one.
    if (this.conversation) {
      if (this.conversation.holder !== id && now - this.conversation.startedAt < SAME_WAKE_MS) {
        this.conversation.joined.add(id);
      }
      if (this.conversation.holder !== id) this.release(link);
      return;
    }
    if (this.computer) {
      if (now - this.computer.startedAt < SAME_WAKE_MS) this.computer.joined.add(id);
      this.release(link);
      return;
    }
    if (!accountStatus().linked) {
      this.lastError = 'Connect the server to your account on the Devices page so speakers can answer.';
      this.release(link);
      this.broadcast();
      return;
    }
    this.startConversation(link);
  }

  private startConversation(link: SpeakerLink) {
    const holder = link.record.id;
    const pacer = new Pacer((chunk) => {
      for (const target of this.conversationAudience()) this.links.get(target)?.sendAudio(chunk);
    });
    const session = new VoiceSession(holder, {
      onAudio: (pcm) => pacer.push(pcm),
      onInterrupt: () => pacer.clear(),
      onEnd: (reason, detail) => this.conversationEnded(session, reason, detail),
      chime: (speakerId) => this.links.get(speakerId)?.send({ type: 'test' }),
    });
    this.conversation = { session, holder, startedAt: Date.now(), joined: new Set(), pacer };
    this.lastError = null;
    console.log(`[Speakers] "Jarvis" heard by ${link.record.name}; starting a conversation`);
    void session.start().catch((err) => session.end('error', String(err)));
    this.broadcast();
  }

  private conversationEnded(session: VoiceSession, reason: EndReason, detail?: string) {
    const c = this.conversation;
    if (!c || c.session !== session) return;
    // Let the queued end of the reply finish before the pacer goes.
    setTimeout(() => c.pacer.stop(), 3_000);
    this.conversation = null;
    this.release(this.links.get(c.holder));
    if (reason !== 'done' && reason !== 'idle') {
      this.lastError = detail ?? `The conversation ended (${reason}).`;
      console.warn(`[Speakers] Conversation on ${c.holder} ended: ${reason}${detail ? ` (${detail})` : ''}`);
    }
    this.broadcast();
  }

  /* ── The computer's Jarvis ─────────────────────────────────────── */

  /**
   * The app heard "Jarvis". False means a speaker already answered that wake
   * word, so the app stays quiet instead of giving a second reply.
   */
  computerWake(): boolean {
    if (this.conversation) return false;
    this.computerActive(true);
    return true;
  }

  /** Reported by the app while it is in a conversation, and when it ends. */
  computerActive(active: boolean) {
    if (!active) {
      this.computerEnded();
      return;
    }
    const now = Date.now();
    if (!this.computer) {
      this.computer = { startedAt: now, lastBeat: now, joined: new Set() };
      this.broadcast();
    } else {
      this.computer.lastBeat = now;
    }
  }

  private computerEnded() {
    if (!this.computer) return;
    this.computer = null;
    this.broadcast();
  }

  /** 16 kHz, 16-bit mono PCM of the app's Jarvis speaking. */
  computerAudio(chunk: Buffer) {
    for (const id of this.computerAudience()) this.links.get(id)?.sendAudio(chunk);
  }

  /* ── Management ────────────────────────────────────────────────── */

  add(input: Partial<SpeakerRecord>): { ok: boolean; error?: string } {
    if (!input?.id || !input.host || !input.token) return { ok: false, error: 'Incomplete speaker details.' };
    this.attach(normalize(input, this.links.get(String(input.id))?.record));
    this.save();
    this.broadcast();
    return { ok: true };
  }

  /** Brings over speakers paired by an older desktop app; existing ones win. */
  import(records: Partial<SpeakerRecord>[]): number {
    let added = 0;
    for (const record of records) {
      if (!record?.id || this.links.has(String(record.id)) || !record.host || !record.token) continue;
      this.attach(normalize(record));
      added++;
    }
    if (added) {
      this.save();
      this.broadcast();
    }
    return added;
  }

  update(
    id: string,
    patch: { name?: string; enabled?: boolean; volume?: number; mode?: SpeakerMode; follow?: string },
  ): { ok: boolean; error?: string } {
    const link = this.links.get(id);
    if (!link) return { ok: false, error: 'Unknown speaker.' };
    const record = link.record;
    if (typeof patch.enabled === 'boolean') record.enabled = patch.enabled;
    if (typeof patch.volume === 'number') {
      record.volume = Math.max(0, Math.min(100, Math.round(patch.volume)));
      link.send({ type: 'volume', value: record.volume });
    }
    if (typeof patch.name === 'string' && patch.name.trim()) {
      record.name = patch.name.trim().slice(0, 47);
      link.send({ type: 'name', value: record.name });
    }
    if (typeof patch.follow === 'string' && patch.follow) {
      if (patch.follow !== 'computer' && (!this.links.has(patch.follow) || patch.follow === id)) {
        return { ok: false, error: 'Choose another speaker to follow.' };
      }
      record.follow = patch.follow;
    }
    if (patch.mode === 'jarvis' || patch.mode === 'speaker') {
      record.mode = patch.mode;
      const micOn = patch.mode === 'jarvis';
      if (link.send({ type: 'mic', value: micOn })) link.micOn = micOn;
      if (!micOn && this.conversation?.holder === id) this.conversation.session.end('done');
    }
    this.save();
    this.broadcast();
    return { ok: true };
  }

  remove(id: string) {
    if (this.conversation?.holder === id) this.conversation.session.end('done');
    this.links.get(id)?.close();
    this.links.delete(id);
    for (const link of this.links.values()) {
      if (link.record.follow === id) link.record.follow = 'computer';
    }
    this.save();
    this.broadcast();
  }

  test(id: string): boolean {
    return this.links.get(id)?.send({ type: 'test' }) ?? false;
  }

  reconnect(id: string) {
    this.links.get(id)?.reconnect();
  }
}

const globalHub = globalThis as typeof globalThis & { __jarvisSpeakerHub?: SpeakerHub };

/** One hub per server process, surviving dev-mode module reloads. */
export function getHub(): SpeakerHub {
  if (!globalHub.__jarvisSpeakerHub) globalHub.__jarvisSpeakerHub = new SpeakerHub();
  return globalHub.__jarvisSpeakerHub;
}
