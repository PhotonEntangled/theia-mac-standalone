import { getAccessCode, getPrinters, getTelemetry, isTokenValid, isMqttConnected, getToken, connectMqtt, sendCommand } from '../bambu/mqtt-manager';
import { bambuHost, bambuSeenHost, rememberBambuHost } from './store';
import { bambuLanHost, listenForBambu } from './bambuLan';
import { isPrivateHost, jobName, num, type CameraKind, type PrinterCommand, type PrinterView } from './types';

/**
 * Bambu Lab printers in the shape the rest of the printer suite uses. Status
 * and control come through the Bambu account (see bambu/mqtt-manager); the
 * camera is read from the printer itself (see bambuCamera).
 */

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});

const STATES: Record<string, PrinterView['state']> = {
  RUNNING: 'printing', PAUSE: 'paused', FINISH: 'finished', FAILED: 'failed', IDLE: 'idle', PREPARE: 'busy', SLICING: 'busy',
};

/** The printer's address: typed in, or read out of what the printer reports about itself. */
function hostOf(serial: string, telemetry: Json): string | undefined {
  const typed = bambuHost(serial);
  if (typed) return typed;
  const live = liveHost(serial, telemetry);
  if (live) {
    rememberBambuHost(serial, live);
    return live;
  }
  // Nothing fresh yet (the app has just started): where it was last time.
  return bambuSeenHost(serial);
}

/** The address the printer is giving out right now, by announcement or in its status. */
function liveHost(serial: string, telemetry: Json): string | undefined {
  // What the printer announces on the network is the freshest, and works when its status does not arrive.
  const announced = bambuLanHost(serial);
  if (announced) return announced;
  const rtsp = obj(telemetry.ipcam).rtsp_url;
  const fromUrl = typeof rtsp === 'string' ? /^rtsps?:\/\/(?:[^@/]*@)?(\d+\.\d+\.\d+\.\d+)/.exec(rtsp)?.[1] : undefined;
  if (fromUrl && isPrivateHost(fromUrl)) return fromUrl;
  // Also reported as one number, lowest byte first.
  const info = obj(telemetry.net).info;
  const packed = Array.isArray(info) ? num(obj(info[0]).ip) : undefined;
  if (packed) {
    const address = [packed & 0xff, (packed >>> 8) & 0xff, (packed >>> 16) & 0xff, (packed >>> 24) & 0xff].join('.');
    if (isPrivateHost(address)) return address;
  }
  return undefined;
}

export interface BambuCameraPlan {
  kind: CameraKind;
  host?: string;
  accessCode?: string;
  /** The path after the address for RTSP printers. */
  path?: string;
  note?: string;
  needsHost?: boolean;
}

export function bambuCameraPlan(serial: string, model: string | undefined): BambuCameraPlan {
  const telemetry = obj(getTelemetry()[serial]);
  const rtsp = obj(telemetry.ipcam).rtsp_url;
  const accessCode = getAccessCode(serial);
  if (!accessCode) {
    return { kind: 'none', note: 'Bambu has not shared this printer\'s access code yet. Disconnect and sign in again on this page.' };
  }
  // The printer's status carries a video address only on some firmware, and
  // says "disable" on printers whose camera is in fact reachable. So the
  // status is used for the address when it has one and never as a reason not
  // to try: the connection itself says whether the camera is on.
  const host = hostOf(serial, telemetry);
  // P1 and A1 printers report no video address and send pictures instead.
  const pictures = /\b(P1P|P1S|A1)\b/i.test(model ?? '');
  const kind: CameraKind = pictures ? 'mjpeg' : 'h264';
  if (!host) {
    return { kind: 'none', needsHost: true, note: 'This printer is not reporting to your Bambu account (it may be off, or in LAN Only mode), so Jarvis does not have its address. Enter the IP address shown on the printer\'s screen.' };
  }
  const path = typeof rtsp === 'string' && rtsp !== 'disable' ? /^rtsps?:\/\/[^/]+(\/.*)$/.exec(rtsp)?.[1] : undefined;
  return { kind, host, accessCode, path: path || '/streaming/live/1' };
}

/**
 * Waits, briefly, for the Bambu account's printer list. Just after the app
 * starts the list is still being fetched, and without this the first ask
 * ("open all the printer cameras") saw no Bambu printers at all.
 */
export async function bambuReady(maxMs = 6000): Promise<void> {
  if (!isTokenValid() || getPrinters().length) return;
  const token = getToken();
  if (!token) return;
  // An account with no printers stays empty; do not make every request wait for it.
  if (Date.now() - emptySince < 60_000) return;
  if (!isMqttConnected()) connectMqtt(token).catch(() => {});
  const until = Date.now() + maxMs;
  while (!getPrinters().length && Date.now() < until && isTokenValid()) {
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  if (!getPrinters().length) emptySince = Date.now();
}
let emptySince = 0;

/**
 * The camera plan, giving a printer whose address is not known yet a few
 * seconds to report it (its status and its network announcement both arrive
 * within moments of the app starting).
 */
export async function bambuCameraPlanSettled(serial: string, model: string | undefined, maxMs = 6000): Promise<BambuCameraPlan> {
  const until = Date.now() + maxMs;
  let plan = bambuCameraPlan(serial, model);
  while (plan.needsHost && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    plan = bambuCameraPlan(serial, model);
  }
  return plan;
}

export function bambuViews(): PrinterView[] {
  if (!isTokenValid()) return [];
  listenForBambu();
  if (!isMqttConnected()) {
    const token = getToken();
    if (token) connectMqtt(token).catch(() => {});
  }
  const telemetry = getTelemetry();
  return getPrinters().map((p) => {
    const t = obj(telemetry[p.deviceId]);
    const raw = typeof t.gcode_state === 'string' ? t.gcode_state.toUpperCase() : '';
    const state = STATES[raw] ?? (raw ? 'idle' : 'offline');
    const active = state === 'printing' || state === 'paused';
    const plan = bambuCameraPlan(p.deviceId, p.model);
    const job = typeof t.subtask_name === 'string' && t.subtask_name !== '-' ? jobName(t.subtask_name) : undefined;
    const minutes = num(t.mc_remaining_time);
    return {
      id: `bambu:${p.deviceId}`,
      brand: 'bambu',
      name: p.name,
      model: p.model,
      host: plan.host,
      state,
      stateLabel: state === 'busy' ? 'Preparing' : undefined,
      job: active || state === 'finished' ? job : undefined,
      progress: active || state === 'finished' ? num(t.mc_percent) : undefined,
      remainingSecs: active && minutes !== undefined ? minutes * 60 : undefined,
      nozzle: num(t.nozzle_temper),
      nozzleTarget: num(t.nozzle_target_temper),
      bed: num(t.bed_temper),
      bedTarget: num(t.bed_target_temper),
      chamber: num(t.chamber_temper),
      camera: plan.kind,
      cameraNote: plan.note,
      needsHost: plan.needsHost,
      controllable: true,
    };
  });
}

export function bambuCommand(serial: string, cmd: PrinterCommand) {
  if (!isTokenValid()) throw new Error('Bambu needs you to sign in again on the 3D Printers page.');
  if (!sendCommand(serial, cmd)) throw new Error('The connection to Bambu is down. Try again in a moment.');
}
