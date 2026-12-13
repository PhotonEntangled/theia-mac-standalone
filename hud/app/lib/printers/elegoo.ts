import { OFFLINE, type Driver } from './driver';
import { jobName, num, type DriverStatus, type PrinterCommand } from './types';

/**
 * Elegoo Centauri Carbon 2.
 *
 * The printer runs its own MQTT broker on port 1883 (user "elegoo", password
 * "123456" or the access code set on its screen). A client registers, then
 * gets status on elegoo/<serial>/api_status as partial updates to merge, and
 * sends numbered methods on elegoo/<serial>/<client>/api_request. It must
 * ping every 10 seconds or the printer drops it. The printer accepts about
 * four clients at once, so this connection is closed when nobody is looking.
 *
 * The printer has to be in LAN mode (Settings > Network on its screen).
 * The camera is an MJPEG stream on port 8080.
 *
 * Protocol reference: the community notes in danielcherubini/elegoo-homeassistant
 * and Elegoo's own open-source elegoo-link SDK.
 */

export const ELEGOO_DISCOVERY_PORT = 52700;
export const ELEGOO_MQTT_PORT = 1883;
export const ELEGOO_CAMERA_PORT = 8080;

const METHOD = { attributes: 1001, status: 1002, pause: 1021, stop: 1022, resume: 1023, video: 1042, statusEvent: 6000, attributesEvent: 6008 } as const;

const BUSY: Record<number, string> = {
  0: 'Starting up', 3: 'Loading filament', 4: 'Loading filament', 5: 'Levelling', 6: 'Calibrating',
  7: 'Calibrating', 8: 'Self check', 9: 'Updating', 10: 'Homing', 11: 'Receiving a file',
  12: 'Making a timelapse', 13: 'Extruder maintenance', 15: 'Recovering',
};

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});

/** Partial updates carry only what changed, nested, so they are merged key by key. */
function deepMerge(into: Json, from: Json): Json {
  for (const [key, value] of Object.entries(from)) {
    if (value && typeof value === 'object' && !Array.isArray(value)) into[key] = deepMerge(obj(into[key]), value as Json);
    else into[key] = value;
  }
  return into;
}

export function elegooStatus(data: Json, attrs: Json, online: boolean): DriverStatus {
  const name = typeof attrs.hostname === 'string' ? attrs.hostname : typeof attrs.host_name === 'string' ? attrs.host_name : undefined;
  const model = typeof attrs.machine_model === 'string' ? attrs.machine_model : undefined;
  if (!online) return { ...OFFLINE, name, model };

  const machine = obj(data.machine_status);
  const print = obj(data.print_status);
  const code = num(machine.status);
  const klipper = typeof print.state === 'string' ? print.state : '';
  let state: DriverStatus['state'] = 'idle';
  let stateLabel: string | undefined;
  if (klipper === 'paused') state = 'paused';
  else if (code === 2 || klipper === 'printing') state = 'printing';
  else if (code === 14 || klipper === 'error') state = 'failed';
  else if (klipper === 'complete') state = 'finished';
  else if (code !== undefined && BUSY[code]) { state = 'busy'; stateLabel = BUSY[code]; }

  const active = state === 'printing' || state === 'paused';
  const camera = obj(data.external_device).camera;
  return {
    online: true,
    state,
    stateLabel,
    name,
    model,
    job: active || state === 'finished' ? jobName(print.filename) : undefined,
    progress: active || state === 'finished' ? num(print.progress) ?? num(machine.progress) : undefined,
    remainingSecs: active ? num(print.remaining_time_sec) : undefined,
    nozzle: num(obj(data.extruder).temperature),
    nozzleTarget: num(obj(data.extruder).target),
    bed: num(obj(data.heater_bed).temperature),
    bedTarget: num(obj(data.heater_bed).target),
    chamber: num(obj(data.ztemperature_sensor).temperature),
    ...(camera === false
      ? { camera: 'none' as const, cameraNote: 'This printer reports no camera attached.' }
      : { camera: 'mjpeg' as const }),
  };
}

export function elegooDriver(host: string, serial: string, accessCode?: string): Driver {
  let client: import('mqtt').MqttClient | null = null;
  let stopped = false;
  let registered = false;
  let lastMessage = 0;
  let nextId = 1;
  let authFailed = false;
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  const data: Json = {};
  let attrs: Json = {};

  // The printer's own web page names its clients this way; it turns others down.
  const clientId = `0cli${Date.now().toString(16).slice(-5)}${Math.floor(Math.random() * 4096).toString(16)}`.slice(0, 10);
  const requestId = `${Array.from({ length: 16 }, () => Math.floor(Math.random() * 16).toString(16)).join('')}${Date.now().toString(16)}`;
  const base = `elegoo/${serial}`;

  const request = (method: number, params: Json = {}) => {
    if (!client?.connected) return false;
    client.publish(`${base}/${clientId}/api_request`, JSON.stringify({ id: nextId++, method, params }));
    return true;
  };

  const start = async () => {
    const mqtt = await import('mqtt');
    if (stopped) return;
    const c = mqtt.connect(`mqtt://${host}:${ELEGOO_MQTT_PORT}`, {
      clientId,
      username: 'elegoo',
      password: accessCode || '123456',
      clean: true,
      keepalive: 60,
      reconnectPeriod: 15_000,
      connectTimeout: 8000,
      protocolVersion: 4,
    });
    client = c;

    c.on('connect', () => {
      authFailed = false;
      registered = false;
      c.subscribe(`${base}/${requestId}/register_response`, () => {
        c.publish(`${base}/api_register`, JSON.stringify({ client_id: clientId, request_id: requestId }));
      });
    });

    c.on('message', (topic: string, buf: Buffer) => {
      let msg: Json;
      try { msg = JSON.parse(buf.toString()) as Json; } catch { return; }
      lastMessage = Date.now();

      if (topic.endsWith('/register_response')) {
        if (msg.error !== 'ok') return;
        registered = true;
        c.subscribe([`${base}/api_status`, `${base}/${clientId}/api_response`], () => {
          request(METHOD.attributes);
          request(METHOD.status);
        });
        return;
      }
      const result = obj(msg.result);
      if (msg.method === METHOD.attributes || msg.method === METHOD.attributesEvent) attrs = { ...attrs, ...result };
      else if (msg.method === METHOD.status || msg.method === METHOD.statusEvent) deepMerge(data, result);
    });

    c.on('error', (err: Error & { code?: number }) => {
      if (err.code === 4 || err.code === 5 || /not authorized|bad user ?name or password/i.test(err.message)) {
        // Retrying a refused password every 15 seconds would only fill the printer's log.
        authFailed = true;
        c.end(true);
      }
    });

    heartbeat = setInterval(() => {
      if (!c.connected || !registered) return;
      c.publish(`${base}/${clientId}/api_request`, JSON.stringify({ type: 'PING' }));
    }, 10_000);
  };

  void start().catch(() => { /* the status shows it as offline */ });

  return {
    status() {
      const online = registered && Date.now() - lastMessage < 40_000;
      const status = elegooStatus(data, attrs, online);
      if (authFailed) return { ...status, cameraNote: 'The printer refused the access code. Remove it and add it again with the code shown on its screen.' };
      return status;
    },
    async command(cmd: PrinterCommand) {
      if (!registered || !request(METHOD[cmd])) throw new Error('The printer is not connected.');
    },
    async wakeCamera() {
      request(METHOD.video, { enable: true });
    },
    stop() {
      stopped = true;
      if (heartbeat) clearInterval(heartbeat);
      try { client?.end(true); } catch { /* closing */ }
      client = null;
    },
  };
}

export interface ElegooAnswer {
  host: string;
  name: string;
  model?: string;
  serial: string;
  needsAccessCode: boolean;
  lanMode: boolean;
}

/**
 * Asks Elegoo printers to announce themselves: one UDP question to every
 * address given (broadcast addresses for a scan, one printer for a direct ask).
 */
export async function askElegoo(addresses: string[], waitMs = 2500): Promise<ElegooAnswer[]> {
  const dgram = await import('dgram');
  return new Promise((resolve) => {
    const found = new Map<string, ElegooAnswer>();
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const finish = () => {
      try { socket.close(); } catch { /* closed */ }
      resolve([...found.values()]);
    };
    socket.on('error', finish);
    socket.on('message', (buf, from) => {
      try {
        const result = obj((JSON.parse(buf.toString()) as Json).result);
        const serial = typeof result.sn === 'string' ? result.sn : '';
        if (!serial) return;
        found.set(serial, {
          host: from.address,
          name: String(result.host_name || result.machine_model || 'Elegoo printer'),
          model: typeof result.machine_model === 'string' ? result.machine_model : undefined,
          serial,
          needsAccessCode: result.token_status === 1,
          lanMode: result.lan_status !== 0,
        });
      } catch { /* not an Elegoo answer */ }
    });
    socket.bind(() => {
      try { socket.setBroadcast(true); } catch { /* direct asks still work */ }
      const question = Buffer.from(JSON.stringify({ id: 0, method: 7000 }));
      for (const address of addresses) socket.send(question, ELEGOO_DISCOVERY_PORT, address, () => {});
      setTimeout(finish, waitMs);
    });
  });
}
