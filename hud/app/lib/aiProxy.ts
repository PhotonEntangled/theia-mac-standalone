import fs from 'fs';
import path from 'path';

/**
 * How server-side code reaches paid AI services.
 *
 * Route handlers used to be handed the user's own OpenAI key in the request
 * body, which meant every client on the LAN could read it out of settings and
 * every handler had to be trusted with it. Now the Electron main process runs a
 * loopback bridge that attaches the signed-in account's token per request, and
 * handlers point an ordinary OpenAI client at that instead.
 *
 * The bridge announces itself two ways because there are two ways the server
 * gets started: the packaged app spawns it with these variables set, while in
 * development `next dev` runs on its own and has to read the handshake file.
 */

export interface AiProxy {
  /** Base URL for an OpenAI-compatible client. */
  baseURL: string;
  /** Authenticates to the bridge. Not an OpenAI key, and useless off this machine. */
  apiKey: string;
}

interface Handshake {
  port: number;
  secret: string;
}

export interface Bridge {
  /** Loopback origin, without a path. */
  origin: string;
  apiKey: string;
}

function fromHandshakeFile(): Handshake | null {
  const candidates = [
    process.env.JARVIS_DATA_DIR
      ? path.join(process.env.JARVIS_DATA_DIR, 'ai-proxy.json')
      : null,
    path.join(process.cwd(), 'ai-proxy.json'),
  ].filter((p): p is string => Boolean(p));

  for (const file of candidates) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as Handshake;
      if (typeof parsed.port === 'number' && typeof parsed.secret === 'string') {
        return parsed;
      }
    } catch {
      // Try the next location.
    }
  }
  return null;
}

const DEFAULT_ALETHEIA_AI_PROXY = 'http://127.0.0.1:30190/api/aletheia/v1';

/**
 * How a model call is spelled.
 *
 * The coding engine on this machine is Codex 0.174. It rejects
 * `wire_api = "chat"` and requires `wire_api = "responses"`, posting to
 * `{baseURL}/responses`. Voice calls that speak Chat Completions post to
 * `{baseURL}/chat/completions`. Both spellings are named here so callers
 * cannot drift apart.
 */
export const CODER_WIRE_API = 'responses' as const;
export const RESPONSES_PATH = 'responses' as const;
export const CHAT_COMPLETIONS_PATH = 'chat/completions' as const;
export type ModelWireApi = 'responses' | 'chat';

export interface ModelWire {
  /** Value for `model_providers.*.wire_api` or the caller's request shape. */
  wireApi: ModelWireApi;
  /** Path appended to an OpenAI-compatible base URL. */
  path: typeof RESPONSES_PATH | typeof CHAT_COMPLETIONS_PATH;
  /** Absolute URL the caller posts to. */
  url: string;
}

export function modelWire(baseURL: string, shape: 'responses' | 'chat'): ModelWire {
  const path = shape === 'chat' ? CHAT_COMPLETIONS_PATH : RESPONSES_PATH;
  const base = baseURL.replace(/\/+$/, '');
  return { wireApi: shape, path, url: `${base}/${path}` };
}

export function modelWireErrorMessage(message: string, wire: ModelWire): string {
  if (!message || message.includes(wire.url)) return message;
  return `${message} (POST ${wire.url})`;
}

/** Bearer header the model call sends. The token is whatever getBridge() resolved. */
export function bearerAuthorization(apiKey: string): string {
  return `Bearer ${apiKey}`;
}

export function openAiAuthHeaders(apiKey: string): { Authorization: string; 'Content-Type': string } {
  return {
    Authorization: bearerAuthorization(apiKey),
    'Content-Type': 'application/json',
  };
}

/** Environment variable the coding engine reads its key from. */
export const CODER_KEY_ENV = 'JARVIS_CODER_KEY';

export interface EngineProviderOptions {
  baseURL: string;
  apiKey: string;
  model: string;
  effort: string;
  cwd: string;
  compactAt?: number | null;
}

/** Command-line provider settings for the coding engine. wire_api comes from modelWire(). */
export function engineProviderSettings(opts: EngineProviderOptions): Record<string, string> {
  const settings: Record<string, string> = {
    model_provider: 'jarvis',
    'model_providers.jarvis.name': 'Jarvis',
    'model_providers.jarvis.base_url': opts.baseURL,
    'model_providers.jarvis.env_key': CODER_KEY_ENV,
    'model_providers.jarvis.wire_api': modelWire(opts.baseURL, 'responses').wireApi,
    model: opts.model,
    model_reasoning_effort: opts.effort,
    // Commands the agent runs must not see keys that are in Jarvis's environment.
    'shell_environment_policy.ignore_default_excludes': 'false',
  };
  if (opts.compactAt) settings.model_auto_compact_token_limit = String(opts.compactAt);
  return settings;
}

function isLocalOwnerModeServer(): boolean {
  return process.env.JARVIS_LOCAL_OWNER_MODE === 'true';
}

function resolveOpenAiBaseUrl(origin: string): string {
  const clean = origin.replace(/\/+$/, '');
  return clean.endsWith('/v1') ? clean : `${clean}/v1`;
}

/**
 * Resolved fresh each call rather than cached: the bridge picks a new port and
 * secret every launch, and in development the server outlives the desktop app.
 */
export function getBridge(): Bridge | null {
  const origin = process.env.JARVIS_AI_PROXY?.trim();
  const secret = process.env.JARVIS_AI_PROXY_SECRET?.trim() || process.env.ALETHEIA_AUTH_TOKEN?.trim();
  if (origin && secret) {
    return { origin: origin.replace(/\/+$/, ''), apiKey: secret };
  }
  if (origin && (isLocalOwnerModeServer() || origin.includes('/api/aletheia/'))) {
    return { origin: origin.replace(/\/+$/, ''), apiKey: secret || 'aletheia-local-owner' };
  }
  if (isLocalOwnerModeServer()) {
    return { origin: DEFAULT_ALETHEIA_AI_PROXY, apiKey: secret || 'aletheia-local-owner' };
  }

  const handshake = fromHandshakeFile();
  if (handshake) {
    return {
      origin: `http://127.0.0.1:${handshake.port}`,
      apiKey: handshake.secret,
    };
  }

  return null;
}

export function getAiProxy(): AiProxy | null {
  const bridge = getBridge();
  if (!bridge) return null;
  return { baseURL: resolveOpenAiBaseUrl(bridge.origin), apiKey: bridge.apiKey };
}

export const AI_UNAVAILABLE =
  'Jarvis is not signed in to an account that can run AI features. Open Jarvis and sign in.';

/**
 * Forwards a request to the Electron loopback bridge and returns whatever JSON
 * it sent. Used by the LAN browser pairing routes so they never touch a token.
 */
export async function proxyBridge(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<{ status: number; json: unknown }> {
  const bridge = getBridge();
  if (!bridge) {
    return {
      status: 503,
      json: { ok: false, status: 503, data: null, error: AI_UNAVAILABLE },
    };
  }

  try {
    const response = await fetch(`${bridge.origin}${path}`, {
      method: init.method ?? 'GET',
      headers: {
        Authorization: bearerAuthorization(bridge.apiKey),
        ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      cache: 'no-store',
    });
    const json = await response.json().catch(() => null);
    if (json == null) {
      return {
        status: response.status,
        json: { ok: false, status: response.status, data: null, error: AI_UNAVAILABLE },
      };
    }
    return { status: response.status, json };
  } catch {
    return {
      status: 503,
      json: { ok: false, status: 503, data: null, error: AI_UNAVAILABLE },
    };
  }
}

/**
 * The proxy, or a ready-made error response. Handlers should return the response
 * as-is so every one of them fails the same way when the bridge is missing.
 */
export function requireAiProxy():
  | { ok: true; proxy: AiProxy }
  | { ok: false; status: number; error: string } {
  const proxy = getAiProxy();
  if (!proxy) return { ok: false, status: 503, error: AI_UNAVAILABLE };
  return { ok: true, proxy };
}

// ── Agents with a monthly share of their own ────────────────────────────────
//
// Agent tasks, the coding agent and the design agent each have a share of the
// account's Jarvis tokens for the month. The account server enforces it. What
// happens here is only that an agent's calls say which agent they are, and that
// "used up" can be turned into a sentence before work starts.

export type MeteredAgent = 'task' | 'coder' | 'cad';

const agentRoutes = new Map<string, string[]>();

/**
 * The proxy an agent sends its model calls through. Its own route when the
 * desktop app's bridge has one, so the work counts against that agent's share;
 * the ordinary route on a bridge from before those existed (the server can be
 * newer than the app that started it). The Responses-only coding engine cannot
 * use the loopback bridge's chat-only wire, so those calls go to Aletheia's
 * Responses endpoint instead.
 */
export async function agentProxy(agent: MeteredAgent): Promise<AiProxy | null> {
  const bridge = getBridge();
  if (!bridge) return null;
  const loopbackBridge = /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(bridge.origin);
  if ((agent === 'coder' || agent === 'cad') && loopbackBridge) {
    return { baseURL: DEFAULT_ALETHEIA_AI_PROXY, apiKey: bridge.apiKey };
  }
  if (isLocalOwnerModeServer() || bridge.origin.endsWith('/v1')) {
    return { baseURL: resolveOpenAiBaseUrl(bridge.origin), apiKey: bridge.apiKey };
  }
  let known = agentRoutes.get(bridge.origin);
  if (!known) {
    known = [];
    try {
      const res = await fetch(`${bridge.origin}/agent`, { headers: { Authorization: `Bearer ${bridge.apiKey}` }, cache: 'no-store' });
      const body = res.ok ? ((await res.json().catch(() => null)) as { agents?: unknown } | null) : null;
      if (Array.isArray(body?.agents)) known = body.agents.filter((a): a is string => typeof a === 'string');
    } catch {
      // An older bridge: the ordinary route below.
    }
    agentRoutes.set(bridge.origin, known);
  }
  return { baseURL: known.includes(agent) ? `${bridge.origin}/agent/${agent}/v1` : resolveOpenAiBaseUrl(bridge.origin), apiKey: bridge.apiKey };
}

export const AGENT_LIMIT: Record<MeteredAgent, string> = {
  task: 'You have used this month\u2019s agent tasks. They reset on the 1st, and a higher plan has more.',
  coder: 'You have used this month\u2019s coding agent allowance. It resets on the 1st, and a higher plan has more.',
  cad: 'You have used this month\u2019s design agent allowance. It resets on the 1st, and a higher plan has more.',
};

/** Whether this agent's share for the month is gone. Unknown counts as not gone: the account server decides for real. */
export async function agentShareUsed(agent: MeteredAgent): Promise<boolean> {
  if (isLocalOwnerModeServer()) return false;
  try {
    const { json } = await proxyBridge('/auth/state');
    const shares = (json as { credits?: { agents?: Partial<Record<MeteredAgent, { allowed?: boolean }>> } } | null)?.credits?.agents;
    return shares?.[agent]?.allowed === false;
  } catch {
    return false;
  }
}
