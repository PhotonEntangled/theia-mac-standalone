import crypto from 'crypto';
import tls from 'tls';
import { jpegSplitter, type FeedSource } from './feeds';

/**
 * Bambu Lab cameras, read straight from the printer on the local network.
 *
 * Bambu's cloud does not hand out video, but the printer does:
 *
 *   X1, H2 series   RTSP over TLS on port 322 (rtsps://bblp:<code>@<ip>:322/streaming/live/1),
 *                   H.264. Only while "LAN Only Liveview" is on in the printer's settings.
 *   P1, A1 series   a stream of JPEG pictures over TLS on port 6000, after an
 *                   80-byte sign-in packet.
 *
 * Both sign in as "bblp" with the printer's access code. The printer's
 * certificate is its own, issued by Bambu for the device and not for its
 * address, so it cannot be checked against the address here; the connection
 * is still encrypted and only ever goes to an address on the local network.
 *
 * There is no video decoder in the app's server side, so H.264 is passed to
 * the window as it arrives and decoded there (see PrinterCamera).
 */

export type VideoRecord =
  | { kind: 'config'; codec: string }
  | { kind: 'key' | 'delta'; timestamp: number; data: Buffer };

const USER = 'bblp';
const START_CODE = Buffer.from([0, 0, 0, 1]);

interface RtspReply { status: number; headers: Record<string, string>; body: string }

const md5 = (text: string) => crypto.createHash('md5').update(text).digest('hex');

/** Friendly words for the ways a camera connection fails. */
function explain(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  if (/ECONNREFUSED/.test(text)) return 'The printer is not accepting camera connections. Turn on "LAN Only Liveview" on the printer\'s screen (Settings > General), then try again.';
  if (/ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|timed out/i.test(text)) return 'The printer did not answer at that address. Check it is on and on the same network.';
  if (/ECONNRESET|socket hang up/i.test(text)) return 'The printer closed the camera connection.';
  return text;
}

export function bambuRtspSource(host: string, accessCode: string, path = '/streaming/live/1'): FeedSource<VideoRecord> {
  return (emit, end) => {
    const url = `rtsps://${host}:322${path}`;
    const socket = tls.connect({ host, port: 322, rejectUnauthorized: false, timeout: 10_000 });
    let closed = false;
    let pending: Buffer = Buffer.alloc(0);
    let cseq = 0;
    let session = '';
    let auth: { scheme: 'digest'; realm: string; nonce: string } | { scheme: 'basic' } | null = null;
    let rtpChannel = 0;
    let keepAlive: ReturnType<typeof setInterval> | null = null;
    const waiting = new Map<number, (reply: RtspReply) => void>();

    const stop = (reason?: string) => {
      if (closed) return;
      closed = true;
      if (keepAlive) clearInterval(keepAlive);
      socket.destroy();
      end(reason);
    };

    const authorization = (method: string, uri: string): string | null => {
      if (!auth) return null;
      if (auth.scheme === 'basic') return `Basic ${Buffer.from(`${USER}:${accessCode}`).toString('base64')}`;
      const response = md5(`${md5(`${USER}:${auth.realm}:${accessCode}`)}:${auth.nonce}:${md5(`${method}:${uri}`)}`);
      return `Digest username="${USER}", realm="${auth.realm}", nonce="${auth.nonce}", uri="${uri}", response="${response}"`;
    };

    const send = (method: string, uri: string, headers: Record<string, string> = {}, wait = true): Promise<RtspReply> => {
      const id = ++cseq;
      const lines = [`${method} ${uri} RTSP/1.0`, `CSeq: ${id}`, 'User-Agent: Jarvis'];
      const credentials = authorization(method, uri);
      if (credentials) lines.push(`Authorization: ${credentials}`);
      if (session) lines.push(`Session: ${session}`);
      for (const [key, value] of Object.entries(headers)) lines.push(`${key}: ${value}`);
      socket.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (!wait) return Promise.resolve({ status: 0, headers: {}, body: '' });
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { waiting.delete(id); reject(new Error('The printer camera timed out.')); }, 10_000);
        waiting.set(id, (reply) => { clearTimeout(timer); resolve(reply); });
      });
    };

    /** Sends a request, signing in and trying once more if the printer asks for it. */
    const ask = async (method: string, uri: string, headers: Record<string, string> = {}): Promise<RtspReply> => {
      let reply = await send(method, uri, headers);
      if (reply.status === 401 && !auth) {
        const challenge = reply.headers['www-authenticate'] ?? '';
        const realm = /realm="([^"]*)"/i.exec(challenge)?.[1];
        const nonce = /nonce="([^"]*)"/i.exec(challenge)?.[1];
        auth = /^digest/i.test(challenge) && realm !== undefined && nonce !== undefined ? { scheme: 'digest', realm, nonce } : { scheme: 'basic' };
        reply = await send(method, uri, headers);
      }
      if (reply.status === 401) throw new Error('The printer refused its access code. Sign in to Bambu again on the 3D Printers page so Jarvis gets the current one.');
      if (reply.status !== 200) throw new Error(`The printer camera answered ${reply.status} to ${method}.`);
      return reply;
    };

    // ── H.264 out of RTP ──────────────────────────────────────────────────
    let nals: Buffer[] = [];
    let fragment: Buffer[] | null = null;
    let timestamp = -1;
    let sps: Buffer | null = null;
    let pps: Buffer | null = null;
    let announced = '';

    const takeParameterSet = (nal: Buffer) => {
      const type = nal[0] & 0x1f;
      if (type === 7) sps = Buffer.from(nal);
      else if (type === 8) pps = Buffer.from(nal);
    };

    const flush = () => {
      const unit = nals;
      nals = [];
      if (!unit.length) return;
      let key = false;
      let picture = false;
      for (const nal of unit) {
        const type = nal[0] & 0x1f;
        takeParameterSet(nal);
        if (type === 5) key = true;
        if (type === 5 || type === 1) picture = true;
      }
      if (!picture || !sps || !pps) return;
      const codec = `avc1.${sps.subarray(1, 4).toString('hex')}`;
      if (codec !== announced) {
        announced = codec;
        emit({ kind: 'config', codec }, true);
      }
      const parts: Buffer[] = [];
      if (key && !unit.some((n) => (n[0] & 0x1f) === 7)) parts.push(START_CODE, sps, START_CODE, pps);
      for (const nal of unit) parts.push(START_CODE, nal);
      emit({ kind: key ? 'key' : 'delta', timestamp, data: Buffer.concat(parts) });
    };

    const onRtp = (packet: Buffer) => {
      if (packet.length < 12) return;
      let offset = 12 + (packet[0] & 0x0f) * 4;
      if (packet[0] & 0x10) {
        if (packet.length < offset + 4) return;
        offset += 4 + packet.readUInt16BE(offset + 2) * 4;
      }
      let finish = packet.length;
      if (packet[0] & 0x20) finish -= packet[finish - 1];
      if (finish <= offset) return;
      const payload = packet.subarray(offset, finish);
      const stamp = packet.readUInt32BE(4);
      if (stamp !== timestamp && nals.length) flush();
      timestamp = stamp;

      const type = payload[0] & 0x1f;
      if (type >= 1 && type <= 23) {
        nals.push(Buffer.from(payload));
      } else if (type === 24) {
        // Several small units in one packet, each with a two-byte length.
        let at = 1;
        while (at + 2 <= payload.length) {
          const size = payload.readUInt16BE(at);
          at += 2;
          if (!size || at + size > payload.length) break;
          nals.push(Buffer.from(payload.subarray(at, at + size)));
          at += size;
        }
      } else if (type === 28 && payload.length > 2) {
        // One large unit cut across packets.
        const header = payload[1];
        if (header & 0x80) fragment = [Buffer.from([(payload[0] & 0xe0) | (header & 0x1f)]), Buffer.from(payload.subarray(2))];
        else if (fragment) fragment.push(Buffer.from(payload.subarray(2)));
        if (header & 0x40 && fragment) {
          nals.push(Buffer.concat(fragment));
          fragment = null;
        }
      }
      if (packet[1] & 0x80) flush();
    };

    // ── The wire: replies and video share one connection ──────────────────
    const parse = () => {
      for (;;) {
        if (!pending.length) return;
        if (pending[0] === 0x24) {
          if (pending.length < 4) return;
          const size = pending.readUInt16BE(2);
          if (pending.length < 4 + size) return;
          if (pending[1] === rtpChannel) onRtp(pending.subarray(4, 4 + size));
          pending = pending.subarray(4 + size);
          continue;
        }
        if (pending.length >= 5 && pending.subarray(0, 5).toString('latin1') !== 'RTSP/') {
          // Lost the place: skip to the next thing that looks like a start.
          const next = pending.indexOf(0x24, 1);
          pending = next < 0 ? Buffer.alloc(0) : pending.subarray(next);
          continue;
        }
        const headEnd = pending.indexOf('\r\n\r\n');
        if (headEnd < 0) return;
        const head = pending.subarray(0, headEnd).toString('latin1').split('\r\n');
        const headers: Record<string, string> = {};
        for (const line of head.slice(1)) {
          const colon = line.indexOf(':');
          if (colon > 0) headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
        }
        const bodySize = Number(headers['content-length'] ?? 0) || 0;
        if (pending.length < headEnd + 4 + bodySize) return;
        const body = pending.subarray(headEnd + 4, headEnd + 4 + bodySize).toString('utf8');
        pending = pending.subarray(headEnd + 4 + bodySize);
        const id = Number(headers.cseq);
        const resolve = waiting.get(id);
        if (resolve) {
          waiting.delete(id);
          resolve({ status: Number(head[0].split(' ')[1]) || 0, headers, body });
        }
      }
    };

    socket.on('data', (chunk: Buffer) => {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      try { parse(); } catch (err) { stop(explain(err)); }
    });
    socket.on('timeout', () => stop('The printer did not answer at that address. Check it is on and on the same network.'));
    socket.on('error', (err) => stop(explain(err)));
    socket.on('close', () => stop('The printer closed the camera connection.'));

    socket.once('secureConnect', () => {
      socket.setTimeout(20_000);
      void (async () => {
        try {
          const described = await ask('DESCRIBE', url, { Accept: 'application/sdp' });
          const video = described.body.split(/\r?\nm=/).find((section) => section.startsWith('video'));
          if (!video) throw new Error('The printer camera offered no video.');
          const codec = /a=rtpmap:\d+\s+([A-Za-z0-9]+)\//.exec(video)?.[1]?.toUpperCase();
          if (codec && codec !== 'H264') throw new Error(`This printer's camera sends ${codec} video, which Jarvis cannot show yet.`);
          for (const set of (/sprop-parameter-sets=([^;\s]+)/.exec(video)?.[1] ?? '').split(',')) {
            if (set) takeParameterSet(Buffer.from(set, 'base64'));
          }
          const baseUrl = (described.headers['content-base'] ?? `${url}/`).replace(/\/?$/, '/');
          const control = /a=control:(\S+)/.exec(video)?.[1] ?? '';
          const track = /^rtsps?:\/\//i.test(control) ? control : control && control !== '*' ? `${baseUrl}${control}` : url;

          const setup = await ask('SETUP', track, { Transport: 'RTP/AVP/TCP;unicast;interleaved=0-1' });
          session = (setup.headers.session ?? '').split(';')[0];
          rtpChannel = Number(/interleaved=(\d+)/.exec(setup.headers.transport ?? '')?.[1] ?? 0);
          await ask('PLAY', url, { Range: 'npt=0.000-' });
          // Asked every so often so the printer knows someone is still watching.
          keepAlive = setInterval(() => { if (!closed) void send('GET_PARAMETER', url, {}, false); }, 15_000);
        } catch (err) {
          stop(explain(err));
        }
      })();
    });

    return () => stop();
  };
}

/** P1 and A1 series: JPEG pictures over TLS on port 6000. */
export function bambuJpegSource(host: string, accessCode: string): FeedSource<Buffer> {
  return (emit, end) => {
    const socket = tls.connect({ host, port: 6000, rejectUnauthorized: false, timeout: 10_000 });
    let closed = false;
    const stop = (reason?: string) => {
      if (closed) return;
      closed = true;
      socket.destroy();
      end(reason);
    };
    const split = jpegSplitter((jpeg) => emit(Buffer.from(jpeg)));

    socket.once('secureConnect', () => {
      socket.setTimeout(20_000);
      const hello = Buffer.alloc(80);
      hello.writeUInt32LE(0x40, 0);
      hello.writeUInt32LE(0x3000, 4);
      hello.write(USER, 16, 32, 'ascii');
      hello.write(accessCode, 48, 32, 'ascii');
      socket.write(hello);
    });
    socket.on('data', (chunk: Buffer) => split(chunk));
    socket.on('timeout', () => stop('The printer did not answer at that address. Check it is on and on the same network.'));
    socket.on('error', (err) => stop(explain(err)));
    socket.on('close', () => stop('The printer closed the camera connection. Check its access code and that its camera is on.'));
    return () => stop();
  };
}
