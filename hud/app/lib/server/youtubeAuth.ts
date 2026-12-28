import fs from 'fs';
import path from 'path';
import { GOOGLE_CREDENTIALS_DIR, GOOGLE_CREDENTIALS_PATH } from '@/app/lib/mcp/dynamic-config';

export const YOUTUBE_TOKENS_PATH = path.join(GOOGLE_CREDENTIALS_DIR, 'youtube-tokens.json');
export const YOUTUBE_REDIRECT_URI = 'http://127.0.0.1:3000/api/youtube/oauth/callback';
export const YOUTUBE_READONLY_SCOPE = 'https://www.googleapis.com/auth/youtube.readonly';
export const ALETHEIA_YOUTUBE_VAULT_DIR = path.join(
  process.env.ALETHEIA_VAULT_DIR?.trim() || 'C:\\Projects\\Aletheia Nexus\\THEIA-Vault',
  'Sources',
  'youtube',
);

interface GoogleOAuthClientConfig {
  client_id: string;
  client_secret: string;
  auth_uri?: string;
  token_uri?: string;
  redirect_uris?: string[];
}

export interface StoredYouTubeTokens {
  access_token: string;
  refresh_token?: string;
  expiry_date?: number;
  scope?: string;
  token_type?: string;
}

export function readGoogleOAuthClient(): GoogleOAuthClientConfig | null {
  try {
    if (!fs.existsSync(GOOGLE_CREDENTIALS_PATH)) return null;
    const raw = JSON.parse(fs.readFileSync(GOOGLE_CREDENTIALS_PATH, 'utf-8')) as {
      web?: GoogleOAuthClientConfig;
      installed?: GoogleOAuthClientConfig;
    };
    const cfg = raw.web ?? raw.installed;
    if (!cfg?.client_id || !cfg?.client_secret) return null;
    return cfg;
  } catch {
    return null;
  }
}

export function readStoredYouTubeTokens(): StoredYouTubeTokens | null {
  try {
    if (!fs.existsSync(YOUTUBE_TOKENS_PATH)) return null;
    const parsed = JSON.parse(fs.readFileSync(YOUTUBE_TOKENS_PATH, 'utf-8')) as StoredYouTubeTokens;
    return parsed?.access_token ? parsed : null;
  } catch {
    return null;
  }
}

export function saveStoredYouTubeTokens(tokens: StoredYouTubeTokens): void {
  fs.mkdirSync(GOOGLE_CREDENTIALS_DIR, { recursive: true });
  const tmp = `${YOUTUBE_TOKENS_PATH}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(tokens, null, 2), 'utf-8');
  fs.renameSync(tmp, YOUTUBE_TOKENS_PATH);
  try {
    fs.chmodSync(YOUTUBE_TOKENS_PATH, 0o600);
  } catch {
    /* best effort */
  }
}

export function clearStoredYouTubeTokens(): void {
  try {
    if (fs.existsSync(YOUTUBE_TOKENS_PATH)) fs.unlinkSync(YOUTUBE_TOKENS_PATH);
  } catch {
    /* ignore */
  }
}

export function getYouTubeApiKey(): string {
  return process.env.YOUTUBE_API_KEY?.trim() || '';
}

export function getYouTubeAuthStatus() {
  const client = readGoogleOAuthClient();
  const tokens = readStoredYouTubeTokens();
  const apiKey = getYouTubeApiKey();
  return {
    credentialsPresent: Boolean(client),
    connected: Boolean(tokens?.access_token),
    hasRefreshToken: Boolean(tokens?.refresh_token),
    hasApiKey: Boolean(apiKey),
    researchPlaylistId: process.env.YOUTUBE_RESEARCH_PLAYLIST_ID?.trim() || '',
    scope: tokens?.scope || YOUTUBE_READONLY_SCOPE,
    redirectUri: YOUTUBE_REDIRECT_URI,
  };
}

export function buildYouTubeOAuthUrl(): string {
  const client = readGoogleOAuthClient();
  if (!client) {
    throw new Error('Google OAuth credentials.json not found in ~/.jarvis/google/credentials.json');
  }
  const authUri = client.auth_uri || 'https://accounts.google.com/o/oauth2/auth';
  const redirectUri = client.redirect_uris?.[0] || YOUTUBE_REDIRECT_URI;
  const params = new URLSearchParams({
    client_id: client.client_id,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: YOUTUBE_READONLY_SCOPE,
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
  });
  return `${authUri}?${params.toString()}`;
}

export async function exchangeYouTubeCode(code: string): Promise<StoredYouTubeTokens> {
  const client = readGoogleOAuthClient();
  if (!client) throw new Error('Google OAuth credentials.json missing');
  const tokenUri = client.token_uri || 'https://oauth2.googleapis.com/token';
  const redirectUri = client.redirect_uris?.[0] || YOUTUBE_REDIRECT_URI;

  const res = await fetch(tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: client.client_id,
      client_secret: client.client_secret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const data = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
    token_type?: string;
    error?: string;
    error_description?: string;
  };
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || `Token exchange failed (HTTP ${res.status})`);
  }
  const existing = readStoredYouTubeTokens();
  const tokens: StoredYouTubeTokens = {
    access_token: data.access_token,
    refresh_token: data.refresh_token || existing?.refresh_token,
    expiry_date: Date.now() + (data.expires_in ?? 3600) * 1000,
    scope: data.scope || YOUTUBE_READONLY_SCOPE,
    token_type: data.token_type || 'Bearer',
  };
  saveStoredYouTubeTokens(tokens);
  return tokens;
}

export async function getValidYouTubeAccessToken(): Promise<string | null> {
  const tokens = readStoredYouTubeTokens();
  if (!tokens?.access_token) return null;
  if (!tokens.expiry_date || tokens.expiry_date - Date.now() > 60_000) {
    return tokens.access_token;
  }
  if (!tokens.refresh_token) return tokens.access_token;

  const client = readGoogleOAuthClient();
  if (!client) return tokens.access_token;
  const tokenUri = client.token_uri || 'https://oauth2.googleapis.com/token';
  const res = await fetch(tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: client.client_id,
      client_secret: client.client_secret,
      refresh_token: tokens.refresh_token,
      grant_type: 'refresh_token',
    }),
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) return tokens.access_token;
  const refreshed = (await res.json()) as { access_token?: string; expires_in?: number; scope?: string };
  if (!refreshed.access_token) return tokens.access_token;
  const next: StoredYouTubeTokens = {
    ...tokens,
    access_token: refreshed.access_token,
    expiry_date: Date.now() + (refreshed.expires_in ?? 3600) * 1000,
    scope: refreshed.scope || tokens.scope,
  };
  saveStoredYouTubeTokens(next);
  return next.access_token;
}

export async function youtubeApiGet<T>(
  endpoint: string,
  params: Record<string, string | number | undefined>,
  options: { requireOAuth?: boolean } = {},
): Promise<T> {
  const url = new URL(`https://www.googleapis.com/youtube/v3/${endpoint.replace(/^\/+/, '')}`);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
  }

  const accessToken = await getValidYouTubeAccessToken();
  const apiKey = getYouTubeApiKey();
  const headers: Record<string, string> = { Accept: 'application/json' };

  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  } else if (!options.requireOAuth && apiKey) {
    url.searchParams.set('key', apiKey);
  } else {
    throw new Error(
      options.requireOAuth
        ? 'YouTube OAuth not connected. Click Connect YouTube first.'
        : 'Neither YouTube OAuth nor YOUTUBE_API_KEY is configured.',
    );
  }

  const res = await fetch(url.toString(), {
    headers,
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } } & T;
  if (!res.ok) {
    throw new Error(body?.error?.message || `YouTube Data API HTTP ${res.status}`);
  }
  return body;
}

export function parseIsoDuration(iso?: string): string | null {
  if (!iso) return null;
  const m = iso.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!m) return null;
  const h = Number(m[1] || 0);
  const min = Number(m[2] || 0);
  const sec = Number(m[3] || 0);
  if (h > 0) return `${h}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  return `${min}:${String(sec).padStart(2, '0')}`;
}

export function formatViewCount(raw?: string): string | null {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(n);
}

export function indexIngestedYouTubeVideos(): Map<string, string> {
  const map = new Map<string, string>();
  try {
    if (!fs.existsSync(ALETHEIA_YOUTUBE_VAULT_DIR)) return map;
    for (const name of fs.readdirSync(ALETHEIA_YOUTUBE_VAULT_DIR)) {
      if (!name.endsWith('.md')) continue;
      const m = name.match(/^([a-zA-Z0-9_-]{11})(?:-|\.md)/);
      if (m?.[1]) map.set(m[1], path.join(ALETHEIA_YOUTUBE_VAULT_DIR, name));
    }
  } catch {
    /* ignore */
  }
  return map;
}
