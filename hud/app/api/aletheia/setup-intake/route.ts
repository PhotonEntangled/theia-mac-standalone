import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { GOOGLE_CREDENTIALS_DIR, GOOGLE_CREDENTIALS_PATH } from '@/app/lib/mcp/dynamic-config';
import { resolveJarvisDataDir } from '@/app/lib/server/dataDir';
import { isPlainObject, readJsonFile, writeJsonAtomic } from '@/app/lib/server/jsonFile';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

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
  return fs.existsSync(path.join(candidate, 'docker-compose.yml')) ? candidate : null;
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

  return NextResponse.json({
    ok: true,
    standalone: process.env.NEXT_PUBLIC_THEIA_STANDALONE === 'true',
    ownerName: process.env.NEXT_PUBLIC_THEIA_OWNER_NAME?.trim() || '',
    spineReachable: spineHealth.reachable,
    openRouterConfigured,
    openRouterMasked,
    googleConfigured: fs.existsSync(GOOGLE_CREDENTIALS_PATH),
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

  // 9. Owner Name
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
      if (k === 'OPENROUTER_API_KEY' || k === 'GITHUB_TOKEN' || k === 'GH_TOKEN' || k === 'OPENAI_API_KEY' || k === 'BRAVE_API_KEY' || k === 'ELEVENLABS_API_KEY' || k === 'HOME_ASSISTANT_URL' || k === 'HA_URL' || k === 'HOME_ASSISTANT_TOKEN' || k === 'HA_TOKEN' || k === 'ALETHEIA_NTFY_TOPIC' || k === 'NTFY_TOPIC' || k === 'OWNER_NAME' || k === 'NEXT_PUBLIC_THEIA_OWNER_NAME' || k === 'NAME') {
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
    if (/^\s*(?:OPENROUTER_API_KEY|GITHUB_TOKEN|GH_TOKEN|OPENAI_API_KEY|BRAVE_API_KEY|ELEVENLABS_API_KEY|HOME_ASSISTANT_URL|HA_URL|HOME_ASSISTANT_TOKEN|HA_TOKEN|ALETHEIA_NTFY_TOPIC|NTFY_TOPIC|OWNER_NAME|NEXT_PUBLIC_THEIA_OWNER_NAME|NAME)\s*[:=]/im.test(line)) {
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
            const proc = spawn('docker', ['restart', 'aletheia-spine'], {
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
