import { isPrivateHost } from './types';

/**
 * Where each Bambu printer is on the local network.
 *
 * Every Bambu printer announces itself every few seconds with a small UDP
 * message (the same one Bambu Studio's device list is built from), carrying
 * its serial number and address. Listening for those gives the address of a
 * printer that is not reporting through the Bambu account at all, such as one
 * switched to LAN Only mode.
 */

const PORTS = [2021, 1990];
const GROUP = '239.255.255.250';

const g = globalThis as typeof globalThis & {
  _bambuLanHosts?: Map<string, string>;
  _bambuLanListening?: boolean;
};
const hosts = (g._bambuLanHosts ??= new Map());

function note(text: string, from: string) {
  const serial = /^USN:\s*(\S+)/im.exec(text)?.[1];
  if (!serial || !/bambu/i.test(text)) return;
  const location = /^Location:\s*(\S+)/im.exec(text)?.[1] ?? '';
  const address = /(\d+\.\d+\.\d+\.\d+)/.exec(location)?.[1] ?? from;
  if (isPrivateHost(address)) hosts.set(serial, address);
}

/** Starts listening, once. Safe to call on every request. */
export function listenForBambu(): void {
  if (g._bambuLanListening) return;
  g._bambuLanListening = true;
  void (async () => {
    const dgram = await import('dgram');
    for (const port of PORTS) {
      try {
        const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
        // Another program (Bambu Studio) may hold the port; the other one may still be free.
        socket.on('error', () => { try { socket.close(); } catch { /* closed */ } });
        socket.on('message', (buf, from) => note(buf.toString('latin1'), from.address));
        socket.bind(port, () => {
          try { socket.addMembership(GROUP); } catch { /* broadcasts still arrive */ }
          socket.unref();
        });
      } catch { /* this port is not available */ }
    }
  })();
}

export const bambuLanHost = (serial: string): string | undefined => hosts.get(serial);
