import { OFFLINE, portOpen, type Driver } from './driver';
import { jobName, num, type DriverStatus, type PrinterCommand } from './types';

/**
 * Printers running Klipper with Moonraker (Voron, Sovol, Qidi, Elegoo Neptune 4,
 * rooted Creality machines...). Moonraker answers plain HTTP on port 7125;
 * this driver asks it every few seconds. Printers that ask for an API key on
 * the local network are not supported.
 */

export const MOONRAKER_PORT = 7125;
const POLL_MS = 4000;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});

async function getJson(url: string, timeoutMs = 3500): Promise<Json> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return obj(await res.json());
}

/**
 * Creality names its printers after the board inside: "F022-0116" is a
 * SPARKX i7. Newer Creality printers (the SPARKX line) answer only through
 * Moonraker, so this name is how Jarvis knows one is a Creality at all.
 */
const CREALITY_BOARDS: Record<string, string> = {
  F001: 'Ender-3 V3', F002: 'Ender-3 V3 Plus', F005: 'Ender-3 V3 KE', F008: 'K2 Plus',
  F012: 'K2 Pro', F018: 'Creality Hi', F021: 'K2', F022: 'SPARKX i7',
};

export function crealityFromHostname(hostname: string | undefined): { model: string } | null {
  const code = /^(F0\d\d)\b/i.exec(hostname ?? '')?.[1]?.toUpperCase();
  if (!code) return null;
  return { model: CREALITY_BOARDS[code] ?? `Creality ${code}` };
}

/** Creality's own camera service: WebRTC on port 8000, or pictures on 8080 on older firmware. */
async function crealityCamera(host: string): Promise<Pick<DriverStatus, 'camera' | 'cameraUrl'> | null> {
  if (await portOpen(host, 8000, 1000)) return { camera: 'webrtc', cameraUrl: `http://${host}:8000/call/webrtc_local` };
  if (await portOpen(host, 8080, 1000)) return { camera: 'mjpeg', cameraUrl: `http://${host}:8080/?action=stream` };
  return null;
}

export async function probeMoonraker(host: string): Promise<{ name?: string; creality?: { model: string } } | null> {
  try {
    const info = obj((await getJson(`http://${host}:${MOONRAKER_PORT}/printer/info`, 2500)).result);
    if (!('state' in info) && !('hostname' in info)) return null;
    const name = typeof info.hostname === 'string' ? info.hostname : undefined;
    return { name, creality: crealityFromHostname(name) ?? undefined };
  } catch {
    return null;
  }
}

export function moonrakerDriver(host: string): Driver {
  const base = `http://${host}:${MOONRAKER_PORT}`;
  let status: DriverStatus = OFFLINE;
  let camera: Pick<DriverStatus, 'camera' | 'cameraUrl' | 'cameraNote'> | null = null;
  let failures = 0;

  const findCamera = async () => {
    try {
      const cams = obj((await getJson(`${base}/server/webcams/list`)).result).webcams;
      const first = Array.isArray(cams) ? obj(cams.find((c) => obj(c).enabled !== false) ?? cams[0]) : {};
      const url = typeof first.stream_url === 'string' ? first.stream_url : '';
      if (url) {
        camera = { camera: 'mjpeg', cameraUrl: /^https?:\/\//.test(url) ? url : `http://${host}${url.startsWith('/') ? '' : '/'}${url}` };
        return;
      }
    } catch { /* no list: look for a camera the other way */ }
    // Creality printers run their camera beside Moonraker without listing it there.
    camera = (await crealityCamera(host)) ?? { camera: 'none', cameraNote: 'No camera is set up on this printer.' };
  };

  const tick = async () => {
    try {
      const reply = await getJson(`${base}/printer/objects/query?print_stats&display_status&virtual_sdcard&extruder&heater_bed`);
      const s = obj(obj(reply.result).status);
      const stats = obj(s.print_stats);
      const klipper = typeof stats.state === 'string' ? stats.state : 'standby';
      const fraction = num(obj(s.display_status).progress) ?? num(obj(s.virtual_sdcard).progress);
      const elapsed = num(stats.print_duration);
      const state: DriverStatus['state'] =
        klipper === 'printing' ? 'printing' : klipper === 'paused' ? 'paused' : klipper === 'complete' ? 'finished' : klipper === 'error' ? 'failed' : 'idle';
      const active = state === 'printing' || state === 'paused';
      failures = 0;
      if (!camera) void findCamera();
      status = {
        online: true,
        state,
        job: active || state === 'finished' ? jobName(stats.filename) : undefined,
        progress: (active || state === 'finished') && fraction !== undefined ? Math.round(fraction * 100) : undefined,
        // Klipper gives no time left; the time taken so far and the share done give a fair estimate.
        remainingSecs: active && fraction && fraction > 0.02 && elapsed ? Math.max(0, Math.round(elapsed / fraction - elapsed)) : undefined,
        nozzle: num(obj(s.extruder).temperature),
        nozzleTarget: num(obj(s.extruder).target),
        bed: num(obj(s.heater_bed).temperature),
        bedTarget: num(obj(s.heater_bed).target),
      };
    } catch {
      if (++failures >= 3) status = OFFLINE;
    }
  };

  void tick();
  const timer = setInterval(tick, POLL_MS);

  return {
    status: () => ({ ...status, ...(camera ?? {}) }),
    async command(cmd: PrinterCommand) {
      const path = cmd === 'stop' ? 'cancel' : cmd;
      const res = await fetch(`${base}/printer/print/${path}`, { method: 'POST', signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`The printer answered HTTP ${res.status}.`);
    },
    stop: () => clearInterval(timer),
  };
}
