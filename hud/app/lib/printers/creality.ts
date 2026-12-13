import { OFFLINE, portOpen, webSocketCtor, type Driver } from './driver';
import { jobName, num, type DriverStatus, type PrinterCommand } from './types';

/**
 * Creality printers that run Creality OS (K1, K2, Hi, Ender 3 V3, SPARKX).
 *
 * The printer serves a WebSocket on port 9999, the one Creality Print uses on
 * the local network. It pushes its readings as JSON a few keys at a time,
 * pings with {"ModeCode":"heart_beat"} (answered with a bare "ok"), and takes
 * {"method":"set","params":{...}} to pause, resume or stop. No sign-in.
 *
 * The camera is WebRTC on port 8000 on current firmware, and an MJPEG stream
 * on port 8080 on older K1 firmware.
 */

export const CREALITY_WS_PORT = 9999;
export const CREALITY_WEBRTC_PORT = 8000;
export const CREALITY_MJPEG_PORT = 8080;

const POLL_MS = 10_000;
const STALE_MS = 35_000;

export function crealityStatus(data: Record<string, unknown>, online: boolean): DriverStatus {
  if (!online) return { ...OFFLINE, name: str(data.hostname), model: str(data.model) };
  const file = jobName(data.printFileName);
  const progress = num(data.printProgress) ?? num(data.dProgress);
  const code = num(data.state);
  let state: DriverStatus['state'] = 'idle';
  if (code === 5 || data.pause === 1 || data.isPaused === 1) state = 'paused';
  else if (code === 1) state = 'printing';
  else if (file && progress !== undefined && progress >= 100) state = 'finished';
  else if (code === 3) state = 'failed';
  const active = state === 'printing' || state === 'paused';
  return {
    online: true,
    state,
    name: str(data.hostname),
    model: str(data.model),
    job: active || state === 'finished' ? file : undefined,
    progress: active || state === 'finished' ? progress : undefined,
    remainingSecs: active ? num(data.printLeftTime) ?? num(data.printTimeLeft) : undefined,
    nozzle: num(data.nozzleTemp),
    nozzleTarget: num(data.targetNozzleTemp),
    bed: num(data.bedTemp0),
    bedTarget: num(data.targetBedTemp0),
    chamber: num(data.boxTemp),
  };
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** Where this printer's camera is: asked once, then remembered. */
async function findCamera(host: string, webrtcHint: boolean): Promise<Pick<DriverStatus, 'camera' | 'cameraUrl' | 'cameraNote'>> {
  if (webrtcHint || (await portOpen(host, CREALITY_WEBRTC_PORT, 800))) {
    return { camera: 'webrtc', cameraUrl: `http://${host}:${CREALITY_WEBRTC_PORT}/call/webrtc_local` };
  }
  if (await portOpen(host, CREALITY_MJPEG_PORT, 800)) {
    return { camera: 'mjpeg', cameraUrl: `http://${host}:${CREALITY_MJPEG_PORT}/?action=stream` };
  }
  return { camera: 'none', cameraNote: 'This printer is not sharing a camera on the network.' };
}

export function crealityDriver(host: string): Driver {
  let socket: WebSocket | null = null;
  let data: Record<string, unknown> = {};
  let lastMessage = 0;
  let stopped = false;
  let retry = 2000;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let poll: ReturnType<typeof setInterval> | null = null;
  let camera: Pick<DriverStatus, 'camera' | 'cameraUrl' | 'cameraNote'> | null = null;
  let cameraAsked = false;

  const send = (payload: unknown) => {
    if (socket?.readyState === 1) socket.send(typeof payload === 'string' ? payload : JSON.stringify(payload));
  };

  const connect = async () => {
    if (stopped) return;
    try {
      const WS = await webSocketCtor();
      const ws = new WS(`ws://${host}:${CREALITY_WS_PORT}`);
      socket = ws;
      ws.onopen = () => {
        retry = 2000;
        send({ method: 'get', params: { ReqPrinterPara: 1 } });
      };
      ws.onmessage = (event: MessageEvent) => {
        const text = typeof event.data === 'string' ? event.data : '';
        if (!text || text === 'ok') return;
        try {
          const payload = JSON.parse(text) as Record<string, unknown>;
          if (payload.ModeCode === 'heart_beat') { send('ok'); return; }
          lastMessage = Date.now();
          data = { ...data, ...payload };
        } catch { /* not JSON: nothing to read */ }
      };
      ws.onclose = () => {
        if (socket === ws) socket = null;
        if (stopped) return;
        retryTimer = setTimeout(connect, retry);
        retry = Math.min(retry * 2, 60_000);
      };
      ws.onerror = () => { try { ws.close(); } catch { /* closing */ } };
    } catch {
      retryTimer = setTimeout(connect, retry);
      retry = Math.min(retry * 2, 60_000);
    }
  };

  void connect();
  poll = setInterval(() => send({ method: 'get', params: { ReqPrinterPara: 1 } }), POLL_MS);

  return {
    status() {
      const online = Date.now() - lastMessage < STALE_MS;
      if (online && !cameraAsked) {
        cameraAsked = true;
        void findCamera(host, data.webrtcSupport === 1).then((found) => { camera = found; });
      }
      return { ...crealityStatus(data, online), ...(camera ?? {}) };
    },
    async command(cmd: PrinterCommand) {
      if (socket?.readyState !== 1) throw new Error('The printer is not connected.');
      send({ method: 'set', params: cmd === 'stop' ? { stop: 1 } : { pause: cmd === 'pause' ? 1 : 0 } });
    },
    stop() {
      stopped = true;
      if (retryTimer) clearTimeout(retryTimer);
      if (poll) clearInterval(poll);
      try { socket?.close(); } catch { /* closing */ }
      socket = null;
    },
  };
}

/** Asks whatever is on port 9999 who it is. Null when it is not a Creality printer. */
export async function probeCreality(host: string, timeoutMs = 3000): Promise<{ name?: string; model?: string } | null> {
  let WS: Awaited<ReturnType<typeof webSocketCtor>>;
  try { WS = await webSocketCtor(); } catch { return null; }
  return new Promise((resolve) => {
    let seen: Record<string, unknown> = {};
    let ws: WebSocket;
    const finish = (found: boolean) => {
      clearTimeout(timer);
      try { ws.close(); } catch { /* closing */ }
      resolve(found ? { name: str(seen.hostname), model: str(seen.model) } : null);
    };
    const timer = setTimeout(() => finish(looksCreality(seen)), timeoutMs);
    try {
      ws = new WS(`ws://${host}:${CREALITY_WS_PORT}`);
    } catch { clearTimeout(timer); resolve(null); return; }
    ws.onopen = () => ws.send(JSON.stringify({ method: 'get', params: { ReqPrinterPara: 1 } }));
    ws.onmessage = (event: MessageEvent) => {
      const text = typeof event.data === 'string' ? event.data : '';
      try {
        const payload = JSON.parse(text) as Record<string, unknown>;
        if (payload.ModeCode === 'heart_beat') { ws.send('ok'); return; }
        seen = { ...seen, ...payload };
        // The name and model arrive in separate frames; wait briefly for both.
        if (looksCreality(seen) && seen.hostname && seen.model) finish(true);
      } catch { /* keep waiting */ }
    };
    ws.onerror = () => finish(looksCreality(seen));
  });
}

const looksCreality = (d: Record<string, unknown>) =>
  ['nozzleTemp', 'bedTemp0', 'printProgress', 'hostname', 'model', 'deviceState', 'webrtcSupport'].some((k) => k in d);
