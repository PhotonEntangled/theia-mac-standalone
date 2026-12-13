import type { DriverStatus, PrinterCommand } from './types';

/** A live connection to one printer on the local network. */
export interface Driver {
  status(): DriverStatus;
  command(cmd: PrinterCommand): Promise<void>;
  /** Called before a camera view opens, for printers that keep the camera off until asked. */
  wakeCamera?(): Promise<void>;
  stop(): void;
}

export const OFFLINE: DriverStatus = { online: false, state: 'offline' };

type WebSocketCtor = new (url: string) => WebSocket;

/** The runtime's own WebSocket, or the one that ships with the MQTT client on older runtimes. */
export async function webSocketCtor(): Promise<WebSocketCtor> {
  if (typeof globalThis.WebSocket === 'function') return globalThis.WebSocket as unknown as WebSocketCtor;
  const name = 'ws';
  const mod = (await import(/* webpackIgnore: true */ name)) as { default?: unknown; WebSocket?: unknown };
  return (mod.WebSocket ?? mod.default) as WebSocketCtor;
}

/** True when something accepts a TCP connection there within the time given. */
export async function portOpen(host: string, port: number, timeoutMs = 400): Promise<boolean> {
  const net = await import('net');
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let done = false;
    const finish = (open: boolean) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.connect(port, host);
  });
}
