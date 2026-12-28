import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { GOOGLE_CREDENTIALS_DIR, GOOGLE_CREDENTIALS_PATH } from '@/app/lib/mcp/dynamic-config';
import { resolveJarvisDataDir } from '@/app/lib/server/dataDir';
import { readHudBuildMeta } from '@/app/lib/server/buildMeta';
import { isPlainObject, readJsonFile, writeJsonAtomic } from '@/app/lib/server/jsonFile';
import { listApiConnectors } from '@/app/lib/server/integrations/apiConnectors';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const YOUTUBE_TOKENS_PATH = path.join(GOOGLE_CREDENTIALS_DIR, 'youtube-tokens.json');

const DEFAULT_ORIGIN = 'http://127.0.0.1:30190';

const PROTECTED_ENV_KEYS = new Set([
  'PATH',
  'HOME',
  'PORT',
  'HOSTNAME',
  'NODE_ENV',
  'NODE_OPTIONS',
  'JARVIS_AI_PROXY',
  'ALETHEIA_BASE_URL',
  'JARVIS_LOCAL_OWNER_MODE',
  'NEXT_PUBLIC_JARVIS_LOCAL_OWNER_MODE',
]);

function aletheiaOrigin(): string {
  const explicit = process.env.ALETHEIA_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  const proxy = process.env.JARVIS_AI_PROXY?.trim();
  if (proxy) return proxy.replace(/\/api\/aletheia(?:\/v1)?\/?$/i, '').replace(/\/+$/, '');
  return DEFAULT_ORIGIN;
}

function resolveWorkspaceRoot(): string {
  const cwd = process.cwd();
  const idx = cwd.toLowerCase().indexOf(`${path.sep}.next${path.sep}`);
  return idx > 0 ? cwd.slice(0, idx) : cwd;
}

function resolveHudEnvPath(): string {
  return path.join(resolveWorkspaceRoot(), '.env.local');
}

function resolveSpineRoot(): string | null {
  const candidate = path.resolve(resolveWorkspaceRoot(), '..', 'spine');
  if (
    fs.existsSync(path.join(candidate, 'docker-compose.yml')) ||
    fs.existsSync(path.join(candidate, 'native-spine.sh')) ||
    fs.existsSync(path.join(candidate, 'ctx', 'theia-nerve', 'package.json'))
  ) {
    return candidate;
  }
  return null;
}

function maskSecret(val: string): string {
  const trimmed = val.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 14) return '***';
  return `${trimmed.slice(0, 8)}...${trimmed.slice(-4)}`;
}

function readEnvValue(filePath: string, key: string): string {
  try {
    if (!fs.existsSync(filePath)) return '';
    const lines = fs.readFileSync(filePath, 'utf-8').split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith('#') || !line.includes('=')) continue;
      const eq = line.indexOf('=');
      if (line.slice(0, eq).trim() === key) {
        return line.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
      }
    }
  } catch {
    /* ignore */
  }
  return '';
}

function upsertEnvFile(filePath: string, updates: Record<string, string>): void {
  const entries = Object.entries(updates);
  if (entries.length === 0) return;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const existingLines = fs.existsSync(filePath)
    ? fs.readFileSync(filePath, 'utf-8').split(/\r?\n/)
    : [];
  const remaining = new Map(entries);
  const nextLines = existingLines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) return line;
    const eq = trimmed.indexOf('=');
    const k = trimmed.slice(0, eq).trim();
    if (remaining.has(k)) {
      const val = remaining.get(k)!;
      remaining.delete(k);
      return `${k}=${val}`;
    }
    return line;
  });
  for (const [k, v] of remaining) {
    if (nextLines.length > 0 && nextLines[nextLines.length - 1] !== '') {
      nextLines.push('');
    }
    nextLines.push(`${k}=${v}`);
  }
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${nextLines.join('\n').replace(/\n*$/, '\n')}`, 'utf-8');
  fs.renameSync(tmp, filePath);
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    /* best effort */
  }
}

async function validateOpenRouterKey(key: string): Promise<{ valid: boolean; detail: string }> {
  try {
    const res = await fetch('https://openrouter.ai/api/v1/auth/key', {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(4500),
      cache: 'no-store',
    });
    if (res.status === 401 || res.status === 403) {
      return {
        valid: false,
        detail: `OpenRouter rejected this key (HTTP ${res.status}) — double-check you copied the full sk-or-v1-... key.`,
      };
    }
    if (!res.ok) {
      return { valid: true, detail: `Saved (OpenRouter check returned HTTP ${res.status})` };
    }
    const body = (await res.json().catch(() => ({}))) as {
      data?: { limit_remaining?: number | null; usage?: number | null };
    };
    const rem = body?.data?.limit_remaining;
    if (typeof rem === 'number' && rem <= 0) {
      return {
        valid: true,
        detail: 'Verified (add credits at openrouter.ai/settings/credits if balance is $0)',
      };
    }
    return { valid: true, detail: 'Verified & connected' };
  } catch {
    return { valid: true, detail: 'Saved (offline validation skipped)' };
  }
}

function getStoredOpenRouterKey(): string {
  const spineRoot = resolveSpineRoot();
  return (
    process.env.OPENROUTER_API_KEY?.trim() ||
    (spineRoot ? readEnvValue(path.join(spineRoot, 'data', 'runtime.env'), 'OPENROUTER_API_KEY') : '') ||
    (spineRoot ? readEnvValue(path.join(spineRoot, '.env'), 'OPENROUTER_API_KEY') : '') ||
    readEnvValue(resolveHudEnvPath(), 'OPENROUTER_API_KEY') ||
    ''
  );
}

async function validateYouTubeApiKey(key: string): Promise<{ valid: boolean; detail: string }> {
  try {
    const res = await fetch(
      `https://www.googleapis.com/youtube/v3/videos?part=id&id=dQw4w9WgXcQ&key=${encodeURIComponent(key)}`,
      { signal: AbortSignal.timeout(4000), cache: 'no-store' },
    );
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      return { valid: false, detail: `YouTube API rejected key (HTTP ${res.status}). Check YouTube Data API v3 is enabled.` };
    }
    if (!res.ok) return { valid: true, detail: `Saved (YouTube check returned HTTP ${res.status})` };
    return { valid: true, detail: 'Verified with YouTube Data API v3' };
  } catch {
    return { valid: true, detail: 'Saved (offline validation skipped)' };
  }
}

async function validateDiscordBotToken(token: string): Promise<{ valid: boolean; detail: string }> {
  try {
    const res = await fetch('https://discord.com/api/v10/users/@me', {
      headers: { Authorization: `Bot ${token}` },
      signal: AbortSignal.timeout(4000),
      cache: 'no-store',
    });
    if (res.status === 401 || res.status === 403) {
      return { valid: false, detail: `Discord rejected bot token (HTTP ${res.status}).` };
    }
    if (!res.ok) return { valid: true, detail: `Saved (Discord check returned HTTP ${res.status})` };
    const bot = (await res.json().catch(() => ({}))) as { username?: string };
    return { valid: true, detail: bot.username ? `Verified bot @${bot.username}` : 'Verified Discord bot' };
  } catch {
    return { valid: true, detail: 'Saved (offline validation skipped)' };
  }
}

function normalizeYouTubePlaylistId(raw: string): string {
  const trimmed = raw.trim();
  const listMatch = trimmed.match(/[?&]list=([A-Za-z0-9_-]+)/);
  return listMatch?.[1] ?? trimmed;
}

async function probeSpineHealth(): Promise<{ reachable: boolean; openRouterMasked: string }> {
  try {
    const res = await fetch(`${aletheiaOrigin()}/health`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return { reachable: false, openRouterMasked: '' };
    const body = (await res.json().catch(() => ({}))) as { openRouterKeyMasked?: string };
    return {
      reachable: true,
      openRouterMasked: typeof body.openRouterKeyMasked === 'string' ? body.openRouterKeyMasked : '',
    };
  } catch {
    return { reachable: false, openRouterMasked: '' };
  }
}

function extractBalancedJson(text: string): { jsonStr: string; parsed: Record<string, unknown> } | null {
  const starts: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '{') starts.push(i);
  }
  for (const start of starts) {
    let depth = 0;
    let inStr = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inStr) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          const slice = text.slice(start, i + 1);
          try {
            const parsed = JSON.parse(slice) as unknown;
            if (isPlainObject(parsed)) return { jsonStr: slice, parsed };
          } catch {
            /* keep scanning */
          }
          break;
        }
      }
    }
  }
  return null;
}

export async function GET() {
  const localKey = getStoredOpenRouterKey();
  const spineHealth = await probeSpineHealth();
  const spineConfigured =
    Boolean(spineHealth.openRouterMasked) && spineHealth.openRouterMasked !== 'not-configured';
  const openRouterConfigured = Boolean(localKey) || spineConfigured;
  const openRouterMasked = localKey
    ? maskSecret(localKey)
    : spineConfigured
      ? spineHealth.openRouterMasked
      : '';

  const settingsPath = path.join(resolveJarvisDataDir(), 'jarvis-server-settings.json');
  let haConfigured = false;
  try {
    const settings = readJsonFile<Record<string, unknown>>(settingsPath, {}, isPlainObject);
    haConfigured = Boolean(
      typeof settings.ha_url === 'string' &&
        settings.ha_url.trim() &&
        typeof settings.ha_token === 'string' &&
        settings.ha_token.trim(),
    );
  } catch {
    haConfigured = false;
  }

  const hudEnv = resolveHudEnvPath();
  const githubConfigured = Boolean(
    process.env.GITHUB_TOKEN?.trim() ||
      process.env.GH_TOKEN?.trim() ||
      readEnvValue(hudEnv, 'GITHUB_TOKEN'),
  );
  const openaiConfigured = Boolean(
    process.env.OPENAI_API_KEY?.trim() || readEnvValue(hudEnv, 'OPENAI_API_KEY'),
  );
  const youtubeApiKeyConfigured = Boolean(
    process.env.YOUTUBE_API_KEY?.trim() || readEnvValue(hudEnv, 'YOUTUBE_API_KEY'),
  );
  const youtubeResearchPlaylistId =
    process.env.YOUTUBE_RESEARCH_PLAYLIST_ID?.trim() ||
    readEnvValue(hudEnv, 'YOUTUBE_RESEARCH_PLAYLIST_ID') ||
    '';
  const discordConfigured = Boolean(
    process.env.DISCORD_BOT_TOKEN?.trim() || readEnvValue(hudEnv, 'DISCORD_BOT_TOKEN'),
  );
  const civitaiConfigured = Boolean(
    process.env.CIVITAI_API_KEY?.trim() || readEnvValue(hudEnv, 'CIVITAI_API_KEY'),
  );
  const runpodConfigured = Boolean(
    process.env.RUNPOD_API_KEY?.trim() || readEnvValue(hudEnv, 'RUNPOD_API_KEY'),
  );

  return NextResponse.json({
    ok: true,
    buildInfo: readHudBuildMeta(),
    standalone: process.env.NEXT_PUBLIC_THEIA_STANDALONE === 'true',
    ownerName: process.env.NEXT_PUBLIC_THEIA_OWNER_NAME?.trim() || '',
    spineReachable: spineHealth.reachable,
    openRouterConfigured,
    openRouterMasked,
    googleConfigured: fs.existsSync(GOOGLE_CREDENTIALS_PATH),
    youtubeApiKeyConfigured,
    youtubeOAuthConfigured: fs.existsSync(GOOGLE_CREDENTIALS_PATH),
    youtubeConnected: fs.existsSync(YOUTUBE_TOKENS_PATH),
    youtubeResearchPlaylistId,
    discordConfigured,
    civitaiConfigured,
    runpodConfigured,
    apiConnectors: listApiConnectors(),
    homeAssistantConfigured: haConfigured,
    githubConfigured,
    openaiConfigured,
  });
}

export interface SavedIntakeItem {
  key: string;
  label: string;
  masked: string;
  target: string;
  detail: string;
  verified?: boolean;
}

export async function POST(req: NextRequest) {
  let body: { text?: unknown; keyName?: unknown; keyValue?: unknown; ownerName?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON request.' }, { status: 400 });
  }

  let text = typeof body.text === 'string' ? body.text.trim() : '';
  const explicitKeyName = typeof body.keyName === 'string' ? body.keyName.trim().toUpperCase() : '';
  const explicitKeyValue = typeof body.keyValue === 'string' ? body.keyValue.trim() : '';
  const explicitOwnerName = typeof body.ownerName === 'string' ? body.ownerName.trim() : '';

  if (explicitKeyName && explicitKeyValue) {
    text = `${explicitKeyName}=${explicitKeyValue}\n${text}`.trim();
  }
  if (explicitOwnerName) {
    text = `OWNER_NAME=${explicitOwnerName}\n${text}`.trim();
  }
  if (!text) {
    return NextResponse.json({ ok: true, detected: false, saved: [], errors: [], remainingText: '' });
  }

  const envUpdates: Record<string, string> = {};
  const haUpdates: { ha_url?: string; ha_token?: string } = {};
  const saved: SavedIntakeItem[] = [];
  const errors: string[] = [];
  const tokensToRedact: string[] = [];
  let remaining = text;

  // 1. Google OAuth Desktop/Web credentials.json
  const jsonHit = extractBalancedJson(remaining);
  if (jsonHit) {
    const oauth = (jsonHit.parsed.installed ?? jsonHit.parsed.web) as Record<string, unknown> | undefined;
    if (oauth && typeof oauth.client_id === 'string' && typeof oauth.client_secret === 'string') {
      try {
        fs.mkdirSync(GOOGLE_CREDENTIALS_DIR, { recursive: true });
        fs.writeFileSync(GOOGLE_CREDENTIALS_PATH, `${JSON.stringify(jsonHit.parsed, null, 2)}\n`, 'utf-8');
        try {
          fs.chmodSync(GOOGLE_CREDENTIALS_PATH, 0o600);
        } catch {
          /* best effort */
        }
        saved.push({
          key: 'GOOGLE_OAUTH_CREDENTIALS',
          label: 'Google Calendar & Gmail OAuth Credentials',
          masked: maskSecret(oauth.client_id),
          target: GOOGLE_CREDENTIALS_PATH,
          detail: 'Saved to Google MCP credentials',
          verified: true,
        });
        remaining = remaining.replace(jsonHit.jsonStr, ' ');
      } catch (err) {
        errors.push(`Failed saving Google OAuth credentials: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  // 2. OpenRouter API Key
  const orMatch =
    remaining.match(/\bsk-or-v1-[A-Za-z0-9_-]{32,}\b/) ||
    remaining.match(/^\s*OPENROUTER_API_KEY\s*[:=]\s*["']?([^\s"']+)["']?/im);
  if (orMatch) {
    const keyVal = (orMatch[1] ?? orMatch[0]).trim();
    tokensToRedact.push(keyVal);
    const check = await validateOpenRouterKey(keyVal);
    const existing = getStoredOpenRouterKey();
    if (!check.valid && existing) {
      errors.push(check.detail);
    } else {
      envUpdates.OPENROUTER_API_KEY = keyVal;
      saved.push({
        key: 'OPENROUTER_API_KEY',
        label: 'OpenRouter API Key',
        masked: maskSecret(keyVal),
        target: resolveSpineRoot() ? 'spine/data/runtime.env + hud/.env.local' : 'hud/.env.local',
        detail: check.detail,
        verified: check.valid,
      });
      if (!check.valid) errors.push(check.detail);
    }
  }

  // 3. GitHub Token
  const ghMatch =
    remaining.match(/\b(ghp_[A-Za-z0-9]{25,}|github_pat_[A-Za-z0-9_]{25,})\b/) ||
    remaining.match(/^\s*(?:GITHUB_TOKEN|GH_TOKEN)\s*[:=]\s*["']?([^\s"']+)["']?/im);
  if (ghMatch) {
    const val = (ghMatch[1] ?? ghMatch[0]).trim();
    tokensToRedact.push(val);
    envUpdates.GITHUB_TOKEN = val;
    envUpdates.GH_TOKEN = val;
    saved.push({
      key: 'GITHUB_TOKEN',
      label: 'GitHub Token',
      masked: maskSecret(val),
      target: 'hud/.env.local',
      detail: 'Saved',
      verified: true,
    });
  }

  // 4. OpenAI API Key
  const oaiMatch =
    remaining.match(/\bsk-proj-[A-Za-z0-9_-]{25,}\b/) ||
    remaining.match(/^\s*OPENAI_API_KEY\s*[:=]\s*["']?([^\s"']+)["']?/im);
  if (oaiMatch) {
    const val = (oaiMatch[1] ?? oaiMatch[0]).trim();
    tokensToRedact.push(val);
    envUpdates.OPENAI_API_KEY = val;
    saved.push({
      key: 'OPENAI_API_KEY',
      label: 'OpenAI API Key',
      masked: maskSecret(val),
      target: 'hud/.env.local',
      detail: 'Saved',
      verified: true,
    });
  }

  // 5. Brave Search API Key
  const braveMatch =
    remaining.match(/\bBSA[A-Za-z0-9_-]{18,}\b/) ||
    remaining.match(/^\s*BRAVE_API_KEY\s*[:=]\s*["']?([^\s"']+)["']?/im);
  if (braveMatch) {
    const val = (braveMatch[1] ?? braveMatch[0]).trim();
    tokensToRedact.push(val);
    envUpdates.BRAVE_API_KEY = val;
    saved.push({
      key: 'BRAVE_API_KEY',
      label: 'Brave Search API Key',
      masked: maskSecret(val),
      target: 'hud/.env.local',
      detail: 'Saved',
      verified: true,
    });
  }

  // 6. ElevenLabs API Key
  const elevenMatch = remaining.match(/^\s*ELEVENLABS_API_KEY\s*[:=]\s*["']?([^\s"']+)["']?/im);
  if (elevenMatch?.[1]) {
    const val = elevenMatch[1].trim();
    tokensToRedact.push(val);
    envUpdates.ELEVENLABS_API_KEY = val;
    saved.push({
      key: 'ELEVENLABS_API_KEY',
      label: 'ElevenLabs API Key',
      masked: maskSecret(val),
      target: 'hud/.env.local',
      detail: 'Saved',
      verified: true,
    });
  }

  // 6b. Civitai & RunPod API Keys
  const civitMatch = remaining.match(/^\s*CIVITAI_API_KEY\s*[:=]\s*["']?([^\s"']+)["']?/im);
  if (civitMatch?.[1]) {
    const val = civitMatch[1].trim();
    tokensToRedact.push(val);
    envUpdates.CIVITAI_API_KEY = val;
    saved.push({
      key: 'CIVITAI_API_KEY',
      label: 'Civitai API Key',
      masked: maskSecret(val),
      target: 'hud/.env.local',
      detail: 'Saved',
      verified: true,
    });
  }
  const runpodMatch = remaining.match(/^\s*RUNPOD_API_KEY\s*[:=]\s*["']?([^\s"']+)["']?/im);
  if (runpodMatch?.[1]) {
    const val = runpodMatch[1].trim();
    tokensToRedact.push(val);
    envUpdates.RUNPOD_API_KEY = val;
    saved.push({
      key: 'RUNPOD_API_KEY',
      label: 'RunPod API Key',
      masked: maskSecret(val),
      target: 'hud/.env.local',
      detail: 'Saved',
      verified: true,
    });
  }

  // 7. Home Assistant URL & Token
  const haUrlMatch = remaining.match(/^\s*(?:HOME_ASSISTANT_URL|HA_URL)\s*[:=]\s*["']?([^\s"']+)["']?/im);
  if (haUrlMatch?.[1]) {
    haUpdates.ha_url = haUrlMatch[1].trim().replace(/\/+$/, '');
    saved.push({
      key: 'ha_url',
      label: 'Home Assistant URL',
      masked: haUpdates.ha_url,
      target: 'jarvis-server-settings.json',
      detail: 'Saved',
      verified: true,
    });
  }
  const haTokMatch = remaining.match(/^\s*(?:HOME_ASSISTANT_TOKEN|HA_TOKEN)\s*[:=]\s*["']?([^\s"']+)["']?/im);
  if (haTokMatch?.[1]) {
    const val = haTokMatch[1].trim();
    tokensToRedact.push(val);
    haUpdates.ha_token = val;
    saved.push({
      key: 'ha_token',
      label: 'Home Assistant Token',
      masked: maskSecret(val),
      target: 'jarvis-server-settings.json',
      detail: 'Saved',
      verified: true,
    });
  }

  // 8. Ntfy push topic
  const ntfyMatch = remaining.match(/^\s*(?:ALETHEIA_NTFY_TOPIC|NTFY_TOPIC)\s*[:=]\s*["']?([^\s"']+)["']?/im);
  if (ntfyMatch?.[1]) {
    const val = ntfyMatch[1].trim();
    envUpdates.ALETHEIA_NTFY_TOPIC = val;
    saved.push({
      key: 'ALETHEIA_NTFY_TOPIC',
      label: 'Ntfy Push Topic',
      masked: val,
      target: 'hud/.env.local',
      detail: 'Saved',
      verified: true,
    });
  }

  // 9. YouTube Data API v3 Key & Research Playlist ID
  const ytKeyMatch =
    remaining.match(/^\s*YOUTUBE_API_KEY\s*[:=]\s*["']?([^\s"']+)["']?/im) ||
    remaining.match(/\b(AIza[0-9A-Za-z_-]{30,})\b/);
  if (ytKeyMatch?.[1] ?? ytKeyMatch?.[0]) {
    const val = (ytKeyMatch[1] ?? ytKeyMatch[0]).trim();
    tokensToRedact.push(val);
    const check = await validateYouTubeApiKey(val);
    envUpdates.YOUTUBE_API_KEY = val;
    saved.push({
      key: 'YOUTUBE_API_KEY',
      label: 'YouTube Data API v3 Key',
      masked: maskSecret(val),
      target: 'hud/.env.local',
      detail: check.detail,
      verified: check.valid,
    });
    if (!check.valid) errors.push(check.detail);
  }

  const ytPlaylistMatch = remaining.match(/^\s*YOUTUBE_RESEARCH_PLAYLIST_ID\s*[:=]\s*["']?([^\s"']+)["']?/im);
  if (ytPlaylistMatch?.[1]) {
    const val = normalizeYouTubePlaylistId(ytPlaylistMatch[1]);
    envUpdates.YOUTUBE_RESEARCH_PLAYLIST_ID = val;
    saved.push({
      key: 'YOUTUBE_RESEARCH_PLAYLIST_ID',
      label: 'YouTube Research Playlist ID',
      masked: val,
      target: 'hud/.env.local',
      detail: 'Saved',
      verified: true,
    });
  }

  // 10. Discord Official Read-Only Bot Token & IDs
  const dcTokMatch = remaining.match(/^\s*DISCORD_BOT_TOKEN\s*[:=]\s*["']?([^\s"']+)["']?/im);
  if (dcTokMatch?.[1]) {
    const val = dcTokMatch[1].trim();
    tokensToRedact.push(val);
    const check = await validateDiscordBotToken(val);
    envUpdates.DISCORD_BOT_TOKEN = val;
    saved.push({
      key: 'DISCORD_BOT_TOKEN',
      label: 'Discord Read-Only Bot Token',
      masked: maskSecret(val),
      target: 'hud/.env.local',
      detail: check.detail,
      verified: check.valid,
    });
    if (!check.valid) errors.push(check.detail);
  }

  const dcGuildMatch = remaining.match(/^\s*DISCORD_GUILD_ID\s*[:=]\s*["']?([0-9]{15,22})["']?/im);
  if (dcGuildMatch?.[1]) {
    envUpdates.DISCORD_GUILD_ID = dcGuildMatch[1].trim();
    saved.push({
      key: 'DISCORD_GUILD_ID',
      label: 'Discord Guild ID',
      masked: envUpdates.DISCORD_GUILD_ID,
      target: 'hud/.env.local',
      detail: 'Saved',
      verified: true,
    });
  }

  const dcChanMatch = remaining.match(/^\s*DISCORD_CHANNEL_IDS\s*[:=]\s*["']?([0-9,\s]{15,})["']?/im);
  if (dcChanMatch?.[1]) {
    envUpdates.DISCORD_CHANNEL_IDS = dcChanMatch[1].replace(/\s+/g, '');
    saved.push({
      key: 'DISCORD_CHANNEL_IDS',
      label: 'Discord Channel IDs',
      masked: envUpdates.DISCORD_CHANNEL_IDS,
      target: 'hud/.env.local',
      detail: 'Saved',
      verified: true,
    });
  }

  // 11. Owner Name
  const nameLineMatch = remaining.match(
    /^\s*(?:OWNER_NAME|NEXT_PUBLIC_THEIA_OWNER_NAME|NAME)\s*[:=]\s*["']?([A-Za-z][A-Za-z0-9 _'-]{0,30})["']?\s*$/im,
  );
  const inlineNameMatch =
    saved.length > 0 ? remaining.match(/\bmy name is\s+([A-Z][a-zA-Z'-]{1,24})\b/) : null;
  const chosenName = (nameLineMatch?.[1] ?? inlineNameMatch?.[1] ?? '').trim();
  if (chosenName) {
    envUpdates.NEXT_PUBLIC_THEIA_OWNER_NAME = chosenName;
    saved.push({
      key: 'NEXT_PUBLIC_THEIA_OWNER_NAME',
      label: 'Display Name',
      masked: chosenName,
      target: 'hud/.env.local',
      detail: 'Saved',
      verified: true,
    });
  }

  // 10. Generic KEY=VALUE lines for safe *_API_KEY / *_TOKEN / *_SECRET / *_KEY / *_URL vars
  const lines = remaining.split(/\r?\n/);
  const keptLines: string[] = [];
  for (const line of lines) {
    const m = line.match(/^\s*([A-Z][A-Z0-9_]{2,45})\s*=\s*["']?([^\r\n"']+)["']?\s*$/);
    if (m) {
      const k = m[1].trim();
      const v = m[2].trim();
      if (
        k === 'OPENROUTER_API_KEY' ||
        k === 'GITHUB_TOKEN' ||
        k === 'GH_TOKEN' ||
        k === 'OPENAI_API_KEY' ||
        k === 'BRAVE_API_KEY' ||
        k === 'ELEVENLABS_API_KEY' ||
        k === 'CIVITAI_API_KEY' ||
        k === 'RUNPOD_API_KEY' ||
        k === 'HOME_ASSISTANT_URL' ||
        k === 'HA_URL' ||
        k === 'HOME_ASSISTANT_TOKEN' ||
        k === 'HA_TOKEN' ||
        k === 'ALETHEIA_NTFY_TOPIC' ||
        k === 'NTFY_TOPIC' ||
        k === 'YOUTUBE_API_KEY' ||
        k === 'YOUTUBE_RESEARCH_PLAYLIST_ID' ||
        k === 'DISCORD_BOT_TOKEN' ||
        k === 'DISCORD_GUILD_ID' ||
        k === 'DISCORD_CHANNEL_IDS' ||
        k === 'OWNER_NAME' ||
        k === 'NEXT_PUBLIC_THEIA_OWNER_NAME' ||
        k === 'NAME'
      ) {
        continue;
      }
      if (!PROTECTED_ENV_KEYS.has(k) && /_(API_KEY|TOKEN|SECRET|KEY|URL)$/.test(k)) {
        envUpdates[k] = v;
        tokensToRedact.push(v);
        saved.push({
          key: k,
          label: k,
          masked: maskSecret(v),
          target: 'hud/.env.local',
          detail: 'Saved',
          verified: true,
        });
        continue;
      }
    }
    if (/^\s*(?:OPENROUTER_API_KEY|GITHUB_TOKEN|GH_TOKEN|OPENAI_API_KEY|BRAVE_API_KEY|ELEVENLABS_API_KEY|CIVITAI_API_KEY|RUNPOD_API_KEY|HOME_ASSISTANT_URL|HA_URL|HOME_ASSISTANT_TOKEN|HA_TOKEN|ALETHEIA_NTFY_TOPIC|NTFY_TOPIC|OWNER_NAME|NEXT_PUBLIC_THEIA_OWNER_NAME|NAME)\s*[:=]/im.test(line)) {
      continue;
    }
    keptLines.push(line);
  }
  remaining = keptLines.join('\n');

  // Persist env updates
  const spineRoot = resolveSpineRoot();
  if (Object.keys(envUpdates).length > 0) {
    upsertEnvFile(resolveHudEnvPath(), envUpdates);
    for (const [k, v] of Object.entries(envUpdates)) {
      process.env[k] = v;
    }
    if (spineRoot) {
      upsertEnvFile(path.join(spineRoot, 'data', 'runtime.env'), envUpdates);
      upsertEnvFile(path.join(spineRoot, '.env'), envUpdates);
      if (envUpdates.OPENROUTER_API_KEY || envUpdates.GITHUB_TOKEN) {
        const health = await probeSpineHealth();
        if (health.reachable) {
          try {
            const nativeReload = path.join(spineRoot, 'reload-spine.sh');
            const proc = fs.existsSync(nativeReload)
              ? spawn('bash', [nativeReload], { detached: true, stdio: 'ignore' })
              : spawn('docker', ['restart', 'aletheia-spine'], {
                  detached: true,
                  stdio: 'ignore',
                  windowsHide: true,
                });
            proc.unref();
            if (envUpdates.OPENROUTER_API_KEY) {
              for (let i = 0; i < 6; i++) {
                await new Promise((r) => setTimeout(r, 1000));
                const h = await probeSpineHealth();
                if (h.reachable && h.openRouterMasked && h.openRouterMasked !== 'not-configured') break;
              }
            }
          } catch {
            /* non-fatal if docker CLI absent */
          }
        }
      }
    }
  }

  // Persist Home Assistant settings
  if (haUpdates.ha_url || haUpdates.ha_token) {
    try {
      const settingsPath = path.join(resolveJarvisDataDir(), 'jarvis-server-settings.json');
      const existing = readJsonFile<Record<string, unknown>>(settingsPath, {}, isPlainObject);
      writeJsonAtomic(settingsPath, { ...existing, ...haUpdates });
    } catch (err) {
      errors.push(`Failed saving Home Assistant settings: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // Redact any inline secrets from remainingText
  for (const tok of tokensToRedact) {
    if (tok.length >= 8) {
      remaining = remaining.split(tok).join('[saved key]');
    }
  }
  remaining = remaining.replace(/\s+/g, ' ').trim();
  const stripped = remaining.replace(/\[saved key\]/g, '').trim();
  if (
    !stripped ||
    /^(?:hey|hi|hello|theia|here(?:'s| is) my (?:api )?key[s]?|my (?:api )?key|openrouter(?: key)?|setup|key)[:.,!\s]*$/i.test(
      stripped,
    )
  ) {
    remaining = '';
  }

  return NextResponse.json({
    ok: true,
    detected: saved.length > 0 || errors.length > 0,
    saved,
    errors,
    remainingText: remaining,
  });
}
