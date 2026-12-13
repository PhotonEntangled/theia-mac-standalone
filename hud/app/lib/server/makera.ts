import dgram from 'node:dgram';
import net from 'node:net';

/**
 * Makera mills announce themselves on UDP 3333 and take commands on TCP 2222.
 * Current firmware wraps every command in a frame:
 *   0x86 0x68, length, type, data, CRC-16/XMODEM, 0x55 0xAA.
 * Older firmware speaks plain lines. A mill allows one network client, so a
 * command opens a connection, speaks, and closes it.
 */

const DISCOVERY_PORT = 3333;

const SINGLE = 0xa1;
const MULTI = 0xa2;

export const MAKERA_COMMANDS = [
  'M821',
  'M822',
  'M8',
  'M9',
  'M801 S100',
  'M802',
  'M331',
  'M332',
  'M851 S100',
  'M852',
  '?',
  'diagnose',
  'M114',
] as const;

export interface DiscoveredMill {
  ip: string;
  port: number;
  name: string;
  busy: boolean;
  message: string;
}

export interface MakeraReply {
  mode: 'framed' | 'plain';
  reply: string;
  state: string | null;
  position: [number, number, number] | null;
}

export function isMakeraCommand(value: string): boolean {
  return (MAKERA_COMMANDS as readonly string[]).includes(value);
}

export function isIpv4(value: string): boolean {
  const parts = value.split('.');
  if (parts.length !== 4) return false;
  return parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

/** CRC-16/XMODEM, the checksum Makera frames carry. */
export function crc16xmodem(buf: Buffer): number {
  let crc = 0;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i] << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc & 0xffff;
}

export function encodeFrame(ptype: number, data: Buffer): Buffer {
  const len = 1 + data.length + 2;
  const head = Buffer.concat([Buffer.from([(len >> 8) & 0xff, len & 0xff, ptype]), data]);
  const crc = crc16xmodem(head);
  return Buffer.concat([
    Buffer.from([0x86, 0x68]),
    head,
    Buffer.from([(crc >> 8) & 0xff, crc & 0xff, 0x55, 0xaa]),
  ]);
}

/** Pulls the machine name, address, and busy flag out of a UDP announcement. */
export function parseAnnouncement(message: string, remoteIp: string): DiscoveredMill | null {
  const text = message.replace(/\0/g, '').trim();
  const parts = text.split(',').map((part) => part.trim()).filter(Boolean);
  const advertised = parts.find((part) => isIpv4(part)) ?? '';
  const ip = isIpv4(remoteIp) ? remoteIp : advertised;
  if (!ip) return null;
  const portField = parts.find((part) => /^\d{2,5}$/.test(part) && !isIpv4(part));
  const port = portField ? Number(portField) : 2222;
  const namePart = parts.find((part) => part !== ip && part !== portField && part !== '0' && part !== '1');
  return {
    ip,
    port: port >= 1 && port <= 65535 ? port : 2222,
    name: (namePart || 'Makera').slice(0, 64),
    busy: parts.length >= 4 && parts[3] === '1',
    message: text.slice(0, 180),
  };
}

export function parseStatus(text: string): { state: string; position: [number, number, number] | null; raw: string } | null {
  const start = text.indexOf('<');
  const end = text.indexOf('>', start);
  if (start < 0 || end < 0) return null;
  const raw = text.slice(start, end + 1);
  const inner = text.slice(start + 1, end);
  const state = inner.split(/[|,]/)[0]?.trim() || 'Unknown';
  const mpos = /MPos:([-\d.]+),([-\d.]+),([-\d.]+)/.exec(inner);
  const position = mpos
    ? [Number(mpos[1]), Number(mpos[2]), Number(mpos[3])] as [number, number, number]
    : null;
  return { state, position, raw };
}

export function decodeFrames(data: Buffer): Buffer[] {
  const frames: Buffer[] = [];
  const decoder = createDecoder((payload) => frames.push(payload));
  decoder.feed(data);
  return frames;
}

function createDecoder(onFrame: (data: Buffer) => void) {
  let state = 0;
  let previous = 0;
  let need = 0;
  const buf: number[] = [];
  let foot = 0;

  const push = (byte: number) => {
    if (state === 0) {
      if (((previous << 8) | byte) === 0x8668) {
        state = 1;
        need = 2;
        buf.length = 0;
      }
      previous = byte;
      return;
    }
    if (state === 1) {
      buf.push(byte);
      need -= 1;
      if (need === 0) {
        const len = (buf[0] << 8) | buf[1];
        if (len < 3 || len > 8200) {
          state = 0;
          return;
        }
        state = 2;
        need = len;
      }
      return;
    }
    if (state === 2) {
      buf.push(byte);
      need -= 1;
      if (need === 0) {
        state = 3;
        need = 2;
        foot = 0;
      }
      return;
    }
    foot = ((foot << 8) | byte) & 0xffff;
    need -= 1;
    if (need > 0) return;
    state = 0;
    if (foot !== 0x55aa || buf.length < 5) return;
    const packet = Buffer.from(buf);
    const crc = crc16xmodem(packet.subarray(0, packet.length - 2));
    const received = packet.readUInt16BE(packet.length - 2);
    if (crc !== received) return;
    onFrame(packet.subarray(3, packet.length - 2));
  };

  return {
    feed(data: Buffer) {
      for (const byte of data) push(byte);
    },
  };
}

let discovery: Promise<DiscoveredMill[]> | null = null;

/** Listens for mill announcements. A second caller shares the listen already running. */
export function discoverMakera(timeoutMs = 5000): Promise<DiscoveredMill[]> {
  if (discovery) return discovery;
  const listen = new Promise<DiscoveredMill[]>((resolve, reject) => {
    const found = new Map<string, DiscoveredMill>();
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      try { socket.close(); } catch { /* already closed */ }
      if (err && found.size === 0) reject(err);
      else resolve([...found.values()]);
    };
    socket.on('error', (err: NodeJS.ErrnoException) => {
      finish(new Error(err.code === 'EADDRINUSE'
        ? 'Port 3333 is already in use on this computer.'
        : err.message));
    });
    socket.on('message', (buffer, remote) => {
      const mill = parseAnnouncement(buffer.toString('utf8'), remote.address);
      if (mill) found.set(mill.ip, mill);
    });
    socket.bind(DISCOVERY_PORT, '0.0.0.0');
    setTimeout(() => finish(), timeoutMs);
  });
  discovery = listen.finally(() => { discovery = null; });
  return discovery;
}

const talking = new Set<string>();

function reachError(ip: string, port: number, err: NodeJS.ErrnoException): string {
  if (err.code === 'EHOSTUNREACH' || err.code === 'ENETUNREACH' || err.code === 'EHOSTDOWN') {
    return `Could not reach ${ip}. It announced itself, but this computer has no route to that address.`;
  }
  if (err.code === 'ECONNREFUSED') return `${ip} refused the control connection on port ${port}.`;
  if (err.code === 'ETIMEDOUT') return `${ip} did not answer on port ${port}.`;
  return `Could not reach ${ip}.`;
}

function packetFor(command: string, framed: boolean): Buffer {
  if (command === '?') {
    return framed ? encodeFrame(SINGLE, Buffer.from([0x3f])) : Buffer.from('?');
  }
  const line = `${command}\n`;
  return framed ? encodeFrame(MULTI, Buffer.from(line)) : Buffer.from(line);
}

function talk(ip: string, port: number, command: string): Promise<MakeraReply> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: ip, port });
    const pieces: Buffer[] = [];
    let framedText = '';
    let frames = 0;
    const decoder = createDecoder((payload) => {
      frames += 1;
      framedText += payload.toString('utf8');
    });
    let settled = false;
    const close = (result?: MakeraReply, err?: Error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) reject(err);
      else resolve(result as MakeraReply);
    };
    const visible = () => (frames > 0
      ? framedText
      : Buffer.concat(pieces).toString('latin1').replace(/[^\x09\x0a\x0d\x20-\x7e]/g, ''));

    socket.setTimeout(4000, () => close(undefined, new Error(`${ip} did not answer on port ${port}.`)));
    socket.once('error', (err: NodeJS.ErrnoException) => close(undefined, new Error(reachError(ip, port, err))));
    socket.on('data', (data) => {
      pieces.push(data);
      decoder.feed(data);
    });
    socket.once('connect', () => {
      socket.setTimeout(0);
      try { socket.setNoDelay(true); } catch { /* optional */ }
      socket.write(encodeFrame(SINGLE, Buffer.from([0x3f])));
      setTimeout(() => {
        if (!settled && frames === 0) socket.write(Buffer.from('?'));
      }, 350);
      setTimeout(() => {
        if (settled) return;
        const plain = frames === 0 && /<|ok/i.test(visible());
        const mode = plain ? 'plain' : 'framed';
        if (command !== '?') socket.write(packetFor(command, mode === 'framed'));
        setTimeout(() => {
          const reply = visible().trim().slice(0, 2000);
          const status = parseStatus(reply);
          close({ mode, reply, state: status?.state ?? null, position: status?.position ?? null });
        }, command === '?' ? 450 : 900);
      }, 800);
    });
  });
}

/** Opens the control port, sends one allowlisted command, and disconnects. */
export function sendMakeraCommand(ip: string, port: number, command: string): Promise<MakeraReply> {
  if (talking.has(ip)) return Promise.reject(new Error('Already talking to that machine.'));
  talking.add(ip);
  return talk(ip, port, command).finally(() => talking.delete(ip));
}
