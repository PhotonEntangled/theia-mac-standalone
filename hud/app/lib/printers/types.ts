/**
 * One shape for every 3D printer Jarvis can see, whatever it speaks.
 *
 *   bambu     Bambu Lab, through the user's Bambu account (cloud), with the
 *             camera read straight from the printer on the local network
 *   creality  Creality K-series, Hi and SPARKX: the printer's own WebSocket
 *   elegoo    Elegoo Centauri Carbon 2: the printer's own MQTT broker
 *   klipper   anything running Klipper with Moonraker (Voron, Sovol, Qidi...)
 *   camera    a camera address with no printer protocol Jarvis knows
 */

export type PrinterBrand = 'bambu' | 'creality' | 'elegoo' | 'klipper' | 'camera';

export type PrinterState = 'printing' | 'paused' | 'finished' | 'failed' | 'idle' | 'busy' | 'offline';

/** How the picture reaches the screen. */
export type CameraKind = 'mjpeg' | 'webrtc' | 'h264' | 'none';

export interface PrinterView {
  /** `bambu:<serial>` or `lan:<id>`. */
  id: string;
  brand: PrinterBrand;
  name: string;
  model?: string;
  /** Address on the local network, when known. */
  host?: string;
  state: PrinterState;
  /** What the printer calls a state Jarvis only knows as "busy" (Homing, Levelling...). */
  stateLabel?: string;
  job?: string;
  /** 0 to 100. */
  progress?: number;
  remainingSecs?: number;
  nozzle?: number;
  nozzleTarget?: number;
  bed?: number;
  bedTarget?: number;
  chamber?: number;
  camera: CameraKind;
  /** Why there is no picture, in words for the person. */
  cameraNote?: string;
  /** Bambu only: the camera needs the printer's address typed in. */
  needsHost?: boolean;
  /** Pause, resume and stop can be sent. */
  controllable: boolean;
}

export type PrinterCommand = 'pause' | 'resume' | 'stop';

/** A printer on the local network, as saved. Never sent to the page as is: it can hold an access code. */
export interface SavedPrinter {
  id: string;
  brand: Exclude<PrinterBrand, 'bambu'>;
  host: string;
  name: string;
  model?: string;
  /** Elegoo: the serial its MQTT topics are named after. */
  serial?: string;
  /** Elegoo: the access code set on the printer's screen, if one is set. */
  accessCode?: string;
  /** Creality printers that do not serve Creality's own connection are read through Moonraker instead. */
  via?: 'moonraker';
  /** A camera address the person gave, used as is. */
  cameraUrl?: string;
  addedAt: number;
}

/** Something a scan found that could be added. */
export interface FoundPrinter {
  brand: Exclude<PrinterBrand, 'bambu'>;
  host: string;
  name: string;
  model?: string;
  serial?: string;
  via?: 'moonraker';
  /** Elegoo with an access code set: the person has to type it. */
  needsAccessCode?: boolean;
  /** Elegoo left in cloud mode: it has to be switched to LAN mode on its screen. */
  note?: string;
  alreadyAdded?: boolean;
}

/** What a driver keeps about one printer between polls. */
export interface DriverStatus {
  online: boolean;
  state: PrinterState;
  stateLabel?: string;
  name?: string;
  model?: string;
  job?: string;
  progress?: number;
  remainingSecs?: number;
  nozzle?: number;
  nozzleTarget?: number;
  bed?: number;
  bedTarget?: number;
  chamber?: number;
  camera?: CameraKind;
  cameraUrl?: string;
  cameraNote?: string;
}

export const num = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
};

/** The file name without its folders or its .gcode / .3mf ending. */
export function jobName(file: unknown): string | undefined {
  if (typeof file !== 'string' || !file.trim()) return undefined;
  const base = file.split(/[\\/]/).pop() ?? file;
  return base.replace(/\.(gcode|g|3mf|bgcode)(\.3mf)?$/i, '').trim() || undefined;
}

/** Only addresses on a home or office network are ever contacted. */
export function isPrivateHost(host: string): boolean {
  const m = host.trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number);
  if ([a, b, c, d].some((n) => n > 255)) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}
