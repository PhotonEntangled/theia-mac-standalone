/// <reference types="w3c-web-serial" />
/**
 * Talking to a Jarvis Speaker over USB: flashing the bundled firmware with
 * esptool-js, then the firmware's setup protocol (one JSON object per line,
 * replies prefixed "JARVIS:") to scan for and join Wi-Fi.
 *
 * The firmware image comes from public/firmware/, compiled by
 * .github/workflows/firmware.yml. The user only ever sees progress.
 */

import type { JarvisWifiNetwork } from '../window-electron';

const ESPRESSIF_VID = 0x303a;
const SERIAL_FILTERS: SerialPortFilter[] = [
  { usbVendorId: ESPRESSIF_VID },
  { usbVendorId: 0x1a86 },
  { usbVendorId: 0x10c4 },
];
const SERIAL_BAUD = 115200;

export interface FirmwareManifest {
  version: string;
  size: number;
  sha256: string;
  address: number;
}

export interface SpeakerInfo {
  id: string;
  host: string;
  name: string;
  fw: string;
  ssid: string;
  ip: string;
  provisioned: boolean;
}

export type ProvisionError = 'wrong_password' | 'network_not_found' | 'timeout' | 'storage' | 'no_reply';

export interface ProvisionResult {
  ok: boolean;
  error?: ProvisionError;
  info?: SpeakerInfo;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function webSerialAvailable(): boolean {
  return typeof navigator !== 'undefined' && 'serial' in navigator;
}

export async function loadFirmwareManifest(): Promise<FirmwareManifest | null> {
  try {
    const res = await fetch('/firmware/jarvis-speaker.json', { cache: 'no-store' });
    if (!res.ok) return null;
    return (await res.json()) as FirmwareManifest;
  } catch {
    return null;
  }
}

/**
 * Asks for the plugged-in speaker. Must run straight from a click: Web Serial
 * needs a user gesture. The main process picks the ESP32 port itself.
 */
export async function requestSpeakerPort(): Promise<SerialPort | null> {
  try {
    return await navigator.serial.requestPort({ filters: SERIAL_FILTERS });
  } catch {
    return null;
  }
}

/** A speaker port this window already has permission for, if one is plugged in. */
async function grantedPort(): Promise<SerialPort | null> {
  const ports = await navigator.serial.getPorts();
  return ports.find((p) => p.getInfo().usbVendorId === ESPRESSIF_VID) ?? ports[0] ?? null;
}

/** Waits for the speaker to come back after a reset, which can re-enumerate USB. */
export async function waitForSpeakerPort(previous: SerialPort, timeoutMs = 10_000): Promise<SerialPort | null> {
  const deadline = Date.now() + timeoutMs;
  await sleep(800);
  while (Date.now() < deadline) {
    const ports = await navigator.serial.getPorts();
    if (ports.includes(previous)) return previous;
    const port = await grantedPort();
    if (port) return port;
    await sleep(300);
  }
  return null;
}

/* ── Setup protocol ───────────────────────────────────────────────── */

type Reply = Record<string, unknown> & { type?: string };

class SpeakerLine {
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private waiters: { type: string; resolve: (reply: Reply) => void }[] = [];
  private listeners: ((reply: Reply) => void)[] = [];
  private pump: Promise<void> | null = null;

  constructor(private readonly port: SerialPort) {}

  async open() {
    await this.port.open({ baudRate: SERIAL_BAUD });
    this.reader = this.port.readable!.getReader();
    this.pump = this.readLoop(this.reader);
  }

  private async readLoop(reader: ReadableStreamDefaultReader<Uint8Array>) {
    const decoder = new TextDecoder();
    let pending = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        pending += decoder.decode(value, { stream: true });
        let newline = pending.indexOf('\n');
        while (newline >= 0) {
          const line = pending.slice(0, newline).trim();
          pending = pending.slice(newline + 1);
          this.handleLine(line);
          newline = pending.indexOf('\n');
        }
        if (pending.length > 8192) pending = '';
      }
    } catch {
      // The port closed or the device reset; callers time out on their own.
    }
  }

  private handleLine(line: string) {
    const at = line.indexOf('JARVIS:');
    if (at < 0) return;
    let reply: Reply;
    try {
      reply = JSON.parse(line.slice(at + 7));
    } catch {
      return;
    }
    for (const listener of this.listeners) listener(reply);
    const index = this.waiters.findIndex((w) => w.type === reply.type);
    if (index >= 0) this.waiters.splice(index, 1)[0].resolve(reply);
  }

  onReply(listener: (reply: Reply) => void) {
    this.listeners.push(listener);
  }

  async send(command: Record<string, unknown>) {
    const writer = this.port.writable!.getWriter();
    try {
      await writer.write(new TextEncoder().encode(JSON.stringify(command) + '\n'));
    } finally {
      writer.releaseLock();
    }
  }

  waitFor(type: string, timeoutMs: number): Promise<Reply | null> {
    return new Promise((resolve) => {
      const waiter = { type, resolve: (reply: Reply) => { clearTimeout(timer); resolve(reply); } };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== waiter);
        resolve(null);
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  async close() {
    try {
      await this.reader?.cancel();
    } catch {
      // already gone
    }
    this.reader?.releaseLock();
    await this.pump?.catch(() => {});
    try {
      await this.port.close();
    } catch {
      // already closed
    }
  }
}

async function withLine<T>(port: SerialPort, fn: (line: SpeakerLine) => Promise<T>): Promise<T> {
  const line = new SpeakerLine(port);
  await line.open();
  try {
    return await fn(line);
  } finally {
    await line.close();
  }
}

function toInfo(reply: Reply): SpeakerInfo {
  const str = (key: string) => (typeof reply[key] === 'string' ? (reply[key] as string) : '');
  return {
    id: str('id'),
    host: str('host'),
    name: str('name'),
    fw: str('fw'),
    ssid: str('ssid'),
    ip: str('ip'),
    provisioned: reply.provisioned === true,
  };
}

/** Asks the speaker who it is. Null when it is not running Jarvis firmware. */
export async function probeSpeaker(port: SerialPort, timeoutMs = 3500): Promise<SpeakerInfo | null> {
  try {
    return await withLine(port, async (line) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        await line.send({ cmd: 'info' });
        const reply = await line.waitFor('info', 700);
        if (reply?.id) return toInfo(reply);
      }
      return null;
    });
  } catch {
    return null;
  }
}

/** Networks the speaker itself can hear: always accurate, 2.4 GHz only. */
export async function scanWithSpeaker(port: SerialPort): Promise<JarvisWifiNetwork[]> {
  try {
    return await withLine(port, async (line) => {
      await line.send({ cmd: 'scan' });
      const reply = await line.waitFor('scan', 15_000);
      const list = Array.isArray(reply?.networks) ? (reply!.networks as { ssid: string; secure: boolean }[]) : [];
      return list.map((n) => ({ ssid: n.ssid, secure: n.secure, band: '2.4' as const }));
    });
  } catch {
    return [];
  }
}

export async function provisionSpeaker(
  port: SerialPort,
  settings: { ssid: string; password: string; token: string; name: string },
  onJoining?: () => void,
): Promise<ProvisionResult> {
  try {
    return await withLine(port, async (line) => {
      line.onReply((reply) => {
        if (reply.type === 'joining') onJoining?.();
      });
      await line.send({ cmd: 'provision', ...settings });
      const reply = await line.waitFor('provisioned', 45_000);
      if (!reply) return { ok: false, error: 'no_reply' as const };
      if (reply.ok === true) return { ok: true, info: toInfo(reply) };
      return { ok: false, error: (reply.error as ProvisionError) ?? 'timeout' };
    });
  } catch {
    return { ok: false, error: 'no_reply' };
  }
}

/* ── Flashing ─────────────────────────────────────────────────────── */

function toBinaryString(bytes: Uint8Array): string {
  let out = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    out += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + step)));
  }
  return out;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export class FlashError extends Error {
  constructor(
    public readonly code: 'no_firmware' | 'corrupt_firmware' | 'wrong_chip' | 'connect_failed' | 'write_failed',
    message: string,
  ) {
    super(message);
  }
}

/**
 * Writes the bundled firmware and restarts the speaker. `onProgress` gets 0-1.
 * The port must be closed; esptool opens it itself.
 */
export async function flashSpeaker(port: SerialPort, onProgress: (fraction: number) => void): Promise<void> {
  const manifest = await loadFirmwareManifest();
  const res = manifest ? await fetch('/firmware/jarvis-speaker.bin', { cache: 'no-store' }) : null;
  if (!manifest || !res?.ok) throw new FlashError('no_firmware', 'The speaker software is missing from this copy of Jarvis.');
  const bytes = new Uint8Array(await res.arrayBuffer());
  if ((await sha256Hex(bytes)) !== manifest.sha256) {
    throw new FlashError('corrupt_firmware', 'The speaker software failed its integrity check.');
  }

  const { ESPLoader, Transport } = await import('esptool-js');
  const transport = new Transport(port, false);
  const silent = { clean() {}, writeLine() {}, write() {} };
  const loader = new ESPLoader({ transport, baudrate: 921600, romBaudrate: 115200, terminal: silent });

  try {
    let chip: string;
    try {
      chip = await loader.main();
    } catch {
      throw new FlashError('connect_failed', 'Could not talk to the speaker.');
    }
    if (!/ESP32-S3/i.test(chip)) {
      throw new FlashError('wrong_chip', `This device is a ${chip}, not a Jarvis Speaker board.`);
    }
    try {
      await loader.writeFlash({
        fileArray: [{ data: toBinaryString(bytes), address: manifest.address ?? 0 }],
        flashSize: 'keep',
        flashMode: 'keep',
        flashFreq: 'keep',
        eraseAll: false,
        compress: true,
        reportProgress: (_index, written, total) => onProgress(total ? written / total : 0),
      });
      onProgress(1);
      await loader.after('hard_reset');
    } catch (err) {
      if (err instanceof FlashError) throw err;
      throw new FlashError('write_failed', 'Writing to the speaker was interrupted.');
    }
  } finally {
    await transport.disconnect().catch(() => {});
  }
}
