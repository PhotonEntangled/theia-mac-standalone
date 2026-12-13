import fs from 'fs';
import path from 'path';
import { crealityFromHostname } from './moonraker';
import type { SavedPrinter } from './types';

/**
 * The printers added from the local network. Kept beside the Bambu sign-in in
 * the per-user data folder, never in the app bundle: an entry can hold a
 * printer's access code.
 */

const DATA_DIR = process.env.JARVIS_DATA_DIR || process.cwd();
const FILE = path.join(DATA_DIR, '.printers.json');

interface Saved {
  printers: SavedPrinter[];
  /** Addresses typed in for Bambu printers whose address their status does not give. */
  bambuHosts: Record<string, string>;
  /** The last address each Bambu printer was seen at, so its camera can open before its status arrives. */
  bambuSeen: Record<string, string>;
}

const g = globalThis as typeof globalThis & { _jarvisPrinters?: Saved };

function load(): Saved {
  if (g._jarvisPrinters) {
    // A copy kept in memory by an older version of this file may lack newer fields.
    g._jarvisPrinters.bambuHosts ??= {};
    g._jarvisPrinters.bambuSeen ??= {};
    return g._jarvisPrinters;
  }
  let saved: Saved = { printers: [], bambuHosts: {}, bambuSeen: {} };
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8')) as Partial<Saved>;
    saved = {
      printers: Array.isArray(raw.printers) ? raw.printers.filter((p) => p && p.id && p.host && p.brand) : [],
      bambuHosts: raw.bambuHosts && typeof raw.bambuHosts === 'object' ? raw.bambuHosts : {},
      bambuSeen: raw.bambuSeen && typeof raw.bambuSeen === 'object' ? raw.bambuSeen : {},
    };
  } catch { /* nothing saved yet */ }
  // A Creality printer added before Jarvis could tell it from any other Klipper printer.
  for (const printer of saved.printers) {
    const creality = printer.brand === 'klipper' ? crealityFromHostname(printer.name) : null;
    if (creality) Object.assign(printer, { brand: 'creality', via: 'moonraker', name: creality.model, model: creality.model });
  }
  g._jarvisPrinters = saved;
  return saved;
}

function persist() {
  try {
    fs.writeFileSync(FILE, JSON.stringify(load(), null, 2), { mode: 0o600 });
  } catch (err) {
    console.error('[Printers] Could not save the printer list:', err);
  }
}

export const savedPrinters = (): SavedPrinter[] => load().printers;

export const findSaved = (id: string): SavedPrinter | undefined => load().printers.find((p) => p.id === id);

export function addSaved(printer: Omit<SavedPrinter, 'id' | 'addedAt'>): SavedPrinter {
  const saved = load();
  const same = saved.printers.find((p) => p.host === printer.host && p.brand === printer.brand);
  if (same) {
    Object.assign(same, printer);
    persist();
    return same;
  }
  const entry: SavedPrinter = { ...printer, id: `${printer.brand}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, addedAt: Date.now() };
  saved.printers.push(entry);
  persist();
  return entry;
}

export function removeSaved(id: string): boolean {
  const saved = load();
  const before = saved.printers.length;
  saved.printers = saved.printers.filter((p) => p.id !== id);
  if (saved.printers.length === before) return false;
  persist();
  return true;
}

export const bambuHost = (serial: string): string | undefined => load().bambuHosts[serial];

export const bambuSeenHost = (serial: string): string | undefined => load().bambuSeen[serial];

export function rememberBambuHost(serial: string, host: string) {
  const saved = load();
  if (saved.bambuSeen[serial] === host) return;
  saved.bambuSeen[serial] = host;
  persist();
}

export function setBambuHost(serial: string, host: string | null) {
  const saved = load();
  if (host) saved.bambuHosts[serial] = host;
  else delete saved.bambuHosts[serial];
  persist();
}
