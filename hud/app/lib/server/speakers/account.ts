import fs from 'fs';
import path from 'path';

/**
 * The server's own sign-in, so standalone speakers can talk to Jarvis while the
 * desktop app is closed.
 *
 * It is a separate session from the app's, created by a second browser sign-in
 * that the app brokers. Supabase rotates refresh tokens on every use, so sharing
 * the app's token would have each side revoke the other's.
 */

interface StoredAccount {
  refreshToken: string;
  user: { id: string; email: string };
  webOrigin: string;
  supabaseUrl: string;
  supabaseKey: string;
}

interface LiveSession {
  accessToken: string;
  expiresAt: number;
}

const REFRESH_MARGIN_MS = 60_000;

const accountFile = () =>
  path.join(process.env.JARVIS_DATA_DIR || process.cwd(), 'jarvis-server-account.json');

let stored: StoredAccount | null | undefined;
let live: LiveSession | null = null;
let refreshing: Promise<string | null> | null = null;
let lastError: string | null = null;

function read(): StoredAccount | null {
  if (stored !== undefined) return stored;
  try {
    const data = JSON.parse(fs.readFileSync(accountFile(), 'utf8')) as StoredAccount;
    stored = data?.refreshToken && data.user?.id ? data : null;
  } catch {
    stored = null;
  }
  return stored;
}

function write(next: StoredAccount | null) {
  stored = next;
  try {
    if (next) fs.writeFileSync(accountFile(), JSON.stringify(next, null, 2), { mode: 0o600 });
    else fs.rmSync(accountFile(), { force: true });
  } catch (err) {
    console.error('[Speakers] Could not save the server account:', err);
  }
}

export interface ServerAccountStatus {
  linked: boolean;
  email: string | null;
  error: string | null;
}

export function accountStatus(): ServerAccountStatus {
  const account = read();
  return { linked: Boolean(account), email: account?.user.email ?? null, error: account ? lastError : null };
}

export function accountWebOrigin(): string | null {
  return read()?.webOrigin ?? null;
}

/** Stores a session handed over by the desktop app after the user signed in. */
export function linkAccount(input: {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  user: { id: string; email: string };
  webOrigin: string;
  supabaseUrl: string;
  supabaseKey: string;
}) {
  write({
    refreshToken: input.refreshToken,
    user: input.user,
    webOrigin: input.webOrigin.replace(/\/+$/, ''),
    supabaseUrl: input.supabaseUrl.replace(/\/+$/, ''),
    supabaseKey: input.supabaseKey,
  });
  live = { accessToken: input.accessToken, expiresAt: input.expiresAt };
  lastError = null;
}

export function unlinkAccount() {
  write(null);
  live = null;
  lastError = null;
}

async function refresh(account: StoredAccount): Promise<string | null> {
  try {
    const res = await fetch(`${account.supabaseUrl}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: account.supabaseKey },
      body: JSON.stringify({ refresh_token: account.refreshToken }),
    });
    if (!res.ok) {
      if (res.status === 400 || res.status === 401) {
        lastError = 'The server was signed out. Connect it to your account again.';
        write(null);
        live = null;
      } else {
        lastError = `Your account could not be reached (${res.status}).`;
      }
      return null;
    }
    const data = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_at?: number;
      expires_in?: number;
    };
    if (!data.access_token?.trim() || !data.refresh_token?.trim()) {
      lastError = 'The account server sent back something unexpected.';
      return null;
    }
    const expiresAt =
      typeof data.expires_at === 'number'
        ? data.expires_at * 1000
        : Date.now() + (data.expires_in ?? 3600) * 1000;
    write({ ...account, refreshToken: data.refresh_token });
    live = { accessToken: data.access_token, expiresAt };
    lastError = null;
    return data.access_token;
  } catch {
    lastError = 'Could not reach your account. Check the internet connection.';
    return null;
  }
}

export async function accessToken(): Promise<string | null> {
  const account = read();
  if (!account) return null;
  if (live && live.expiresAt - Date.now() > REFRESH_MARGIN_MS) return live.accessToken;
  if (!refreshing) refreshing = refresh(account).finally(() => { refreshing = null; });
  return refreshing;
}

export interface CloudResult {
  ok: boolean;
  status: number;
  data: unknown;
  error?: string;
}

/** Calls the account server as the linked account. */
export async function cloudFetch(urlPath: string, body?: unknown): Promise<CloudResult> {
  const origin = accountWebOrigin();
  const token = await accessToken();
  if (!origin || !token) {
    return { ok: false, status: 401, data: null, error: 'The server is not connected to your account.' };
  }
  try {
    const res = await fetch(`${origin}${urlPath}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'manual',
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const error = (data as { error?: string } | null)?.error ?? `That request failed (${res.status}).`;
      return { ok: false, status: res.status, data, error };
    }
    return { ok: true, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: null, error: 'Could not reach the account server.' };
  }
}
