import { bambuCommand, bambuReady, bambuViews } from './bambu';
import { crealityDriver, CREALITY_MJPEG_PORT, CREALITY_WEBRTC_PORT } from './creality';
import { elegooDriver, ELEGOO_CAMERA_PORT } from './elegoo';
import { moonrakerDriver } from './moonraker';
import { OFFLINE, portOpen, type Driver } from './driver';
import { findSaved, savedPrinters } from './store';
import type { DriverStatus, PrinterCommand, PrinterView, SavedPrinter } from './types';

/**
 * Every printer Jarvis knows, in one list: Bambu printers from the Bambu
 * account, and printers added from the local network.
 *
 * A network printer's connection opens the first time the list is asked for
 * and closes after two minutes with nobody asking, so an idle app does not
 * hold one of the few connections a printer allows.
 */

const IDLE_MS = 120_000;

interface Live { driver: Driver; key: string; lastAsked: number; openedAt: number }

/** How long a list waits for a connection that has only just been opened to say something. */
const WARM_UP_MS = 3500;

const g = globalThis as typeof globalThis & {
  _jarvisPrinterDrivers?: Map<string, Live>;
  _jarvisPrinterSweeper?: ReturnType<typeof setInterval>;
};
const drivers = (g._jarvisPrinterDrivers ??= new Map());

/** A camera with no printer protocol behind it: only finds where the picture is. */
function cameraOnlyDriver(host: string): Driver {
  let status: DriverStatus = { online: true, state: 'idle', stateLabel: 'Camera only' };
  void (async () => {
    if (await portOpen(host, CREALITY_WEBRTC_PORT, 1200)) {
      status = { ...status, camera: 'webrtc', cameraUrl: `http://${host}:${CREALITY_WEBRTC_PORT}/call/webrtc_local` };
    } else if (await portOpen(host, CREALITY_MJPEG_PORT, 1200)) {
      status = { ...status, camera: 'mjpeg', cameraUrl: `http://${host}:${CREALITY_MJPEG_PORT}/?action=stream` };
    } else {
      status = { ...OFFLINE, cameraNote: 'Nothing is answering at that address.' };
    }
  })();
  return {
    status: () => status,
    command: async () => { throw new Error('Jarvis can only show this printer\'s camera.'); },
    stop: () => {},
  };
}

function open(saved: SavedPrinter): Driver {
  switch (saved.brand) {
    case 'creality': return saved.via === 'moonraker' ? moonrakerDriver(saved.host) : crealityDriver(saved.host);
    case 'elegoo': return elegooDriver(saved.host, saved.serial ?? '', saved.accessCode);
    case 'klipper': return moonrakerDriver(saved.host);
    default: return cameraOnlyDriver(saved.host);
  }
}

function driverFor(saved: SavedPrinter): Driver {
  // A changed address or access code means a new connection.
  const key = `${saved.brand}|${saved.via ?? ''}|${saved.host}|${saved.serial ?? ''}|${saved.accessCode ?? ''}`;
  const live = drivers.get(saved.id);
  if (live && live.key === key) {
    live.lastAsked = Date.now();
    return live.driver;
  }
  live?.driver.stop();
  const driver = open(saved);
  drivers.set(saved.id, { driver, key, lastAsked: Date.now(), openedAt: Date.now() });

  g._jarvisPrinterSweeper ??= setInterval(() => {
    for (const [id, entry] of drivers) {
      if (Date.now() - entry.lastAsked < IDLE_MS && findSaved(id)) continue;
      entry.driver.stop();
      drivers.delete(id);
    }
  }, 30_000);
  return driver;
}

/** Where a saved printer's picture comes from. */
export function lanCamera(saved: SavedPrinter): Pick<DriverStatus, 'camera' | 'cameraUrl' | 'cameraNote'> {
  const status = driverFor(saved).status();
  if (saved.cameraUrl) return { camera: 'mjpeg', cameraUrl: saved.cameraUrl };
  if (saved.brand === 'elegoo' && status.camera !== 'none') {
    return { camera: 'mjpeg', cameraUrl: `http://${saved.host}:${ELEGOO_CAMERA_PORT}/?action=stream` };
  }
  return { camera: status.camera ?? 'none', cameraUrl: status.cameraUrl, cameraNote: status.cameraNote };
}

function lanView(saved: SavedPrinter): PrinterView {
  const status = driverFor(saved).status();
  const camera = lanCamera(saved);
  return {
    id: `lan:${saved.id}`,
    brand: saved.brand,
    name: saved.name || status.name || 'Printer',
    model: saved.model || status.model,
    host: saved.host,
    state: status.state,
    stateLabel: status.stateLabel,
    job: status.job,
    progress: status.progress,
    remainingSecs: status.remainingSecs,
    nozzle: status.nozzle,
    nozzleTarget: status.nozzleTarget,
    bed: status.bed,
    bedTarget: status.bedTarget,
    chamber: status.chamber,
    camera: status.online || saved.cameraUrl ? camera.camera ?? 'none' : 'none',
    cameraNote: status.online || saved.cameraUrl ? camera.cameraNote : 'The printer is not answering. Check it is on and on the same network.',
    controllable: saved.brand !== 'camera',
  };
}

/**
 * A connection opened a moment ago has nothing to report yet, and a list
 * taken then would call a working printer offline. This waits, briefly, for
 * every just-opened connection to hear from its printer.
 */
async function warmUp(): Promise<void> {
  const saved = savedPrinters();
  for (const printer of saved) driverFor(printer);
  for (;;) {
    const cold = saved.some((printer) => {
      const live = drivers.get(printer.id);
      if (!live || Date.now() - live.openedAt > WARM_UP_MS) return false;
      const status = live.driver.status();
      return !status.online || status.camera === undefined;
    });
    if (!cold) return;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

export async function listPrinters(): Promise<PrinterView[]> {
  await Promise.all([bambuReady(), warmUp()]);
  return [...bambuViews(), ...savedPrinters().map(lanView)];
}

export async function commandPrinter(id: string, cmd: PrinterCommand): Promise<void> {
  if (id.startsWith('bambu:')) return bambuCommand(id.slice(6), cmd);
  const saved = findSaved(id.replace(/^lan:/, ''));
  if (!saved) throw new Error('That printer is no longer in the list.');
  await driverFor(saved).command(cmd);
}

/** Tells a printer that keeps its camera off until asked to turn it on. */
export async function wakeCamera(saved: SavedPrinter): Promise<void> {
  await driverFor(saved).wakeCamera?.();
}

export function forgetDriver(id: string) {
  const live = drivers.get(id);
  live?.driver.stop();
  drivers.delete(id);
}
