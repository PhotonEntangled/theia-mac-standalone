/**
 * Bambu Lab Cloud MQTT manager — module-level singleton so the connection
 * persists across hot-reloads in Next.js dev and across route invocations.
 * Token is persisted to disk so it survives server restarts.
 */

import fs from 'fs';
import path from 'path';

const BAMBU_API  = 'https://api.bambulab.com';
// The Bambu access token grants full control of the account's printers, so it
// must be stored per-user and never inside the distributable app bundle. In
// packaged builds Electron passes JARVIS_DATA_DIR (the OS per-user app-data
// dir); in dev we fall back to the git-ignored project root.
const DATA_DIR   = process.env.JARVIS_DATA_DIR || process.cwd();
const TOKEN_PATH = path.join(DATA_DIR, '.bambu-token.json');

export interface BambuToken {
  accessToken: string;
  refreshToken: string;
  tokenExpiration: number;
  /** The account's MQTT user name (u_<uid>), saved once it is known. */
  mqttUser?: string;
}

export interface PrinterInfo {
  deviceId: string;
  name: string;
  model?: string;
}

// ── Disk persistence ──────────────────────────────────────────────────────────

function loadTokenFromDisk(): BambuToken | null {
  try {
    if (fs.existsSync(TOKEN_PATH)) {
      const raw = fs.readFileSync(TOKEN_PATH, 'utf-8');
      return JSON.parse(raw) as BambuToken;
    }
  } catch {}
  return null;
}

function saveTokenToDisk(token: BambuToken | null) {
  try {
    if (token) {
      fs.writeFileSync(TOKEN_PATH, JSON.stringify(token, null, 2));
    } else if (fs.existsSync(TOKEN_PATH)) {
      fs.unlinkSync(TOKEN_PATH);
    }
  } catch (e) {
    console.error('[Bambu] Failed to save token to disk:', e);
  }
}

// ── Global module-level state ─────────────────────────────────────────────────

const g = globalThis as typeof globalThis & {
  _bambuToken?: BambuToken | null;
  _bambuPrinters?: PrinterInfo[];
  _bambuTelemetry?: Record<string, Record<string, unknown>>;
  _bambuMqttConnected?: boolean;
  _bambuMqttClient?: import('mqtt').MqttClient | null;
  _bambuConnecting?: boolean;
  _bambuInitialized?: boolean;
  _bambuLastErrLog?: number;
  /** Why Bambu turned the saved sign-in down, once it has. Cleared by a new sign-in. */
  _bambuAuthError?: string | null;
  _bambuRefreshing?: Promise<BambuToken | null> | null;
  /** Each printer's LAN access code, by serial. Used for the camera; never sent to the window. */
  _bambuAccess?: Record<string, string>;
};

interface BoundDevice { dev_id: string; name: string; dev_product_name?: string; dev_access_code?: string }

function boundPrinters(devices: BoundDevice[] | undefined): PrinterInfo[] {
  const access = (g._bambuAccess ??= {});
  return (devices ?? []).map((d) => {
    if (d.dev_access_code) access[d.dev_id] = d.dev_access_code;
    return { deviceId: d.dev_id, name: d.name, model: d.dev_product_name };
  });
}

/** The code the printer's own camera and LAN services ask for. */
export const getAccessCode = (deviceId: string): string | undefined => g._bambuAccess?.[deviceId];

// On first module load, restore token from disk and auto-connect
if (!g._bambuInitialized) {
  g._bambuInitialized   = true;
  g._bambuPrinters      = [];
  g._bambuTelemetry     = {};
  g._bambuMqttConnected = false;
  g._bambuMqttClient    = null;
  g._bambuConnecting    = false;
  g._bambuLastErrLog    = 0;

  const diskToken = loadTokenFromDisk();
  if (diskToken && diskToken.accessToken && diskToken.tokenExpiration > Date.now()) {
    g._bambuToken = diskToken;
    // Kick off MQTT reconnection in background
    import('./mqtt-manager').then(({ connectMqtt }) => {
      connectMqtt(diskToken).catch((e) => console.error('[Bambu] Auto-reconnect failed:', e));
    });
  } else {
    g._bambuToken = null;
  }
}

export const getToken      = (): BambuToken | null => g._bambuToken ?? null;
export const getPrinters   = (): PrinterInfo[]      => g._bambuPrinters ?? [];
export const getTelemetry  = (): Record<string, Record<string, unknown>> => g._bambuTelemetry ?? {};
export const isMqttConnected = (): boolean          => g._bambuMqttConnected ?? false;

export function setToken(t: BambuToken | null) {
  g._bambuToken = t;
  g._bambuAuthError = null;
  saveTokenToDisk(t);
  if (!t) stopClient();
}

/**
 * Whether the saved sign-in can be used. A token Bambu has already turned
 * down counts as invalid even if its expiry date is months away: signing in
 * on another device, or a password change, revokes it early.
 */
export function isTokenValid(): boolean {
  return !g._bambuAuthError && !!(g._bambuToken?.accessToken && (g._bambuToken.tokenExpiration ?? 0) > Date.now());
}

export const getAuthError = (): string | null => g._bambuAuthError ?? null;

function stopClient() {
  const old = g._bambuMqttClient;
  g._bambuMqttClient = null;
  g._bambuMqttConnected = false;
  try { old?.removeAllListeners(); old?.end(true); } catch { /* already closed */ }
}

/** Gives up on the saved sign-in and stops every retry, so the app asks for a new one. */
function rejectSignIn(reason: string) {
  if (g._bambuAuthError) return;
  g._bambuAuthError = reason;
  g._bambuConnecting = false;
  stopClient();
  console.error(`[Bambu] Sign-in no longer accepted: ${reason}. Sign in again on the 3D Printers page.`);
}

/**
 * Swaps the refresh token for a new access token. Returns null when Bambu
 * will not, which means the user has to sign in again.
 */
async function refreshSignIn(token: BambuToken): Promise<BambuToken | null> {
  if (!token.refreshToken) return null;
  if (g._bambuRefreshing) return g._bambuRefreshing;
  g._bambuRefreshing = (async () => {
    try {
      const res = await fetch(`${BAMBU_API}/v1/user-service/user/refreshtoken`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: token.refreshToken }),
      });
      if (!res.ok) return null;
      const data = await res.json() as { accessToken?: string; refreshToken?: string; expiresIn?: number; refreshExpiresIn?: number };
      if (!data.accessToken) return null;
      const fresh: BambuToken = {
        accessToken: data.accessToken,
        refreshToken: data.refreshToken || token.refreshToken,
        tokenExpiration: Date.now() + (data.expiresIn ?? 86400) * 1000,
        mqttUser: token.mqttUser,
      };
      g._bambuToken = fresh;
      saveTokenToDisk(fresh);
      console.log('[Bambu] Refreshed the sign-in.');
      return fresh;
    } catch {
      return null;
    } finally {
      g._bambuRefreshing = null;
    }
  })();
  return g._bambuRefreshing;
}

/** Bambu said no: refresh once and reconnect, or ask the user to sign in again. */
async function recoverSignIn(token: BambuToken, reason: string, refreshed: boolean) {
  stopClient();
  g._bambuConnecting = false;
  const fresh = refreshed ? null : await refreshSignIn(token);
  if (fresh) {
    connectMqtt(fresh, true).catch((e) => console.error('[Bambu] Reconnect after refresh failed:', e));
    return;
  }
  rejectSignIn(reason);
}

// ── Cloud MQTT ────────────────────────────────────────────────────────────────

const BROKER = 'mqtts://us.mqtt.bambulab.com:8883';

const maskUser = (u: string) => (u.length > 6 ? `${u.slice(0, 4)}…${u.slice(-2)}` : u);

/** Every form of the account id Bambu hands out, most likely first. */
async function accountIdCandidates(token: BambuToken): Promise<string[]> {
  const headers = { Authorization: `Bearer ${token.accessToken}`, Accept: 'application/json' };
  const read = async (url: string) => {
    try {
      const res = await fetch(url, { headers });
      return res.ok ? ((await res.json()) as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };
  const [profile, pref] = await Promise.all([
    read(`${BAMBU_API}/v1/user-service/my/profile`),
    read(`${BAMBU_API}/v1/design-user-service/my/preference`),
  ]);
  const ids = [profile?.uidStr, profile?.uid, pref?.uid]
    .map((v) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : ''))
    .filter(Boolean);
  return [...new Set(ids.map((id) => (id.startsWith('u_') ? id : `u_${id}`)))];
}

/**
 * One quick connection attempt per candidate, without retries, to find the
 * user name the broker accepts. Null when it accepts none of them.
 */
async function findWorkingUser(token: BambuToken, candidates: string[]): Promise<string | null> {
  const mqtt = await import('mqtt');
  for (const username of candidates) {
    const outcome = await new Promise<'ok' | 'denied' | 'error'>((resolve) => {
      const probe = mqtt.connect(BROKER, {
        clientId: `${username}_probe_${Math.random().toString(16).slice(2, 8)}`,
        username,
        password: token.accessToken,
        clean: true,
        reconnectPeriod: 0,
        connectTimeout: 10_000,
        protocol: 'mqtts',
      });
      const done = (result: 'ok' | 'denied' | 'error') => {
        clearTimeout(timer);
        try { probe.removeAllListeners(); probe.end(true); } catch { /* closed */ }
        resolve(result);
      };
      const timer = setTimeout(() => done('error'), 12_000);
      probe.on('connect', () => done('ok'));
      probe.on('error', (err: Error & { code?: number }) => {
        done(err.code === 4 || err.code === 5 || /not authorized|bad user ?name or password/i.test(err.message) ? 'denied' : 'error');
      });
    });
    console.log(`[Bambu] Printer connection as ${maskUser(username)}: ${outcome === 'ok' ? 'accepted' : outcome === 'denied' ? 'refused' : 'no answer'}`);
    if (outcome === 'ok') return username;
  }
  return null;
}

export async function connectMqtt(token: BambuToken, refreshed = false): Promise<void> {
  if (g._bambuAuthError) return;
  if (g._bambuMqttConnected && g._bambuMqttClient?.connected) return;
  if (g._bambuConnecting) return;
  g._bambuConnecting = true;

  let printers: PrinterInfo[];
  let username = token.mqttUser ?? '';
  try {
    // Fetch bound printers. This is also the cheapest check that the sign-in still works.
    const bindRes = await fetch(`${BAMBU_API}/v1/iot-service/api/user/bind`, {
      headers: { Authorization: `Bearer ${token.accessToken}`, Accept: 'application/json' },
    });
    if (bindRes.status === 401 || bindRes.status === 403) {
      await recoverSignIn(token, `Bambu Cloud refused the saved sign-in (HTTP ${bindRes.status})`, refreshed);
      return;
    }
    if (!bindRes.ok) throw new Error(`Bind failed: ${bindRes.status}`);
    const bindData = await bindRes.json() as { devices?: BoundDevice[] };
    printers = boundPrinters(bindData.devices);
    g._bambuPrinters = printers;
    if (!printers.length) {
      g._bambuConnecting = false;
      return;
    }

    // The MQTT user name is the account's id. Bambu reports it in more than one
    // place and they have not always agreed, so the candidates are tried in turn
    // and the one that connects is remembered.
    if (!username) {
      const candidates = await accountIdCandidates(token);
      if (!candidates.length) throw new Error('Could not read the Bambu account id.');
      const found = await findWorkingUser(token, candidates);
      if (!found) {
        await recoverSignIn(
          token,
          `Bambu Cloud refused the printer connection for every account id it reported (${candidates.map(maskUser).join(', ')})`,
          refreshed,
        );
        return;
      }
      username = found;
      token.mqttUser = username;
      if (g._bambuToken?.accessToken === token.accessToken) saveTokenToDisk(token);
    }
  } catch (err) {
    // A network problem: let the next status check try again.
    g._bambuConnecting = false;
    throw err;
  }

  // Never leave an old client retrying with old credentials alongside the new one.
  stopClient();
  const mqtt = await import('mqtt');
  const client = mqtt.connect(BROKER, {
    clientId: username,
    username,
    password: token.accessToken,
    clean: true,
    reconnectPeriod: 5000,
    protocol: 'mqtts',
  });

  client.on('connect', () => {
    g._bambuMqttConnected = true;
    g._bambuConnecting    = false;
    printers.forEach(({ deviceId }) => {
      client.subscribe(`device/${deviceId}/report`, () => {
        const seq = Date.now().toString();
        client.publish(`device/${deviceId}/request`, JSON.stringify({
          pushing: { sequence_id: seq, command: 'pushall', version: 1, push_target: 1 },
        }));
      });
    });
  });

  client.on('message', (topic: string, buf: Buffer) => {
    try {
      const msg = JSON.parse(buf.toString()) as Record<string, unknown>;
      const id = topic.split('/')[1];
      const update = (msg.print ?? msg) as Record<string, unknown>;
      g._bambuTelemetry![id] = Object.assign({}, g._bambuTelemetry![id] ?? {}, update);
    } catch {}
  });

  client.on('error', (err: Error) => {
    // "Connection refused: Not authorized" (CONNACK 5) or "Bad username or password" (4):
    // retrying every 5 seconds with the same token can never work.
    const code = (err as Error & { code?: number }).code;
    if (code === 4 || code === 5 || /not authorized|bad user ?name or password/i.test(err.message)) {
      // The saved name may be the wrong one; the next attempt looks it up again.
      if (token.mqttUser) {
        token.mqttUser = undefined;
        if (g._bambuToken?.accessToken === token.accessToken) saveTokenToDisk(token);
      }
      void recoverSignIn(token, `Bambu Cloud refused the printer connection (${err.message})`, refreshed);
      return;
    }
    const now = Date.now();
    if ((now - (g._bambuLastErrLog ?? 0)) > 30_000) {
      console.error('[Bambu MQTT]', err.message);
      g._bambuLastErrLog = now;
    }
  });
  client.on('close', () => {
    g._bambuMqttConnected = false;
    g._bambuConnecting    = false;
  });

  g._bambuMqttClient = client;
}

export function sendCommand(deviceId: string, command: 'pause' | 'resume' | 'stop'): boolean {
  const client = g._bambuMqttClient;
  if (!client?.connected) return false;
  const seq = Date.now().toString();
  client.publish(`device/${deviceId}/request`, JSON.stringify({
    print: { sequence_id: seq, command, param: '' },
  }), { qos: 1 });
  return true;
}

export async function fetchPrintersRest(token: BambuToken): Promise<PrinterInfo[]> {
  const res = await fetch(`${BAMBU_API}/v1/iot-service/api/user/bind`, {
    headers: { Authorization: `Bearer ${token.accessToken}`, Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`${res.status}`);
  const data = await res.json() as { devices?: BoundDevice[] };
  return boundPrinters(data.devices);
}
