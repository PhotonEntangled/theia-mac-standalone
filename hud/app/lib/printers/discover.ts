import os from 'os';
import { portOpen } from './driver';
import { askElegoo } from './elegoo';
import { CREALITY_MJPEG_PORT, CREALITY_WEBRTC_PORT, CREALITY_WS_PORT, probeCreality } from './creality';
import { MOONRAKER_PORT, probeMoonraker } from './moonraker';
import { savedPrinters } from './store';
import { isPrivateHost, type FoundPrinter } from './types';

/**
 * Finds printers on the local network.
 *
 *   Elegoo    answers a UDP question sent to everyone (port 52700)
 *   Creality  every address on the network is tried on port 9999, and whatever
 *             answers is asked who it is
 *   Klipper   the same on Moonraker's port 7125
 *
 * Only this computer's own private networks are searched, 254 addresses each.
 */

const SWEEP_PARALLEL = 96;
const SWEEP_TIMEOUT_MS = 350;
const MAX_NETWORKS = 3;

/** The first three numbers of each private network this computer is on. */
function localNetworks(): string[] {
  const prefixes = new Set<string>();
  for (const list of Object.values(os.networkInterfaces())) {
    for (const address of list ?? []) {
      if (address.family !== 'IPv4' || address.internal || !isPrivateHost(address.address)) continue;
      if (address.address.startsWith('169.254.')) continue;
      prefixes.add(address.address.split('.').slice(0, 3).join('.'));
    }
  }
  return [...prefixes].slice(0, MAX_NETWORKS);
}

async function sweep(hosts: string[], port: number): Promise<string[]> {
  const open: string[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: SWEEP_PARALLEL }, async () => {
      while (next < hosts.length) {
        const host = hosts[next++];
        if (await portOpen(host, port, SWEEP_TIMEOUT_MS)) open.push(host);
      }
    }),
  );
  return open;
}

function mark(found: FoundPrinter[]): FoundPrinter[] {
  const saved = savedPrinters();
  const seen = new Set<string>();
  return found
    .filter((f) => (seen.has(`${f.brand}|${f.host}`) ? false : (seen.add(`${f.brand}|${f.host}`), true)))
    .map((f) => ({ ...f, alreadyAdded: saved.some((s) => s.host === f.host && s.brand === f.brand) }))
    .sort((a, b) => a.host.localeCompare(b.host, undefined, { numeric: true }));
}

const elegooFound = (a: Awaited<ReturnType<typeof askElegoo>>[number]): FoundPrinter => ({
  brand: 'elegoo',
  host: a.host,
  name: a.name,
  model: a.model,
  serial: a.serial,
  needsAccessCode: a.needsAccessCode,
  note: a.lanMode ? undefined : 'Switch this printer to LAN mode on its screen (Settings > Network) so Jarvis can read it.',
});

/** A Moonraker printer, named as the Creality it is when its name gives that away. */
function klipperFound(host: string, who: NonNullable<Awaited<ReturnType<typeof probeMoonraker>>>): FoundPrinter {
  if (who.creality) return { brand: 'creality', via: 'moonraker', host, name: who.creality.model, model: who.creality.model };
  return { brand: 'klipper', host, name: who.name || 'Klipper printer' };
}

export async function scanNetwork(): Promise<{ found: FoundPrinter[]; networks: string[] }> {
  const networks = localNetworks();
  const hosts = networks.flatMap((prefix) => Array.from({ length: 254 }, (_, i) => `${prefix}.${i + 1}`));

  const [elegoo, crealityHosts, klipperHosts] = await Promise.all([
    askElegoo(['255.255.255.255', ...networks.map((prefix) => `${prefix}.255`)]),
    sweep(hosts, CREALITY_WS_PORT),
    sweep(hosts, MOONRAKER_PORT),
  ]);

  const found: FoundPrinter[] = elegoo.map(elegooFound);
  const [creality, klipper] = await Promise.all([
    Promise.all(crealityHosts.map(async (host) => ({ host, who: await probeCreality(host) }))),
    Promise.all(klipperHosts.map(async (host) => ({ host, who: await probeMoonraker(host) }))),
  ]);
  for (const { host, who } of creality) {
    if (who) found.push({ brand: 'creality', host, name: who.name || who.model || 'Creality printer', model: who.model });
  }
  for (const { host, who } of klipper) {
    // A Creality printer can run Moonraker too; its own connection is the fuller one.
    if (who && !found.some((f) => f.host === host)) found.push(klipperFound(host, who));
  }
  return { found: mark(found), networks: networks.map((prefix) => `${prefix}.0/24`) };
}

/** Works out what is at one address the person typed. */
export async function identify(host: string): Promise<FoundPrinter | null> {
  const [elegoo, creality, klipper] = await Promise.all([
    askElegoo([host], 2000),
    portOpen(host, CREALITY_WS_PORT, 1200).then((open) => (open ? probeCreality(host) : null)),
    probeMoonraker(host),
  ]);
  if (elegoo[0]) return mark([elegooFound(elegoo[0])])[0];
  if (creality) return mark([{ brand: 'creality', host, name: creality.name || creality.model || 'Creality printer', model: creality.model }])[0];
  if (klipper) return mark([klipperFound(host, klipper)])[0];
  // No printer protocol Jarvis knows, but a camera may still be there.
  const [webrtc, mjpeg] = await Promise.all([portOpen(host, CREALITY_WEBRTC_PORT, 1200), portOpen(host, CREALITY_MJPEG_PORT, 1200)]);
  if (webrtc || mjpeg) return mark([{ brand: 'camera', host, name: `Printer at ${host}`, note: 'Jarvis found a camera here but could not read the printer\'s status.' }])[0];
  return null;
}
