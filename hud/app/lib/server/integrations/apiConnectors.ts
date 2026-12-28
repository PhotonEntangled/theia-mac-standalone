import fs from 'fs';
import path from 'path';
import { resolveJarvisDataDir } from '@/app/lib/server/dataDir';
import { isPlainObject, readJsonFile, writeJsonAtomic } from '@/app/lib/server/jsonFile';

export interface ApiConnectorConfig {
  id: string;
  name: string;
  baseUrl: string;
  authScheme: 'bearer' | 'header' | 'query' | 'none';
  authHeaderName?: string;
  authQueryParam?: string;
  apiKeyEnvVar?: string;
  docsUrl?: string;
  testEndpoint?: string;
  defaultQuery?: Record<string, string>;
  defaultHeaders?: Record<string, string>;
  requireApprovalForWrites: boolean;
  allowLocalhost?: boolean;
  builtIn?: boolean;
  updatedAt?: string;
}

export interface ApiConnectorPublicView extends ApiConnectorConfig {
  hasKey: boolean;
  maskedKey: string;
}

export const BUILT_IN_CONNECTORS: readonly ApiConnectorConfig[] = [
  {
    id: 'civitai',
    name: 'Civitai REST API v1',
    baseUrl: 'https://civitai.com/api/v1',
    authScheme: 'bearer',
    apiKeyEnvVar: 'CIVITAI_API_KEY',
    docsUrl: 'https://developer.civitai.com/docs/api/public-rest',
    testEndpoint: '/me',
    defaultQuery: { nsfw: 'false' },
    requireApprovalForWrites: true,
    builtIn: true,
  },
  {
    id: 'runpod',
    name: 'RunPod REST API v2',
    baseUrl: 'https://api.runpod.io/v2',
    authScheme: 'bearer',
    apiKeyEnvVar: 'RUNPOD_API_KEY',
    docsUrl: 'https://docs.runpod.io/sdks/rest-api',
    testEndpoint: '/pods',
    requireApprovalForWrites: true,
    builtIn: true,
  },
  {
    id: 'github',
    name: 'GitHub REST API',
    baseUrl: 'https://api.github.com',
    authScheme: 'bearer',
    apiKeyEnvVar: 'GITHUB_TOKEN',
    docsUrl: 'https://docs.github.com/en/rest',
    testEndpoint: '/user',
    defaultHeaders: { 'X-GitHub-Api-Version': '2022-11-28' },
    requireApprovalForWrites: true,
    builtIn: true,
  },
  {
    id: 'elevenlabs',
    name: 'ElevenLabs REST API',
    baseUrl: 'https://api.elevenlabs.io/v1',
    authScheme: 'header',
    authHeaderName: 'xi-api-key',
    apiKeyEnvVar: 'ELEVENLABS_API_KEY',
    docsUrl: 'https://elevenlabs.io/docs/api-reference',
    testEndpoint: '/user',
    requireApprovalForWrites: true,
    builtIn: true,
  },
];

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,40}$/;
const ENV_VAR_RE = /^[A-Z][A-Z0-9_]{2,50}$/;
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

const DISALLOWED_HOST_PATTERNS = ['api.x.ai', 'x.ai', 'grok'];

function resolveWorkspaceRoot(): string {
  const cwd = process.cwd();
  const idx = cwd.toLowerCase().indexOf(`${path.sep}.next${path.sep}`);
  return idx > 0 ? cwd.slice(0, idx) : cwd;
}

function resolveHudEnvPath(): string {
  return path.join(resolveWorkspaceRoot(), '.env.local');
}

function connectorsManifestPath(): string {
  return path.join(resolveJarvisDataDir(), 'api-connectors.json');
}

export function maskSecret(val: string): string {
  const trimmed = val.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 14) return '***';
  return `${trimmed.slice(0, 8)}...${trimmed.slice(-4)}`;
}

function readEnvFileValue(filePath: string, key: string): string {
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

/**
 * Resolves an API key from process.env first, then live from `.env.local`
 * so keys saved via Setup Intake work immediately without restarting the HUD.
 */
export function resolveConnectorSecret(envVar?: string): string | null {
  if (!envVar?.trim()) return null;
  const key = envVar.trim();
  const fromEnv = process.env[key]?.trim();
  if (fromEnv) return fromEnv;
  const fromFile =
    readEnvFileValue(resolveHudEnvPath(), key) ||
    readEnvFileValue(path.join(resolveJarvisDataDir(), '.env.local'), key);
  if (fromFile) {
    process.env[key] = fromFile;
    return fromFile;
  }
  return null;
}

export function saveConnectorSecret(envVar: string, value: string): void {
  const key = envVar.trim();
  if (!ENV_VAR_RE.test(key) || PROTECTED_ENV_KEYS.has(key)) {
    throw new Error(`Invalid or protected env var name: ${key}`);
  }
  const filePath = resolveHudEnvPath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const existingLines = fs.existsSync(filePath)
    ? fs.readFileSync(filePath, 'utf-8').split(/\r?\n/)
    : [];
  let replaced = false;
  const nextLines = existingLines.map((line) => {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (m && m[1] === key) {
      replaced = true;
      return `${key}=${value}`;
    }
    return line;
  });
  if (!replaced) {
    if (nextLines.length > 0 && nextLines[nextLines.length - 1].trim() !== '') {
      nextLines.push('');
    }
    nextLines.push(`${key}=${value}`);
  }
  fs.writeFileSync(filePath, `${nextLines.join('\n').replace(/\n+$/, '')}\n`, 'utf-8');
  process.env[key] = value;
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    h === 'localhost' ||
    h === '0.0.0.0' ||
    h === '::1' ||
    h.endsWith('.local') ||
    h.startsWith('127.') ||
    h.startsWith('10.') ||
    h.startsWith('169.254.') ||
    h.startsWith('192.168.')
  ) {
    return true;
  }
  const m172 = h.match(/^172\.(\d{1,3})\./);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

export function assertSafeConnectorUrl(
  rawUrl: string,
  allowLocalhost = false,
): { ok: true; url: URL } | { ok: false; code: 'POLICY_VIOLATION' | 'SSRF_BLOCKED' | 'INVALID_URL'; error: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, code: 'INVALID_URL', error: `Invalid URL: ${rawUrl}` };
  }

  const lowerFull = parsed.toString().toLowerCase();
  if (DISALLOWED_HOST_PATTERNS.some((p) => lowerFull.includes(p))) {
    return {
      ok: false,
      code: 'POLICY_VIOLATION',
      error: 'Disallowed provider endpoint (xAI/Grok endpoints are prohibited by policy).',
    };
  }

  const isLocal = isPrivateOrLocalHostname(parsed.hostname);
  if (parsed.protocol !== 'https:' && !(allowLocalhost && isLocal && parsed.protocol === 'http:')) {
    return {
      ok: false,
      code: 'SSRF_BLOCKED',
      error: 'Connector baseUrl must use https:// (http:// is allowed only for explicit allowLocalhost).',
    };
  }

  if (isLocal && !allowLocalhost) {
    return {
      ok: false,
      code: 'SSRF_BLOCKED',
      error: `Private/loopback host "${parsed.hostname}" is blocked unless allowLocalhost is enabled.`,
    };
  }

  return { ok: true, url: parsed };
}

export function assertSafeRelativePath(
  relPath: string,
): { ok: true; path: string } | { ok: false; code: 'INVALID_PATH'; error: string } {
  const p = relPath.trim();
  if (!p) return { ok: true, path: '' };
  if (
    /^https?:\/\//i.test(p) ||
    p.startsWith('//') ||
    p.includes('..') ||
    p.includes('@') ||
    /\s/.test(p)
  ) {
    return {
      ok: false,
      code: 'INVALID_PATH',
      error: `Unsafe relative path "${relPath}". Must stay pinned to connector baseUrl without traversal or full URLs.`,
    };
  }
  return { ok: true, path: p.startsWith('/') ? p : `/${p}` };
}

function readCustomConnectors(): ApiConnectorConfig[] {
  const raw = readJsonFile<{ connectors?: unknown[] }>(
    connectorsManifestPath(),
    { connectors: [] },
    isPlainObject,
  );
  if (!Array.isArray(raw.connectors)) return [];
  return raw.connectors.filter(
    (item): item is ApiConnectorConfig =>
      isPlainObject(item) && typeof item.id === 'string' && typeof item.baseUrl === 'string',
  );
}

function writeCustomConnectors(list: ApiConnectorConfig[]): void {
  writeJsonAtomic(connectorsManifestPath(), {
    version: 1,
    updatedAt: new Date().toISOString(),
    connectors: list,
  });
}

export function listApiConnectors(): ApiConnectorPublicView[] {
  const byId = new Map<string, ApiConnectorConfig>();
  for (const c of BUILT_IN_CONNECTORS) byId.set(c.id, c);
  for (const c of readCustomConnectors()) byId.set(c.id, c);

  return [...byId.values()].map((c) => {
    const secret = resolveConnectorSecret(c.apiKeyEnvVar);
    return {
      ...c,
      hasKey: Boolean(secret),
      maskedKey: secret ? maskSecret(secret) : '',
    };
  });
}

export function getApiConnector(id: string): ApiConnectorConfig | null {
  const key = id.trim().toLowerCase();
  const custom = readCustomConnectors().find((c) => c.id === key);
  if (custom) return custom;
  return BUILT_IN_CONNECTORS.find((c) => c.id === key) ?? null;
}

export function registerApiConnector(
  input: Omit<ApiConnectorConfig, 'builtIn' | 'updatedAt'> & { apiKeyValue?: string },
): {
  ok: boolean;
  code?: string;
  error?: string;
  connector?: ApiConnectorPublicView;
  keySaved?: boolean;
} {
  const id = input.id.trim().toLowerCase();
  if (!SLUG_RE.test(id)) {
    return {
      ok: false,
      code: 'INVALID_ID',
      error: 'Connector id must be 2-41 lowercase alphanumeric, hyphen, or underscore characters.',
    };
  }
  if (BUILT_IN_CONNECTORS.some((b) => b.id === id)) {
    return {
      ok: false,
      code: 'BUILTIN_IMMUTABLE',
      error: `Built-in connector "${id}" cannot be overwritten; choose a new custom id.`,
    };
  }

  const urlCheck = assertSafeConnectorUrl(input.baseUrl, Boolean(input.allowLocalhost));
  if (!urlCheck.ok) {
    return { ok: false, code: urlCheck.code, error: urlCheck.error };
  }

  const envVar = input.apiKeyEnvVar?.trim() || undefined;
  if (envVar && (!ENV_VAR_RE.test(envVar) || PROTECTED_ENV_KEYS.has(envVar))) {
    return {
      ok: false,
      code: 'INVALID_ENV_VAR',
      error: `Invalid or protected apiKeyEnvVar "${envVar}".`,
    };
  }
  if (input.authScheme !== 'none' && !envVar) {
    return {
      ok: false,
      code: 'MISSING_ENV_VAR_NAME',
      error: 'apiKeyEnvVar is required when authScheme is bearer, header, or query.',
    };
  }

  let keySaved = false;
  if (input.apiKeyValue?.trim() && envVar) {
    saveConnectorSecret(envVar, input.apiKeyValue.trim());
    keySaved = true;
  }

  const record: ApiConnectorConfig = {
    id,
    name: input.name.trim(),
    baseUrl: urlCheck.url.toString().replace(/\/+$/, ''),
    authScheme: input.authScheme,
    authHeaderName: input.authHeaderName?.trim() || undefined,
    authQueryParam: input.authQueryParam?.trim() || undefined,
    apiKeyEnvVar: envVar,
    docsUrl: input.docsUrl?.trim() || undefined,
    testEndpoint: input.testEndpoint?.trim() || undefined,
    defaultQuery: input.defaultQuery,
    defaultHeaders: input.defaultHeaders,
    requireApprovalForWrites: input.requireApprovalForWrites !== false,
    allowLocalhost: Boolean(input.allowLocalhost),
    builtIn: false,
    updatedAt: new Date().toISOString(),
  };

  const list = readCustomConnectors().filter((c) => c.id !== id);
  list.push(record);
  writeCustomConnectors(list);

  const secret = resolveConnectorSecret(record.apiKeyEnvVar);
  return {
    ok: true,
    keySaved,
    connector: {
      ...record,
      hasKey: Boolean(secret),
      maskedKey: secret ? maskSecret(secret) : '',
    },
  };
}

export function deleteApiConnector(id: string): { ok: boolean; error?: string } {
  const key = id.trim().toLowerCase();
  if (BUILT_IN_CONNECTORS.some((b) => b.id === key)) {
    return { ok: false, error: `Built-in connector "${key}" cannot be deleted.` };
  }
  const existing = readCustomConnectors();
  const next = existing.filter((c) => c.id !== key);
  if (next.length === existing.length) {
    return { ok: false, error: `Connector "${key}" not found.` };
  }
  writeCustomConnectors(next);
  return { ok: true };
}

function redactSecret(text: string, secret: string | null): string {
  if (!secret || secret.length < 6) return text;
  return text.split(secret).join('[REDACTED_KEY]');
}

export async function callApiConnector(params: {
  connectorId: string;
  method?: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path?: string;
  query?: Record<string, string | number | boolean | undefined>;
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
}): Promise<{
  ok: boolean;
  status: number;
  code?: string;
  error?: string;
  data?: Record<string, unknown>;
  latencyMs?: number;
}> {
  const connector = getApiConnector(params.connectorId);
  if (!connector) {
    return {
      ok: false,
      status: 404,
      code: 'CONNECTOR_NOT_FOUND',
      error: `API connector "${params.connectorId}" is not registered. Call list_api_connectors or register_api_connector first.`,
    };
  }

  const urlCheck = assertSafeConnectorUrl(connector.baseUrl, Boolean(connector.allowLocalhost));
  if (!urlCheck.ok) {
    return { ok: false, status: 400, code: urlCheck.code, error: urlCheck.error };
  }

  const pathCheck = assertSafeRelativePath(params.path ?? '');
  if (!pathCheck.ok) {
    return { ok: false, status: 400, code: pathCheck.code, error: pathCheck.error };
  }

  const secret = resolveConnectorSecret(connector.apiKeyEnvVar);
  if (connector.authScheme !== 'none' && !secret) {
    return {
      ok: false,
      status: 401,
      code: 'MISSING_API_KEY',
      error: `${connector.apiKeyEnvVar} is not set for "${connector.id}". Paste ${connector.apiKeyEnvVar}=... into Paste Receiver / Setup Intake.`,
    };
  }

  const targetUrl = new URL(`${connector.baseUrl.replace(/\/+$/, '')}${pathCheck.path}`);
  if (connector.defaultQuery) {
    for (const [k, v] of Object.entries(connector.defaultQuery)) {
      targetUrl.searchParams.set(k, v);
    }
  }
  if (params.query) {
    for (const [k, v] of Object.entries(params.query)) {
      if (v !== undefined && v !== '') {
        targetUrl.searchParams.set(k, String(v));
      }
    }
  }

  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(connector.defaultHeaders ?? {}),
    ...(params.headers ?? {}),
  };

  if (secret) {
    if (connector.authScheme === 'bearer') {
      headers.Authorization = `Bearer ${secret}`;
    } else if (connector.authScheme === 'header') {
      headers[connector.authHeaderName || 'X-API-Key'] = secret;
    } else if (connector.authScheme === 'query') {
      targetUrl.searchParams.set(connector.authQueryParam || 'api_key', secret);
    }
  }

  const method = (params.method ?? 'GET').toUpperCase() as
    | 'GET'
    | 'HEAD'
    | 'POST'
    | 'PUT'
    | 'PATCH'
    | 'DELETE';
  const hasBody = params.body !== undefined && method !== 'GET' && method !== 'HEAD';
  if (hasBody && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const started = Date.now();
  try {
    const res = await fetch(targetUrl.toString(), {
      method,
      headers,
      body: hasBody ? (typeof params.body === 'string' ? params.body : JSON.stringify(params.body)) : undefined,
      signal: AbortSignal.timeout(Math.min(30_000, Math.max(1_000, params.timeoutMs ?? 15_000))),
    });
    const latencyMs = Date.now() - started;
    const rawText = await res.text();
    let parsed: Record<string, unknown>;
    try {
      const json = JSON.parse(rawText);
      parsed = isPlainObject(json) ? json : { result: json };
    } catch {
      parsed = { rawText: redactSecret(rawText.slice(0, 8_000), secret) };
    }

    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        code: `HTTP_${res.status}`,
        error: redactSecret(`Connector "${connector.id}" returned HTTP ${res.status}.`, secret),
        data: parsed,
        latencyMs,
      };
    }

    return { ok: true, status: res.status, data: parsed, latencyMs };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      code: 'NETWORK_ERROR',
      error: redactSecret(
        err instanceof Error ? err.message : `Failed calling "${connector.id}".`,
        secret,
      ),
      latencyMs: Date.now() - started,
    };
  }
}

export function testApiConnector(connectorId: string) {
  const connector = getApiConnector(connectorId);
  if (!connector) {
    return Promise.resolve({
      ok: false,
      status: 404,
      code: 'CONNECTOR_NOT_FOUND',
      error: `Connector "${connectorId}" not found.`,
    });
  }
  return callApiConnector({
    connectorId: connector.id,
    method: 'GET',
    path: connector.testEndpoint || '/',
    timeoutMs: 10_000,
  });
}
